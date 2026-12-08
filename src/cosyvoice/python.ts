/**
 * Python 侧桥接：找一个能用的解释器，并通过 stdin/stdout 传一行 JSON。
 *
 * 约定（详设 §1）：
 * - 失败也走 stdout，不靠退出码——退出码只用来判断「进程有没有正常结束」；
 * - 解释器缺失不是异常，而是 {@link RuntimeInfo} 里的一条结论，界面据此把三盏
 *   灯变红（AC6）；
 * - 子进程环境是白名单，`DASHSCOPE_*` 一律不传；Key 只经 stdin 进入子进程，
 *   stderr 出境前过 {@link redactSecrets}（AC19）。
 *
 * @module
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { redactSecrets } from '../errors.ts'
import type { RuntimeInfo } from './types.ts'

/** 桥接脚本在包内的位置：`lib/cosyvoice/python.js` 往上两级就是包根。 */
export const BRIDGE_PATH = fileURLToPath(new URL('../../bridge/cosyvoice_probe.py', import.meta.url))

/** 子进程环境白名单；不在这里的变量一律不传。 */
const ENV_WHITELIST = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'TMPDIR'] as const

/** 一次探测要求的最短 Python 版本。 */
const MIN_PYTHON: readonly [number, number] = [3, 10]

/** 内联脚本：一次调用同时回答「版本多少」和「dashscope 有没有」。 */
const RUNTIME_SCRIPT = [
  'import json, sys',
  'try:',
  '    import dashscope',
  'except Exception as exc:',
  '    print(json.dumps({"stage": "dashscope", "error": type(exc).__name__ + ": " + str(exc)}))',
  '    raise SystemExit(0)',
  'print(json.dumps({"python": "%d.%d.%d" % sys.version_info[:3], "dashscope": str(getattr(dashscope, "__version__", "unknown"))}))',
].join('\n')

/** 子进程的原始结果。 */
export interface ChildResult {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
  /** 连进程都没起来时的错误（例如 ENOENT）；否则为 null。 */
  readonly spawnError: string | null
}

/** 桥接请求：一行 JSON 写进子进程 stdin。 */
export interface BridgeRequest {
  /** 明文 API Key；只在这条管道里存在。 */
  readonly apiKey: string
  /** 已归一化的网关地址；空串表示北京默认。 */
  readonly baseUrl: string
  /** 业务空间 ID；空串表示默认空间。 */
  readonly workspaceId: string
  /** 单个 HTTP 请求的超时（毫秒）。 */
  readonly timeoutMs: number
  /** 要拉哪几组数据。 */
  readonly want: readonly ('models' | 'voices')[]
}

/** 桥接内部对某一组数据的失败描述。 */
export interface BridgeGroupError {
  /** Python 异常类名，例如 `APIConnectionError`。 */
  readonly code: string
  readonly statusCode: number | null
  readonly message: string
}

/** 桥接返回的一条模型。 */
export interface BridgeModel {
  readonly model: string
  readonly provider: string
  /** 百炼的模型能力标签，例如 `TTS`、`ASR`、`Realtime-ASR`。 */
  readonly capabilities?: readonly string[]
}

/** 桥接返回的一条音色。 */
export interface BridgeVoice {
  readonly voiceId: string
  readonly status: string | null
}

/** 桥接成功。 */
export interface BridgeSuccess {
  readonly ok: true
  readonly python: string
  readonly dashscope: string
  readonly baseUrl: string
  /** 从 voices 响应头里读到的当前业务空间；读不到时为 null。 */
  readonly workspace?: string | null
  readonly models: readonly BridgeModel[] | null
  readonly modelsError: BridgeGroupError | null
  readonly voices: readonly BridgeVoice[] | null
  readonly voicesError: BridgeGroupError | null
}

/** 桥接失败（导入失败、请求构造失败等）。 */
export interface BridgeFailure {
  readonly ok: false
  readonly stage: string
  readonly code: string
  readonly message: string
  readonly python: string
}

/** 桥接输出；`null` 表示进程没给出可用的一行 JSON。 */
export type BridgeOutput = BridgeSuccess | BridgeFailure

