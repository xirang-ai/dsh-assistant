/**
 * 阿里云百炼链路：解释器探测 → 桥接调用 → 三盏灯的推导。
 *
 * 这里只有「两组数据」：`models.list`（决定合成与识别）与 `voices.list`
 * （决定音色）。两组是两套独立权限，任何一组失败都不该把另一组拉红（AC5）。
 *
 * @module
 */
import { normalizeBaseUrl } from './draft.ts'
import { presetVoicesForModel } from './aliyunVoices.ts'
import { detectRuntime, runBridge } from './python.ts'
import type { BridgeGroupError, BridgeOutput } from './python.ts'
import type {
  AliyunDraft,
  ModelOption,
  ProbeCode,
  RuntimeInfo,
  ServiceId,
  ServiceProbe,
  VoiceOption,
} from './types.ts'

/** 合成模型的能力标签。 */
const TTS_CAPABILITIES = new Set(['tts', 'realtime-text-to-speech'])

/** 识别模型的能力标签。 */
const ASR_CAPABILITIES = new Set(['asr', 'realtime-asr'])

/** 这些是音色复刻 / 字幕 / 翻译类模型，哪怕带了 TTS/ASR 标签也不该进候选。 */
const NON_SYNTHESIS_MODEL = /enrollment|captioner|speech-biasing|livetranslate/i

/** 一组的失败折算成的红灯原因。 */
export function classifyBridgeError(error: BridgeGroupError): ProbeCode {
  const status = error.statusCode
  if (status === 401 || status === 403) return 'unauthorized'
  if (status !== null && status >= 500) return 'server-error'
  const text = `${error.code} ${error.message}`
  if (/unauthor|authentic|invalidapikey|apikey/i.test(text)) return 'unauthorized'
  if (/timeout|timed out/i.test(text)) return 'timeout'
  if (/enotfound|eai_again|getaddrinfo|name or service not known|\bdns\b/i.test(text)) return 'dns'
  if (/econnrefused|ehostunreach|enetunreach|econnreset|connection refused|connection reset/i.test(text)) {
    return 'unreachable'
  }
  if (/modulenotfound|importerror|missingdependency/i.test(text)) return 'missing-runtime'
  return 'server-error'
}

/**
 * 判断一个模型是合成、识别，还是与语音无关。
 *
 * 百炼的模型列表里同时有文本、图像、视频、3D 模型，单看名字会把大量无关模型
 * 归到合成里。优先用 `capabilities`；老返回体没有该字段时才退回名字启发式。
 */
export function modelKind(
  id: string,
  capabilities?: readonly string[],
): 'tts' | 'asr' | null {
  const caps = (capabilities ?? []).map((capability) => capability.toLowerCase())
  if (caps.length > 0) {
    if (caps.some((capability) => TTS_CAPABILITIES.has(capability))) return 'tts'
    if (caps.some((capability) => ASR_CAPABILITIES.has(capability))) return 'asr'
    return null
  }
  if (/paraformer|sensevoice|funasr|(^|[-_])asr([-_]|$)|asr-/i.test(id)) return 'asr'
  if (/cosyvoice|sambert|tts/i.test(id)) return 'tts'
  return null
}

/** 把平台返回的音色部署状态收宽成三种；认不出就保留 null。 */
export function voiceStatus(status: string | null): VoiceOption['status'] {
  const upper = (status ?? '').toUpperCase()
  if (upper === 'DEPLOYING' || upper === 'OK' || upper === 'UNDEPLOYED') return upper
  return null
}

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

/** {@link deriveAliyunStatus} 的输入。 */
export interface AliyunDerivationInput {
  /** 桥接输出；`null` 表示进程超时或没给出可用 JSON。 */
  readonly bridge: BridgeOutput | null
  readonly runtime: RuntimeInfo
  readonly aliyun: AliyunDraft
  readonly targets: Record<ServiceId, string>
  readonly latencyMs: number | null
}

/** {@link deriveAliyunStatus} 的结果。 */
export interface AliyunDerivation {
  readonly services: Record<ServiceId, ServiceProbe>
  readonly models: readonly ModelOption[]
  readonly voices: readonly VoiceOption[]
  /** 当前业务空间：优先取 voices 响应头，读不到时回落到请求里指定的空间。 */
  readonly workspace: string | null
}

