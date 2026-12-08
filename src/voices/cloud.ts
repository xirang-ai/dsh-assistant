/**
 * 阿里云百炼音色管理与合成。
 *
 * 管理动作（列音色、复刻、删除）与探测共用一套“宿主 spawn Python”的桥，
 * 因为只有官方 Python SDK 同时处理业务空间、网关与鉴权。浏览器永远拿不到
 * API Key：Key 从宿主配置出发，经 stdin 进子进程，异常文本在回来之前先抹掉。
 *
 * 本次没有真实联调条件，所以这里按 SDK 契约实现，并把平台的失败原样带回
 * 给界面——不改写成本地成功。
 *
 * @module
 */
import { fileURLToPath } from 'node:url'

import type { AliyunDraft, ProbeCode } from '../cosyvoice/types.ts'
import { childEnv, interpreterCandidates, runChild } from '../cosyvoice/python.ts'
import { redactSecrets } from '../errors.ts'
import type { VoiceCatalogEntry, VoiceDeploymentStatus } from './types.ts'

/** 音色动作桥在包内的位置：`lib/voices/cloud.js` 往上两级就是包根。 */
export const VOICES_BRIDGE_PATH = fileURLToPath(new URL('../../bridge/voices.py', import.meta.url))

/** 桥的输入。 */
export interface VoicesBridgeRequest {
  readonly action: 'list' | 'create' | 'delete' | 'synthesize'
  readonly apiKey: string
  readonly baseUrl: string
  readonly workspaceId: string
  readonly timeoutMs: number
  readonly payload: Readonly<Record<string, unknown>>
}

/** 云端音色。 */
export interface CloudVoice {
  readonly voiceId: string
  readonly status: VoiceDeploymentStatus
  readonly targetModel: string | null
  readonly prefix: string | null
  readonly createdAt: string | null
  readonly updatedAt: string | null
}

/** 桥返回的成功形状。 */
export interface VoicesBridgeSuccess {
  readonly ok: true
  readonly action: string
  readonly voices?: readonly Record<string, unknown>[]
  readonly voiceId?: string
  readonly status?: unknown
  readonly audioBase64?: string
  readonly mimeType?: string
  readonly format?: string
}

/** 桥返回的失败形状。 */
export interface VoicesBridgeFailure {
  readonly ok: false
  readonly stage: string
  readonly code: string
  readonly statusCode?: number | null
  readonly message: string
}

/** 桥输出。 */
export type VoicesBridgeOutput = VoicesBridgeSuccess | VoicesBridgeFailure

/** 桥调用结论。 */
export type CloudOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: ProbeCode; readonly detail: string }

/** 列音色的结果。 */
export interface CloudVoiceList {
  readonly voices: readonly CloudVoice[]
}

/** 复刻结果。 */
export interface CloudVoiceCreated {
  readonly voiceId: string
  readonly status: VoiceDeploymentStatus
}

/** 合成结果。 */
export interface CloudSynthesis {
  readonly audio: Buffer
  readonly mimeType: string
  readonly format: 'wav' | 'mp3' | 'pcm'
}

/** 把桥的失败折成探测码。 */
export function bridgeFailureCode(failure: VoicesBridgeFailure): ProbeCode {
  if (failure.stage === 'import' || failure.stage === 'client') return 'missing-runtime'
  if (failure.statusCode === 401 || failure.statusCode === 403) return 'unauthorized'
  const text = `${failure.code} ${failure.message}`
  if (/timeout|timed out/i.test(text)) return 'timeout'
  if (/APIConnectionError|ConnectionError|ENOTFOUND|ECONNREFUSED|unreachable/i.test(text)) {
    return 'unreachable'
  }
  return 'server-error'
}

/** 把桥返回的失败写成一段可展示文字。 */
export function bridgeFailureDetail(failure: VoicesBridgeFailure, apiKey: string): string {
  const message = redactSecrets(failure.message, [apiKey]) || failure.code
  return failure.statusCode === null || failure.statusCode === undefined
    ? message
    : `${message}（HTTP ${failure.statusCode}）`
}

function parseLine(stdout: string): VoicesBridgeOutput | null {
  const line = stdout.trim().split('\n').filter((value) => value !== '').pop() ?? ''
  if (line === '') return null
  try {
    const parsed: unknown = JSON.parse(line)
    if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { ok?: unknown }).ok !== 'boolean') {
      return null
    }
    return parsed as VoicesBridgeOutput
  } catch {
    return null
  }
}

