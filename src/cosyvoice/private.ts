/**
 * 私有部署链路：只发两个「无害」请求。
 *
 * CosyVoice 与 FunASR 都是 FastAPI，`GET /openapi.json` 能同时证明「端口上跑
 * 的是它」和「它开了哪些推理接口」；ASR 选 WebSocket 时只验证「端口上有
 * WebSocket 在听」（详设 §1 已说明这条限制，界面文案要如实表达）。
 *
 * @module
 */
import type { PrivateDraft, ProbeCode, ServiceId, ServiceProbe } from './types.ts'

/** CosyVoice 合成接口：出现任意一个就说明这台机器能合成。 */
const COSY_SYNTHESIS_PATHS = ['/inference_sft', '/inference_instruct', '/inference_instruct2']
/** CosyVoice 复刻相关接口：决定「音色」这盏灯。 */
const COSY_TIMBRE_PATHS = ['/inference_zero_shot', '/inference_cross_lingual']
/** FunASR 的识别接口。 */
const ASR_PATHS = ['/api/v1/asr']

/** WebSocket 的最小形状；避免把宿主 Node 的全局类型写死在这里。 */
export interface WebSocketLike {
  close(): void
  addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: { readonly once?: boolean },
  ): void
}

/** 测试注入点：默认用 Node 内置的全局 WebSocket。 */
export type WebSocketFactory = (url: string) => WebSocketLike

/** 一次 HTTP 探测的结论。 */
type HttpOutcome =
  | { readonly ok: true; readonly paths: readonly string[] }
  | { readonly ok: false; readonly code: ProbeCode; readonly detail: string }

function redProbe(
  id: ServiceId,
  code: ProbeCode,
  detail: string,
  target: string,
  latencyMs: number | null,
): ServiceProbe {
  return { id, state: 'red', code, detail, latencyMs, target }
}

function greenProbe(
  id: ServiceId,
  detail: string,
  target: string,
  latencyMs: number | null,
): ServiceProbe {
  return { id, state: 'green', code: null, detail, latencyMs, target }
}

/** 网络错误折算成红灯原因；`cause.code` 是 Node 的底层码。 */
export function classifyNetworkError(error: unknown): { code: ProbeCode; detail: string } {
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : String(error)
  const cause = (error as { cause?: { code?: string } }).cause
  const causeCode = typeof cause?.code === 'string' ? cause.code : ''
  const text = `${causeCode} ${message}`
  if (name === 'TimeoutError' || /timeout|timed out/i.test(text)) {
    return { code: 'timeout', detail: `请求在限定时间内没有完成：${message}` }
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|name or service not known/i.test(text)) {
    return { code: 'dns', detail: `域名解析失败：${message}` }
  }
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET|connection refused|connection reset/i.test(text)) {
    return { code: 'unreachable', detail: `连接被拒绝或网络不可达：${message}` }
  }
  return { code: 'unreachable', detail: message }
}

/**
 * WebSocket 的 `error` 事件是 `ErrorEvent`：真正的错误挂在 `event.error` 上，
 * 直接把事件对象交给 `classifyNetworkError` 只会得到 `[object ErrorEvent]`。
 * Node 内置 WebSocket 的失败通常是 `AggregateError`，底层码藏在 `errors[]`/`cause` 里，
 * 所以这里顺着这条链把 `code` 与非空 `message` 都捡出来。
 */
export function normalizeWebSocketError(event: unknown): Error {
  const queue: unknown[] = [event]
  const seen = new Set<unknown>()
  const codes: string[] = []
  const messages: string[] = []
  while (queue.length > 0 && seen.size < 12) {
    const item = queue.shift()
    if (item === null || typeof item !== 'object' || seen.has(item)) continue
    seen.add(item)
    const record = item as { message?: unknown; error?: unknown; code?: unknown; cause?: unknown; errors?: unknown }
    const code = typeof record.code === 'string' ? record.code.trim() : ''
    if (code !== '') codes.push(code)
    const message = typeof record.message === 'string' ? record.message.trim() : ''
    // `ErrorEvent.message` 有时只是错误类型名（例如 `TypeError`），这种没有信息量。
    if (message !== '' && !/^(TypeError|Error|AbortError|AggregateError)$/.test(message)) messages.push(message)
    queue.push(record.error, record.cause)
    if (Array.isArray(record.errors)) queue.push(...record.errors)
  }
  const text = [...new Set([...codes, ...messages])].join('：')
  if (text === '') return new Error('端口上没有 WebSocket 在听，或者握手被拒绝。')
  return Object.assign(new Error(text), codes.length > 0 ? { cause: { code: codes[0] } } : {})
}