/**
 * 由桥接结果推导三盏灯。
 *
 * 优先级（详设 §4）：运行时不就绪 → 三盏 missing-runtime；桥接失败 → 三盏
 * bridge-error；否则 models 组只影响合成与识别、voices 组只影响音色。
 */
export function deriveAliyunStatus(input: AliyunDerivationInput): AliyunDerivation {
  const { runtime, aliyun, targets, latencyMs } = input
  const empty = {
    models: [] as readonly ModelOption[],
    voices: [] as readonly VoiceOption[],
    workspace: null as string | null,
  }

  if (!runtime.ok) {
    const detail = runtime.detail
    return {
      ...empty,
      services: {
        synthesis: redProbe('synthesis', 'missing-runtime', detail, targets.synthesis, null),
        timbre: redProbe('timbre', 'missing-runtime', detail, targets.timbre, null),
        asr: redProbe('asr', 'missing-runtime', detail, targets.asr, null),
      },
    }
  }

  const bridge = input.bridge
  if (bridge === null) {
    const detail = `桥接进程在限定时间内没有返回可用结果（Python ${runtime.pythonVersion ?? '未知'}）。`
    return {
      ...empty,
      services: {
        synthesis: redProbe('synthesis', 'bridge-error', detail, targets.synthesis, null),
        timbre: redProbe('timbre', 'bridge-error', detail, targets.timbre, null),
        asr: redProbe('asr', 'bridge-error', detail, targets.asr, null),
      },
    }
  }

  if (!bridge.ok) {
    const mapped =
      bridge.code === 'MissingDependency' || bridge.stage === 'import'
        ? 'missing-runtime'
        : classifyBridgeError({ code: bridge.code, statusCode: null, message: bridge.message })
    const code: ProbeCode = mapped === 'server-error' ? 'bridge-error' : mapped
    const detail = `桥接在 ${bridge.stage} 阶段失败：${bridge.code} ${bridge.message}`.trim()
    return {
      ...empty,
      services: {
        synthesis: redProbe('synthesis', code, detail, targets.synthesis, null),
        timbre: redProbe('timbre', code, detail, targets.timbre, null),
        asr: redProbe('asr', code, detail, targets.asr, null),
      },
    }
  }

  const seenModels = new Set<string>()
  const models: ModelOption[] = []
  for (const item of bridge.models ?? []) {
    if (NON_SYNTHESIS_MODEL.test(item.model) || seenModels.has(item.model)) continue
    const kind = modelKind(item.model, item.capabilities)
    if (kind === null) continue
    seenModels.add(item.model)
    models.push({ id: item.model, kind })
  }

  const presets = presetVoicesForModel(aliyun.ttsModel).map((voice) => ({
    id: voice.id,
    name: voice.name,
    status: 'OK' as const,
    source: 'builtin' as const,
  }))
  const cloned = (bridge.voices ?? []).map((item) => ({
    id: item.voiceId,
    status: voiceStatus(item.status),
    source: 'cloned' as const,
  }))
  const seenVoices = new Set<string>()
  const voices: VoiceOption[] = []
  for (const voice of [...presets, ...cloned]) {
    if (seenVoices.has(voice.id)) continue
    seenVoices.add(voice.id)
    voices.push(voice)
  }
  const manual = aliyun.voice.trim()
  if (manual !== '' && !seenVoices.has(manual)) {
    voices.push({ id: manual, status: null, source: 'manual' })
  }

  const modelsCode: ProbeCode | null =
    bridge.modelsError !== null
      ? classifyBridgeError(bridge.modelsError)
      : bridge.models === null
        ? 'wrong-service'
        : null
  const voicesCode: ProbeCode | null =
    bridge.voicesError !== null
      ? classifyBridgeError(bridge.voicesError)
      : bridge.voices === null
        ? 'wrong-service'
        : null

  const modelsDetail = (): string =>
    bridge.modelsError !== null
      ? `models.list 失败：${bridge.modelsError.code} ${bridge.modelsError.message}`.trim()
      : 'models.list 返回的结构不像百炼模型列表。'
  const voicesDetail = (): string =>
    bridge.voicesError !== null
      ? `voices.list 失败：${bridge.voicesError.code} ${bridge.voicesError.message}`.trim()
      : 'voices.list 返回的结构不像百炼音色列表。'

  const modelsGreen = modelsCode === null
  const voicesGreen = voicesCode === null

  // 北京节点之外（国际站网关）不支持 paraformer：这是「配置错了」，不是权限问题。
  const international = /dashscope-intl/i.test(normalizeBaseUrl(aliyun.baseUrl) || aliyun.baseUrl)
  const asrRegionBlocked = modelsGreen && international && aliyun.asrModel.startsWith('paraformer-')

  const synthesis = modelsGreen
    ? greenProbe(
        'synthesis',
        `models.list 成功，共 ${models.length} 个语音模型。`,
        targets.synthesis,
        latencyMs,
      )
    : redProbe('synthesis', modelsCode ?? 'server-error', modelsDetail(), targets.synthesis, latencyMs)

  const asr = asrRegionBlocked
    ? redProbe(
        'asr',
        'region-unsupported',
        'paraformer 只在智能语音交互（北京）提供：国际站网关不支持该模型。',
        targets.asr,
        latencyMs,
      )
    : modelsGreen
      ? greenProbe('asr', `models.list 成功，共 ${models.length} 个语音模型。`, targets.asr, latencyMs)
      : redProbe('asr', modelsCode ?? 'server-error', modelsDetail(), targets.asr, latencyMs)

  const timbre = voicesGreen
    ? greenProbe(
        'timbre',
        `voices.list 成功，共 ${cloned.length} 个复刻音色；另有 ${presets.length} 个内置音色候选。`,
        targets.timbre,
        latencyMs,
      )
    : redProbe('timbre', voicesCode ?? 'server-error', voicesDetail(), targets.timbre, latencyMs)

  return { services: { synthesis, timbre, asr }, models, voices, workspace: bridge.workspace ?? null }
}