/** 只保留白名单里的环境变量；顺带保证 `DASHSCOPE_*` 不会漏进去。 */
export function childEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of ENV_WHITELIST) {
    const value = source[key]
    if (typeof value === 'string' && value !== '') env[key] = value
  }
  return env
}

/** 跑一个子进程：写一行 stdin、收全部 stdout、超时或取消就杀掉。 */
export function runChild(
  command: string,
  args: readonly string[],
  options: {
    readonly input?: string
    readonly timeoutMs: number
    readonly env: NodeJS.ProcessEnv
    readonly signal?: AbortSignal | undefined
  },
): Promise<ChildResult> {
  return new Promise((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    const finish = (result: ChildResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }

    const child = spawn(command, [...args], {
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ code: null, stdout, stderr, timedOut: true, spawnError: null })
    }, options.timeoutMs)
    timer.unref?.()

    const onAbort = (): void => {
      child.kill('SIGKILL')
      finish({ code: null, stdout, stderr, timedOut: true, spawnError: null })
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({
        code: null,
        stdout,
        stderr,
        timedOut: false,
        spawnError: error.code ?? error.message,
      })
    })
    child.on('close', (code) => {
      finish({ code, stdout, stderr, timedOut: false, spawnError: null })
    })

    if (options.input !== undefined) child.stdin.end(options.input)
    else child.stdin.end()
  })
}

/**
 * 解释器候选：用户指定 → 环境变量 → PATH 里的绝对路径 → `python3` / `python`。
 *
 * 绝对路径必须排在裸命令前面：宿主进程的 PATH 可能被子进程启动器改写，
 * 裸 `python3` 会落到没有 dashscope 的系统解释器上。
 */
export function interpreterCandidates(
  configuredPath: string,
  env: NodeJS.ProcessEnv,
): string[] {
  const names = ['python3', 'python', 'python3.exe', 'python.exe']
  const candidates: string[] = [configuredPath, env.DSH_ASSISTANT_PYTHON ?? '']
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (dir.trim() === '') continue
    for (const name of names) candidates.push(join(dir, name))
  }
  candidates.push('python3', 'python')
  const unique: string[] = []
  for (const candidate of candidates) {
    const trimmed = candidate.trim()
    if (trimmed === '' || unique.includes(trimmed)) continue
    if (trimmed !== 'python3' && trimmed !== 'python' && !existsSync(trimmed)) continue
    unique.push(trimmed)
  }
  return unique
}

interface RuntimePayload {
  readonly python?: string
  readonly dashscope?: string
  readonly stage?: string
  readonly error?: string
}

function parseRuntime(stdout: string): RuntimePayload | null {
  const line = stdout.trim().split('\n').pop() ?? ''
  if (line === '') return null
  try {
    const parsed: unknown = JSON.parse(line)
    if (typeof parsed !== 'object' || parsed === null) return null
    return parsed as RuntimePayload
  } catch {
    return null
  }
}

function versionParts(version: string): readonly [number, number] {
  const [major = '0', minor = '0'] = version.split('.')
  return [Number.parseInt(major, 10) || 0, Number.parseInt(minor, 10) || 0]
}

function runtimeUnavailable(
  code: RuntimeInfo['code'],
  pythonVersion: string | null,
  dashscopeVersion: string | null,
  detail: string,
): RuntimeInfo {
  return { ok: false, platform: process.platform, code, pythonVersion, dashscopeVersion, detail }
}

/**
 * 探测解释器与 dashscope。
 *
 * 只回答「能不能跑、装没装 dashscope、版本够不够」——不装、不升级、不落盘。
 */