/** 路径清单里是否出现了任意一个目标接口。 */
function hasAnyPath(paths: readonly string[], wanted: readonly string[]): boolean {
  return wanted.some((wantedPath) => paths.some((path) => path === wantedPath || path.startsWith(`${wantedPath}/`)))
}

/** `GET /openapi.json`：拿到 paths 就算这台服务在听，且确实是那个框架。 */
export async function fetchOpenApiPaths(options: {
  readonly url: string
  readonly timeoutMs: number
  readonly fetchImpl: typeof fetch
  readonly signal?: AbortSignal | undefined
}): Promise<HttpOutcome> {
  const started = Date.now()
  try {
    const response = await options.fetchImpl(options.url, {
      method: 'GET',
      redirect: 'manual',
      signal: options.signal ?? AbortSignal.timeout(options.timeoutMs),
      headers: { accept: 'application/json' },
    })
    if (!response.ok) {
      const code: ProbeCode = response.status >= 500 ? 'server-error' : 'wrong-service'
      return {
        ok: false,
        code,
        detail: `GET ${options.url} 返回 HTTP ${response.status}（耗时 ${Date.now() - started}ms）。`,
      }
    }
    const body: unknown = await response.json()
    const paths = body !== null && typeof body === 'object' ? (body as { paths?: unknown }).paths : undefined
    if (paths === null || typeof paths !== 'object') {
      return { ok: false, code: 'wrong-service', detail: `GET ${options.url} 的响应里没有 openapi 的 paths。` }
    }
    return { ok: true, paths: Object.keys(paths) }
  } catch (error) {
    const classified = classifyNetworkError(error)
    return { ok: false, code: classified.code, detail: classified.detail }
  }
}

/** 只验证「端口上有 WebSocket 在听」。 */
export function probeWebSocket(options: {
  readonly url: string
  readonly timeoutMs: number
  readonly factory: WebSocketFactory
}): Promise<WebSocketOutcome> {
  return new Promise((resolve) => {
    let settled = false
    let socket: WebSocketLike
    const finish = (result: WebSocketOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {
        // 已经关掉了；不需要额外处理。
      }
      resolve(result)
    }
    const timer = setTimeout(() => {
      finish({
        ok: false,
        code: 'timeout',
        detail: `${options.url} 在 ${options.timeoutMs}ms 内没有完成 WebSocket 握手。`,
      })
    }, options.timeoutMs)
    timer.unref?.()

    try {
      socket = options.factory(options.url)
    } catch (error) {
      clearTimeout(timer)
      const classified = classifyNetworkError(error)
      resolve({
        ok: false,
        code: classified.code,
        detail: `${options.url} 无法建立 WebSocket 连接：${classified.detail}`,
      })
      return
    }

    socket.addEventListener('open', () => {
      finish({ ok: true, detail: `WebSocket 握手成功（${options.url}），仅证明端口上有服务在听。` })
    })
    socket.addEventListener('error', (event: unknown) => {
      const classified = classifyNetworkError(normalizeWebSocketError(event))
      finish({
        ok: false,
        code: classified.code,
        detail: `${options.url} 无法建立 WebSocket 连接：${classified.detail}`,
      })
    })
    socket.addEventListener('close', () => {
      finish({
        ok: false,
        code: 'wrong-service',
        detail: `${options.url} 在握手完成前关闭了连接。`,
      })
    })
  })
}

/** {@link probePrivate} 的结果。 */
export interface PrivateProbeResult {
  readonly services: Record<ServiceId, ServiceProbe>
}

/** ASR 那一路的结论：HTTP 拿路径，WS 只看握手。 */
type AsrOutcome =
  | { readonly kind: 'http'; readonly value: HttpOutcome }
  | { readonly kind: 'ws'; readonly value: WebSocketOutcome }
  | null

/** WebSocket 探测的结论。 */
type WebSocketOutcome =
  | { readonly ok: true; readonly detail: string }
  | { readonly ok: false; readonly code: ProbeCode; readonly detail: string }

/**
 * 跑一次私有部署探测：合成 + 音色共用一个 HTTP 目标，识别另算。
 *
 * 两个目标并行；任何一个超时都不会拖住另一个（`Promise.all` 里各自带
 * `AbortSignal.timeout`）。
 */
