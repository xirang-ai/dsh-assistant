/**
 * 私有部署的合成调用。
 *
 * 官方 CosyVoice FastAPI 只有推理接口：zero-shot 需要参考文本与参考音频，
 * cross-lingual 只需要参考音频。v1 统一走非流式（`stream=false`），拿回
 * 一整段 WAV 再交给浏览器播放。
 *
 * @module
 */
import type { CosyProvider, PrivateDraft, ProbeCode } from '../cosyvoice/types.ts'
import { classifyNetworkError, fetchOpenApiPaths } from '../cosyvoice/private.ts'
import { AssistantError } from '../errors.ts'
import { ensureWav } from './audio.ts'
import type { VoiceSynthesisMode } from './types.ts'

/** 合成失败的结论；detail 可直接展示，已脱敏。 */
export interface PrivateSynthesisFailure {
  readonly code: ProbeCode
  readonly detail: string
}

/** 合成成功的结果。 */
export interface PrivateSynthesisSuccess {
  readonly bytes: Buffer
  readonly mimeType: string
  readonly format: 'wav'
}

export type PrivateSynthesisOutcome =
  | { readonly ok: true; readonly value: PrivateSynthesisSuccess }
  | { readonly ok: false; readonly error: PrivateSynthesisFailure }

/** 合成响应体的上限，防止坏服务把内存打满。 */
const MAX_AUDIO_BYTES = 32 * 1024 * 1024

/** 把 HTTP 状态码折成探测码。 */
function statusCode(status: number): ProbeCode {
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 404) return 'wrong-service'
  if (status >= 500) return 'server-error'
  return 'server-error'
}

/** 截断服务端错误正文，避免把整页 HTML 塞进界面。 */
function shortBody(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  return trimmed.length > 800 ? `${trimmed.slice(0, 800)}…` : trimmed
}

/**
 * 调一次 zero-shot / cross-lingual。
 * @param options - 当前私有草稿、模式、参考文本、参考音频与试听文本。
 */
export async function synthesizePrivate(options: {
  readonly draft: PrivateDraft
  readonly mode: VoiceSynthesisMode
  readonly promptText: string
  readonly audio: Uint8Array
  readonly text: string
  readonly timeoutMs: number
  readonly fetchImpl?: typeof fetch
  readonly signal?: AbortSignal | undefined
}): Promise<PrivateSynthesisOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch
  const address = options.draft.cosyVoice.address.trim()
  const port = options.draft.cosyVoice.port
  const origin = `http://${address}:${port}`
  const path = options.mode === 'zero_shot' ? '/inference_zero_shot' : '/inference_cross_lingual'
  const url = `${origin}${path}`

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('timeout')), options.timeoutMs)
  timer.unref?.()
  const forwardAbort = (): void => controller.abort(options.signal?.reason)
  options.signal?.addEventListener('abort', forwardAbort, { once: true })

  try {
    const form = new FormData()
    form.set('tts_text', options.text)
    form.set('stream', 'false')
    form.set('speed', '1.0')
    if (options.mode === 'zero_shot') form.set('prompt_text', options.promptText)
    const promptBytes = new Uint8Array(options.audio)
    form.set('prompt_wav', new Blob([promptBytes], { type: 'audio/wav' }), 'prompt.wav')

    let response: Response
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      })
    } catch (error) {
      if (options.signal?.aborted === true) {
        return { ok: false, error: { code: 'timeout', detail: '试听已取消。' } }
      }
      const classified = classifyNetworkError(error)
      return {
        ok: false,
        error: { code: classified.code, detail: `${path} 请求失败：${classified.detail}` },
      }
    }

    if (!response.ok) {
      let body = ''
      try {
        body = shortBody(await response.text())
      } catch {
        // 错误正文读不出来也不影响状态码。
      }
      return {
        ok: false,
        error: {
          code: statusCode(response.status),
          detail: `POST ${path} 返回 HTTP ${response.status}${body === '' ? '' : `：${body}`}`,
        },
      }
    }

    const declared = Number(response.headers.get('content-length') ?? '0')
    if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES) {
      return {
        ok: false,
        error: { code: 'server-error', detail: `合成结果超过 ${MAX_AUDIO_BYTES} 字节，已拒绝。` },
      }
    }
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.byteLength === 0) {
      return { ok: false, error: { code: 'server-error', detail: '合成接口返回了空音频。' } }
    }
    if (bytes.byteLength > MAX_AUDIO_BYTES) {
      return {
        ok: false,
        error: { code: 'server-error', detail: `合成结果超过 ${MAX_AUDIO_BYTES} 字节，已拒绝。` },
      }
    }
    const contentType = response.headers.get('content-type') ?? ''
    const declaredRate = Number(response.headers.get('x-sample-rate') ?? '24000')
    const sampleRate = Number.isFinite(declaredRate) ? declaredRate : 24_000
    const audio = ensureWav(bytes, sampleRate)
    const mimeType = contentType.toLowerCase().startsWith('audio/') ? contentType : 'audio/wav'
    return { ok: true, value: { bytes: audio, mimeType, format: 'wav' } }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', forwardAbort)
  }
}

/** 合成前先确认服务与接口都在，避免把「服务不可达」说成「合成失败」。 */
export async function checkPrivateSynthesisTarget(options: {
  readonly draft: PrivateDraft
  readonly timeoutMs: number
  readonly fetchImpl?: typeof fetch
  readonly signal?: AbortSignal | undefined
}): Promise<PrivateSynthesisFailure | null> {
  const address = options.draft.cosyVoice.address.trim()
  if (address === '') {
    return { code: 'not-configured', detail: '还没有填写私有 Cosy Voice 服务地址。' }
  }
  const fetched = await fetchOpenApiPaths({
    url: `http://${address}:${options.draft.cosyVoice.port}/openapi.json`,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl ?? fetch,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  if (!fetched.ok) return { code: fetched.code, detail: fetched.detail }
  const wanted = ['/inference_zero_shot', '/inference_cross_lingual']
  if (!wanted.some((path) => fetched.paths.some((item) => item === path))) {
    return {
      code: 'wrong-service',
      detail: '服务没有提供 zero-shot / cross-lingual 接口，可能不是 CosyVoice FastAPI。',
    }
  }
  return null
}

/** 给调用方一个统一的失败错误。 */
export function privateSynthesisError(failure: PrivateSynthesisFailure): AssistantError {
  return new AssistantError('ASSISTANT_UNAVAILABLE', failure.detail)
}

/** 让类型检查看到 provider 约束（调用方只允许 private）。 */
export function assertPrivateProvider(provider: CosyProvider): void {
  if (provider !== 'private') {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', `expected private provider, got ${provider}`)
  }
}