export async function detectRuntime(options: {
  readonly configuredPath: string
  readonly timeoutMs: number
  readonly env?: NodeJS.ProcessEnv
  readonly signal?: AbortSignal | undefined
}): Promise<RuntimeInfo> {
  const env = options.env ?? process.env
  const candidates = interpreterCandidates(options.configuredPath, env)
  const tried: string[] = []
  const problems: string[] = []
  let lastFailure: RuntimeInfo | null = null
  let dashscopeMissing = false

  for (const candidate of candidates) {
    tried.push(candidate)
    const result = await runChild(candidate, ['-c', RUNTIME_SCRIPT], {
      timeoutMs: options.timeoutMs,
      env: childEnv(env),
      signal: options.signal,
    })
    if (result.spawnError !== null) continue
    if (result.timedOut) {
      return runtimeUnavailable(
        'probe-failed',
        null,
        null,
        `解释器 ${candidate} 在 ${options.timeoutMs}ms 内没有回应。`,
      )
    }
    const payload = parseRuntime(result.stdout)
    if (payload === null) {
      lastFailure = runtimeUnavailable(
        'probe-failed',
        null,
        null,
        `解释器 ${candidate} 的输出无法解析：${redactSecrets(result.stderr.trim(), []) || '（无 stderr）'}`,
      )
      continue
    }
    if (payload.stage === 'dashscope') {
      dashscopeMissing = true
      problems.push(
        `${candidate} 缺少 dashscope（${redactSecrets(payload.error ?? 'ImportError', [])}）`,
      )
      lastFailure = runtimeUnavailable(
        'missing-dashscope',
        payload.python ?? null,
        null,
        `${candidate} 缺少 dashscope。`,
      )
      continue
    }
    const pythonVersion = payload.python ?? null
    if (pythonVersion === null) {
      lastFailure = runtimeUnavailable('probe-failed', null, null, `解释器 ${candidate} 未返回版本号。`)
      continue
    }
    const [major, minor] = versionParts(pythonVersion)
    const current: readonly [number, number] = [major, minor]
    if (current[0] < MIN_PYTHON[0] || (current[0] === MIN_PYTHON[0] && current[1] < MIN_PYTHON[1])) {
      problems.push(`${candidate} 是 Python ${pythonVersion}，低于 3.10`)
      lastFailure = runtimeUnavailable(
        'python-too-old',
        pythonVersion,
        payload.dashscope ?? null,
        `${candidate} 是 Python ${pythonVersion}，需要 3.10 或更高版本。`,
      )
      continue
    }
    return {
      ok: true,
      platform: process.platform,
      code: 'ok',
      pythonVersion,
      dashscopeVersion: payload.dashscope ?? null,
      detail: `${candidate} · Python ${pythonVersion} · dashscope ${payload.dashscope ?? 'unknown'}`,
    }
  }

  if (dashscopeMissing) {
    return runtimeUnavailable(
      'missing-dashscope',
      null,
      null,
      `没有找到装有 dashscope 的解释器：${problems.join('；')}。请执行 python3 -m pip install -U dashscope，或在「高级」里指定已安装 dashscope 的解释器路径。`,
    )
  }
  if (lastFailure !== null) return lastFailure
  return runtimeUnavailable(
    'missing-python',
    null,
    null,
    `没有找到可用的 Python：试过 ${tried.join('、')}。请安装 Python 3.10+ 并在「高级」里填写路径。`,
  )
}

/**
 * 跑一次桥接。
 *
 * @returns 子进程给出的一行 JSON；超时、被杀或输出不可解析时为 `null`。
 */
export async function runBridge(
  interpreter: string,
  request: BridgeRequest,
  options: {
    readonly timeoutMs: number
    readonly env?: NodeJS.ProcessEnv
    readonly signal?: AbortSignal | undefined
  },
): Promise<BridgeOutput | null> {
  const env = options.env ?? process.env
  const result = await runChild(interpreter, [BRIDGE_PATH], {
    input: `${JSON.stringify(request)}\n`,
    timeoutMs: options.timeoutMs,
    env: childEnv(env),
    signal: options.signal,
  })
  if (result.timedOut || result.spawnError !== null) return null
  const line = result.stdout.trim().split('\n').filter((value) => value !== '').pop() ?? ''
  if (line === '') return null
  try {
    const parsed: unknown = JSON.parse(line)
    if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { ok?: unknown }).ok !== 'boolean') {
      return null
    }
    return parsed as BridgeOutput
  } catch {
    return null
  }
}
