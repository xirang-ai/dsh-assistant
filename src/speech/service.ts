/**
 * 语音识别：把面板录下的一段音频转成文字。
 *
 * 两条链路都走宿主，浏览器只提交 base64：
 * - aliyun：spawn `bridge/speech.py`，用官方 Python SDK 的 `Recognition`；
 * - private：直接 POST 到本地 FunASR 的 `/api/v1/asr`（multipart）。
 *
 * 识别模型跟随 Cosy Voice 设置里的 `asrModel`，与探测用的那一个保持一致。
 *
 * @module
 */
import { fileURLToPath } from 'node:url'

import type { Config } from '../config.ts'
import type { CosyVoiceProbes } from '../cosyvoice/probe.ts'
import { childEnv, interpreterCandidates, runChild } from '../cosyvoice/python.ts'
import type { ProbeCode } from '../cosyvoice/types.ts'
import { AssistantError, describeError, redactSecrets } from '../errors.ts'

/** 识别桥在包内的位置。 */
export const SPEECH_BRIDGE_PATH = fileURLToPath(new URL('../../bridge/speech.py', import.meta.url))

/** 面板提交的一段录音。 */
export interface SpeechPayload {
  /** 音频的 base64（不含 `data:` 前缀）。 */
  readonly audioBase64: string
  /** MIME 类型；目前只接受 wav。 */
  readonly mimeType?: string
  /** 采样率；默认 16000。 */
  readonly sampleRate?: number
}

/** 识别结果。 */
export interface SpeechResult {
  readonly text: string
}

/** 桥输出。 */
type SpeechBridgeOutput =
  | { readonly ok: true; readonly text?: string }
  | {
      readonly ok: false
      readonly stage: string
      readonly code: string
      readonly statusCode?: number | null
      readonly message: string
    }

/** 一条音频的上限；一分钟 16k 单声道 WAV 约 2MB，16MB 足够宽裕。 */
const MAX_AUDIO_BYTES = 16 * 1024 * 1024

/** 把桥的失败折成错误码。 */
function bridgeCode(failure: { readonly stage: string; readonly statusCode?: number | null }): ProbeCode {
  if (failure.stage === 'import' || failure.stage === 'client') return 'missing-runtime'
  if (failure.statusCode === 401 || failure.statusCode === 403) return 'unauthorized'
  return 'server-error'
}

/** 解码 base64，顺手做大小校验。 */
function decodeAudio(payload: SpeechPayload): Buffer {
  const raw = typeof payload.audioBase64 === 'string' ? payload.audioBase64 : ''
  const normalized = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw
  if (normalized === '') {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: empty audio payload')
  }
  const audio = Buffer.from(normalized, 'base64')
  if (audio.byteLength === 0) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: undecodable audio payload')
  }
  if (audio.byteLength > MAX_AUDIO_BYTES) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: audio payload is too large', {
      bytes: audio.byteLength,
    })
  }
  return audio
}

/** 解析桥 stdout 的最后一行 JSON。 */
function parseBridgeLine(stdout: string): SpeechBridgeOutput | null {
  const line = stdout.trim().split('\n').filter((value) => value !== '').pop() ?? ''
  if (line === '') return null
  try {
    const parsed: unknown = JSON.parse(line)
    if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { ok?: unknown }).ok !== 'boolean') {
      return null
    }
    return parsed as SpeechBridgeOutput
  } catch {
    return null
  }
}

/** 语音识别服务。 */
export class SpeechService {
  private readonly config: Config
  private readonly probes: CosyVoiceProbes

  constructor(config: Config, probes: CosyVoiceProbes) {
    this.config = config
    this.probes = probes
  }

  /** 识别一段音频；返回空串表示「没听清」，由面板提示重说。 */
  async recognize(payload: SpeechPayload): Promise<SpeechResult> {
    const audio = decodeAudio(payload)
    const draft = this.probes.draft()
    if (draft.provider === 'private') return this.recognizePrivate(audio, draft.private.asr)
    return this.recognizeAliyun(audio, draft.aliyun)
  }