/**
 * 跑一次音色桥。
 *
 * 解释器候选与探测一致（用户指定 → `DSH_ASSISTANT_PYTHON` → `python3` → `python`），
 * 子进程环境沿用 `runChild` 的白名单。
 */
export async function runVoicesBridge(
  request: VoicesBridgeRequest,
  options: {
    readonly timeoutMs: number
    readonly pythonPath?: string
    readonly env?: NodeJS.ProcessEnv
    readonly signal?: AbortSignal | undefined
  },
): Promise<CloudOutcome<VoicesBridgeOutput>> {
  const env = options.env ?? process.env
  const candidates = interpreterCandidates(options.pythonPath ?? '', env)
  let lastSpawnError = ''
  for (const candidate of candidates) {
    const result = await runChild(candidate, [VOICES_BRIDGE_PATH], {
      input: `${JSON.stringify(request)}\n`,
      timeoutMs: options.timeoutMs,
      env: childEnv(env),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    if (result.spawnError !== null) {
      lastSpawnError = result.spawnError
      continue
    }
    if (result.timedOut) {
      return { ok: false, code: 'timeout', detail: `音色桥在 ${options.timeoutMs}ms 内没有回应。` }
    }
    const output = parseLine(result.stdout)
    if (output === null) {
      const stderr = redactSecrets(result.stderr.trim(), [request.apiKey])
      return {
        ok: false,
        code: 'bridge-error',
        detail: stderr === '' ? '音色桥没有输出可解析的 JSON。' : stderr,
      }
    }
    return { ok: true, value: output }
  }
  return {
    ok: false,
    code: 'missing-runtime',
    detail:
      lastSpawnError === ''
        ? '没有找到可用的 Python 解释器。请安装 Python 3.10+ 并配置解释器路径。'
        : `没有找到可用的 Python 解释器（${lastSpawnError}）。`,
  }
}

function normalizeStatus(raw: unknown): VoiceDeploymentStatus {
  if (typeof raw !== 'string') return null
  const value = raw.trim().toUpperCase()
  if (value === 'OK') return 'OK'
  if (value === 'DEPLOYING') return 'DEPLOYING'
  if (value === 'UNDEPLOYED') return 'UNDEPLOYED'
  return null
}

function optionalText(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() !== '' ? raw : null
}

function readVoice(raw: Record<string, unknown>): CloudVoice | null {
  const voiceId = optionalText(raw['voiceId'])
  if (voiceId === null) return null
  return {
    voiceId,
    status: normalizeStatus(raw['status']),
    targetModel: optionalText(raw['targetModel']),
    prefix: optionalText(raw['prefix']),
    createdAt: optionalText(raw['createdAt']),
    updatedAt: optionalText(raw['updatedAt']),
  }
}

/** 云端音色 → 目录条目。 */
export function cloudEntry(voice: CloudVoice, alias?: string): VoiceCatalogEntry {
  const usable = voice.status === 'OK'
  const name = alias === undefined || alias.trim() === '' ? (voice.prefix ?? voice.voiceId) : alias.trim()
  const reason =
    voice.status === 'OK'
      ? null
      : voice.status === 'DEPLOYING'
        ? 'deploying'
        : voice.status === 'UNDEPLOYED'
          ? 'undeployed'
          : 'unknown-status'
  return {
    id: voice.voiceId,
    name,
    provider: 'aliyun',
    source: 'cloud',
    status: voice.status,
    usable,
    reason,
    mode: null,
    promptText: '',
    model: voice.targetModel,
    prefix: voice.prefix,
    description: '',
    tags: [],
    language: '',
    createdAt: voice.createdAt,
    updatedAt: voice.updatedAt,
    lastUsedAt: null,
    audio: null,
    binding: null,
  }
}

interface AliyunCallOptions {
  readonly draft: AliyunDraft
  readonly timeoutMs: number
  readonly pythonPath?: string
  readonly env?: NodeJS.ProcessEnv
  readonly signal?: AbortSignal | undefined
}

async function callBridge(
  options: AliyunCallOptions,
  action: VoicesBridgeRequest['action'],
  payload: Readonly<Record<string, unknown>>,
): Promise<CloudOutcome<VoicesBridgeSuccess>> {
  const apiKey = options.draft.apiKey.trim()
  if (apiKey === '') {
    return { ok: false, code: 'missing-credential', detail: '还没有填写阿里云百炼 API Key。' }
  }
  const bridged = await runVoicesBridge(
    {
      action,
      apiKey,
      baseUrl: options.draft.baseUrl,
      workspaceId: options.draft.workspaceId,
      timeoutMs: options.timeoutMs,
      payload,
    },
    {
      timeoutMs: options.timeoutMs + 15_000,
      ...(options.pythonPath === undefined ? {} : { pythonPath: options.pythonPath }),
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  )
  if (!bridged.ok) {
    return { ok: false, code: bridged.code, detail: bridged.detail }
  }
  const output = bridged.value
  if (!output.ok) {
    return {
      ok: false,
      code: bridgeFailureCode(output),
      detail: bridgeFailureDetail(output, apiKey),
    }
  }
  return { ok: true, value: output }
}

/** 列出云端已有音色。 */
export async function listCloudVoices(options: AliyunCallOptions): Promise<CloudOutcome<CloudVoiceList>> {
  const response = await callBridge(options, 'list', {})
  if (!response.ok) return response
  const raw = response.value.voices
  if (!Array.isArray(raw)) {
    return { ok: false, code: 'server-error', detail: '音色列表的返回体里没有音色数组。' }
  }
  const voices: CloudVoice[] = []
  for (const item of raw) {
    const voice = readVoice(item)
    if (voice !== null) voices.push(voice)
  }
  return { ok: true, value: { voices } }
}

/** 用本地音频（或公网 URL）发起复刻。 */
export async function createCloudVoice(
  options: AliyunCallOptions & {
    readonly prefix: string
    readonly targetModel: string
    readonly url?: string
    readonly audioBase64?: string
    readonly audioMimeType?: string
  },
): Promise<CloudOutcome<CloudVoiceCreated>> {
  const response = await callBridge(options, 'create', {
    prefix: options.prefix,
    targetModel: options.targetModel,
    ...(options.url === undefined ? {} : { url: options.url }),
    ...(options.audioBase64 === undefined ? {} : { audioBase64: options.audioBase64 }),
    ...(options.audioMimeType === undefined ? {} : { audioMimeType: options.audioMimeType }),
  })
  if (!response.ok) return response
  const voiceId = optionalText(response.value.voiceId)
  if (voiceId === null) {
    return { ok: false, code: 'server-error', detail: '平台返回成功，但没有给出 voice_id。' }
  }
  return {
    ok: true,
    value: { voiceId, status: normalizeStatus(response.value.status) },
  }
}

/** 删除云端音色。 */
export async function deleteCloudVoice(
  options: AliyunCallOptions & { readonly voiceId: string },
): Promise<CloudOutcome<void>> {
  const response = await callBridge(options, 'delete', { voiceId: options.voiceId })
  return response.ok ? { ok: true, value: undefined } : response
}

/** 用指定模型与音色合成一段短文本。 */
export async function synthesizeCloud(
  options: AliyunCallOptions & {
    readonly model: string
    readonly voiceId: string
    readonly text: string
  },
): Promise<CloudOutcome<CloudSynthesis>> {
  const response = await callBridge(options, 'synthesize', {
    model: options.model,
    voiceId: options.voiceId,
    text: options.text,
  })
  if (!response.ok) return response
  const audioBase64 = response.value.audioBase64
  if (typeof audioBase64 !== 'string' || audioBase64 === '') {
    return { ok: false, code: 'server-error', detail: '合成成功但返回体里没有音频。' }
  }
  const audio = Buffer.from(audioBase64, 'base64')
  if (audio.byteLength === 0) {
    return { ok: false, code: 'server-error', detail: '合成返回了空音频。' }
  }
  const format =
    response.value.format === 'mp3'
      ? 'mp3'
      : response.value.format === 'pcm'
        ? 'pcm'
        : 'wav'
  const mimeType =
    format === 'mp3'
      ? 'audio/mpeg'
      : format === 'pcm'
        ? 'audio/pcm'
        : 'audio/wav'
  return { ok: true, value: { audio, mimeType, format } }
}