export async function probePrivate(options: {
  readonly draft: PrivateDraft
  readonly targets: Record<ServiceId, string>
  readonly timeoutMs: number
  readonly fetchImpl?: typeof fetch
  readonly webSocketFactory?: WebSocketFactory
  readonly signal?: AbortSignal | undefined
}): Promise<PrivateProbeResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const factory: WebSocketFactory =
    options.webSocketFactory ??
    ((url: string) => {
      const ctor = (globalThis as { WebSocket?: new (target: string) => WebSocketLike }).WebSocket
      if (ctor === undefined) throw new Error('当前 Node 运行时没有内置 WebSocket（需要 Node 22+）。')
      return new ctor(url)
    })

  const cosy = options.draft.cosyVoice
  const asr = options.draft.asr
  const cosyConfigured = cosy.address.trim() !== ''
  const asrConfigured = asr.address.trim() !== ''

  const cosyPromise: Promise<HttpOutcome | null> = cosyConfigured
    ? fetchOpenApiPaths({
        url: `http://${cosy.address.trim()}:${cosy.port}/openapi.json`,
        timeoutMs: options.timeoutMs,
        fetchImpl,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })
    : Promise.resolve(null)

  const asrPromise: Promise<AsrOutcome> = !asrConfigured
    ? Promise.resolve(null)
    : asr.protocol === 'ws'
      ? probeWebSocket({
          url: `ws://${asr.address.trim()}:${asr.port}`,
          timeoutMs: options.timeoutMs,
          factory,
        }).then((value) => ({ kind: 'ws' as const, value }))
      : fetchOpenApiPaths({
          url: `http://${asr.address.trim()}:${asr.port}/openapi.json`,
          timeoutMs: options.timeoutMs,
          fetchImpl,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        }).then((value) => ({ kind: 'http' as const, value }))

  const [cosyOutcome, asrOutcome] = await Promise.all([cosyPromise, asrPromise])

  let synthesis: ServiceProbe
  let timbre: ServiceProbe
  if (cosyOutcome === null) {
    synthesis = redProbe('synthesis', 'not-configured', '未填写 Cosy Voice 地址。', options.targets.synthesis, null)
    timbre = redProbe('timbre', 'not-configured', '未填写 Cosy Voice 地址。', options.targets.timbre, null)
  } else if (!cosyOutcome.ok) {
    synthesis = redProbe('synthesis', cosyOutcome.code, cosyOutcome.detail, options.targets.synthesis, null)
    timbre = redProbe('timbre', cosyOutcome.code, cosyOutcome.detail, options.targets.timbre, null)
  } else {
    const paths = cosyOutcome.paths
    synthesis = hasAnyPath(paths, COSY_SYNTHESIS_PATHS)
      ? greenProbe('synthesis', '服务在听，且暴露了 CosyVoice 推理接口。', options.targets.synthesis, null)
      : redProbe(
          'synthesis',
          'wrong-service',
          `端口在听，但 openapi 里没有 CosyVoice 推理接口（现有 ${paths.length} 条路径）。`,
          options.targets.synthesis,
          null,
        )
    timbre = hasAnyPath(paths, COSY_TIMBRE_PATHS)
      ? greenProbe('timbre', '服务在听，且暴露了复刻音色接口。', options.targets.timbre, null)
      : redProbe(
          'timbre',
          'wrong-service',
          '端口在听，但 openapi 里没有复刻音色接口（inference_zero_shot / inference_cross_lingual）。',
          options.targets.timbre,
          null,
        )
  }

  let asrProbe: ServiceProbe
  if (asrOutcome === null) {
    asrProbe = redProbe('asr', 'not-configured', '未填写识别服务地址。', options.targets.asr, null)
  } else if (asrOutcome.kind === 'ws') {
    asrProbe = asrOutcome.value.ok
      ? greenProbe('asr', asrOutcome.value.detail, options.targets.asr, null)
      : redProbe('asr', asrOutcome.value.code, asrOutcome.value.detail, options.targets.asr, null)
  } else if (!asrOutcome.value.ok) {
    asrProbe = redProbe('asr', asrOutcome.value.code, asrOutcome.value.detail, options.targets.asr, null)
  } else {
    const paths = asrOutcome.value.paths
    asrProbe = hasAnyPath(paths, ASR_PATHS)
      ? greenProbe('asr', '服务在听，且暴露了 FunASR 识别接口（/api/v1/asr）。', options.targets.asr, null)
      : redProbe(
          'asr',
          'wrong-service',
          `端口在听，但 openapi 里没有 /api/v1/asr（现有 ${paths.length} 条路径）。`,
          options.targets.asr,
          null,
        )
  }

  return { services: { synthesis, timbre, asr: asrProbe } }
}