/** 跑一次阿里云链路：解释器探测 + 桥接，返回推导好的三盏灯。 */
export async function probeAliyun(options: {
  readonly aliyun: AliyunDraft
  readonly apiKey: string
  readonly timeoutMs: number
  readonly targets: Record<ServiceId, string>
  readonly env?: NodeJS.ProcessEnv
  readonly signal?: AbortSignal | undefined
  readonly runtime?: RuntimeInfo | undefined
}): Promise<{
  services: Record<ServiceId, ServiceProbe>
  models: readonly ModelOption[]
  voices: readonly VoiceOption[]
  workspace: string | null
  runtime: RuntimeInfo
}> {
  const runtime =
    options.runtime ??
    (await detectRuntime({
      configuredPath: options.aliyun.pythonPath,
      timeoutMs: options.timeoutMs,
      ...(options.env === undefined ? {} : { env: options.env }),
      signal: options.signal,
    }))

  if (!runtime.ok) {
    return { ...deriveAliyunStatus({
      bridge: null,
      runtime,
      aliyun: options.aliyun,
      targets: options.targets,
      latencyMs: null,
    }), runtime }
  }

  const interpreter = interpreterFor(runtime, options.aliyun.pythonPath)
  const started = Date.now()
  const bridge = await runBridge(
    interpreter,
    {
      apiKey: options.apiKey,
      baseUrl: options.aliyun.baseUrl.trim(),
      workspaceId: options.aliyun.workspaceId.trim(),
      timeoutMs: options.timeoutMs,
      want: ['models', 'voices'],
    },
    {
      timeoutMs: options.timeoutMs + 3_000,
      ...(options.env === undefined ? {} : { env: options.env }),
      signal: options.signal,
    },
  )
  const latencyMs = Date.now() - started
  const derived = deriveAliyunStatus({
    bridge,
    runtime,
    aliyun: options.aliyun,
    targets: options.targets,
    latencyMs,
  })
  return { ...derived, runtime }
}

/** 解释器路径：`RuntimeInfo.detail` 的第一段就是它实际用的命令。 */
function interpreterFor(runtime: RuntimeInfo, configuredPath: string): string {
  const head = runtime.detail.split(' · ')[0]?.trim() ?? ''
  if (head !== '') return head
  return configuredPath.trim() !== '' ? configuredPath.trim() : 'python3'
}