  /** 阿里云：走 Python SDK 的离线文件识别。 */
  private async recognizeAliyun(
    audio: Buffer,
    aliyun: {
      readonly apiKey: string
      readonly baseUrl: string
      readonly workspaceId: string
      readonly asrModel: string
      readonly pythonPath: string
    },
  ): Promise<SpeechResult> {
    if (aliyun.apiKey === '') {
      throw new AssistantError(
        'ASSISTANT_UNAVAILABLE',
        'assistant: aliyun api key is not configured',
      )
    }
    if (aliyun.asrModel === '') {
      throw new AssistantError(
        'ASSISTANT_UNAVAILABLE',
        'assistant: aliyun asr model is not configured',
      )
    }
    const request = {
      action: 'recognize',
      apiKey: aliyun.apiKey,
      baseUrl: aliyun.baseUrl,
      workspaceId: aliyun.workspaceId,
      timeoutMs: this.config.toolTimeoutMs,
      model: aliyun.asrModel,
      format: 'wav',
      sampleRate: 16_000,
      audioBase64: audio.toString('base64'),
    }
    const env = process.env
    const candidates = interpreterCandidates(aliyun.pythonPath, env)
    let lastSpawnError = ''
    for (const candidate of candidates) {
      const result = await runChild(candidate, [SPEECH_BRIDGE_PATH], {
        input: `${JSON.stringify(request)}\n`,
        timeoutMs: this.config.toolTimeoutMs,
        env: childEnv(env),
      })
      if (result.spawnError !== null) {
        lastSpawnError = result.spawnError
        continue
      }
      if (result.timedOut) {
        throw new AssistantError(
          'ASSISTANT_UNAVAILABLE',
          `assistant: speech bridge did not answer within ${this.config.toolTimeoutMs}ms`,
        )
      }
      const output = parseBridgeLine(result.stdout)
      if (output === null) {
        const stderr = redactSecrets(result.stderr.trim(), [aliyun.apiKey])
        throw new AssistantError(
          'ASSISTANT_UNAVAILABLE',
          `assistant: speech bridge produced no JSON${stderr === '' ? '' : `: ${stderr}`}`,
        )
      }
      if (!output.ok) {
        const detail = redactSecrets(output.message, [aliyun.apiKey]) || output.code
        throw new AssistantError('ASSISTANT_UNAVAILABLE', `assistant: recognition failed: ${detail}`, {
          code: bridgeCode(output),
        })
      }
      return { text: (output.text ?? '').trim() }
    }
    throw new AssistantError(
      'ASSISTANT_UNAVAILABLE',
      lastSpawnError === ''
        ? 'assistant: no python interpreter was found for the speech bridge'
        : `assistant: no python interpreter was found (${lastSpawnError})`,
    )
  }

  /** 私有部署：FunASR 的 HTTP 接口收 multipart 文件。 */
  private async recognizePrivate(
    audio: Buffer,
    asr: { readonly protocol: 'http' | 'ws'; readonly address: string; readonly port: number },
  ): Promise<SpeechResult> {
    if (asr.address === '') {
      throw new AssistantError(
        'ASSISTANT_UNAVAILABLE',
        'assistant: private asr address is not configured',
      )
    }
    if (asr.protocol !== 'http') {
      throw new AssistantError(
        'ASSISTANT_UNAVAILABLE',
        'assistant: private asr only supports the http upload protocol',
      )
    }
    const form = new FormData()
    form.append('files', new Blob([new Uint8Array(audio)], { type: 'audio/wav' }), 'speech.wav')
    form.append('keys', 'speech.wav')
    let response: Response
    try {
      response = await fetch(`http://${asr.address}:${asr.port}/api/v1/asr`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(this.config.toolTimeoutMs),
      })
    } catch (error: unknown) {
      throw new AssistantError(
        'ASSISTANT_UNAVAILABLE',
        `assistant: private asr request failed: ${describeError(error)}`,
      )
    }
    if (!response.ok) {
      throw new AssistantError(
        'ASSISTANT_UNAVAILABLE',
        `assistant: private asr answered HTTP ${response.status}`,
      )
    }
    let body: unknown
    try {
      body = await response.json()
    } catch (error: unknown) {
      throw new AssistantError(
        'ASSISTANT_UNAVAILABLE',
        `assistant: private asr returned no JSON: ${describeError(error)}`,
      )
    }
    return { text: readPrivateText(body) }
  }
}

/** FunASR 返回 `[{key,text}]`；也兼容单个 `{text}`。 */
function readPrivateText(body: unknown): string {
  if (Array.isArray(body)) {
    const joined = body
      .map((item) =>
        typeof item === 'object' && item !== null && typeof (item as { text?: unknown }).text === 'string'
          ? (item as { text: string }).text
          : '',
      )
      .filter((value) => value.trim() !== '')
      .join(' ')
    return joined.trim()
  }
  if (typeof body === 'object' && body !== null && typeof (body as { text?: unknown }).text === 'string') {
    return (body as { text: string }).text.trim()
  }
  return ''
}
