/**
 * 探测编排：把「读草稿 → 校验 → 分发链路 → 推导三盏灯 → 落盘」串起来。
 *
 * 三个约束（详设 §5）：
 * - 单飞：新的一轮取消上一轮，上一轮的结果不写盘；
 * - 结果只由宿主计算，客户端拿到的永远是成品快照（AC7）；
 * - 密钥只在内存与子进程 stdin 里：出境前过 {@link redactSecrets}（AC19）。
 *
 * @module
 */
import type { Config as AssistantConfig } from '../config.ts'
import { AssistantError, redactSecrets } from '../errors.ts'
import type { AssistantDatabase } from '../store/db.ts'
import { probeAliyun } from './aliyun.ts'
import { buildAssistantPrompt } from './assistantPrompt.ts'
import {
  credentialMissing,
  describeTargets,
  unconfiguredServices,
  validateDraft,
} from './draft.ts'
import { probePrivate } from './private.ts'
import { detectRuntime } from './python.ts'
import {
  readDraftOverride,
  loadSnapshot,
  writeDraftOverride,
  writeSnapshot,
} from './status.ts'
import {
  SERVICE_IDS,
  type ModelOption,
  type ProbeResult,
  type ProbeCode,
  type RuntimeInfo,
  type ServiceConfigDraft,
  type ServiceId,
  type ServiceProbe,
  type ServiceStatusSnapshot,
  type VoiceOption,
} from './types.ts'

/** 只用到两档日志；`ctx.logger()` 的返回值结构上满足它。 */
export interface ProbeLogger {
  info(message: string): void
  warn(message: string): void
}

/** 探测依赖。 */
export interface ProbeDeps {
  readonly database: AssistantDatabase
  readonly config: AssistantConfig
  readonly log: ProbeLogger
  /** 读取环境变量与密钥的入口；测试用。 */
  readonly env?: NodeJS.ProcessEnv
}

/** 把宿主配置折成一份草稿；两条链路都带上，切换接入方式不丢已填内容。 */
export function draftFromConfig(config: AssistantConfig): ServiceConfigDraft {
  return {
    provider: config.provider,
    aliyun: {
      baseUrl: config.aliyun.baseUrl,
      workspaceId: config.aliyun.workspaceId,
      apiKey: config.aliyun.apiKey,
      ttsModel: config.aliyun.ttsModel,
      asrModel: config.aliyun.asrModel,
      voice: config.aliyun.voice,
      pythonPath: config.aliyun.pythonPath,
    },
    private: {
      cosyVoice: { address: config.private.cosyVoice.address, port: config.private.cosyVoice.port },
      asr: {
        protocol: config.private.asr.protocol,
        address: config.private.asr.address,
        port: config.private.asr.port,
      },
      voice: config.private.voice,
    },
  }
}

function synthetic(
  id: ServiceId,
  code: ProbeCode,
  detail: string,
  target: string,
): ServiceProbe {
  return { id, state: 'red', code, detail, latencyMs: null, target }
}

function snapshotOf(
  provider: ServiceConfigDraft['provider'],
  services: Record<ServiceId, ServiceProbe>,
  source: ServiceStatusSnapshot['source'],
  checkedAt: string | null,
  extras: {
    readonly voices?: readonly VoiceOption[]
    readonly models?: readonly ModelOption[]
    readonly runtime?: RuntimeInfo | null
    readonly workspace?: string | null
  } = {},
): ServiceStatusSnapshot {
  return {
    checkedAt,
    source,
    provider,
    services,
    voices: extras.voices ?? [],
    models: extras.models ?? [],
    runtime: extras.runtime ?? null,
    workspace: extras.workspace ?? null,
    aggregate: SERVICE_IDS.every((id) => services[id].state === 'green') ? 'green' : 'red',
  }
}

/** 面板背后真正的探测执行者。 */
export class CosyVoiceProbes {
  private readonly database: AssistantDatabase
  private readonly config: AssistantConfig
  private readonly log: ProbeLogger
  private readonly env: NodeJS.ProcessEnv
  private inflight: { controller: AbortController; promise: Promise<ServiceStatusSnapshot> } | null =
    null
  private runtimeCache: { key: string; value: RuntimeInfo } | null = null

  constructor(deps: ProbeDeps) {
    this.database = deps.database
    this.config = deps.config
    this.log = deps.log
    this.env = deps.env ?? process.env
  }

  /** 当前生效的草稿：存过就用存的，否则回落到宿主配置。 */
  draft(): ServiceConfigDraft {
    const stored = readDraftOverride(this.database.db)
    return stored ?? draftFromConfig(this.config)
  }

  /** 当前快照；不会触发任何网络请求。 */
  snapshot(): ServiceStatusSnapshot {
    return loadSnapshot(this.database.db, this.draft())
  }

  /** 交接用的提示词：三盏灯、失败原因、平台与版本都在里面（AC13）。 */
  prompt(draft: ServiceConfigDraft = this.draft(), snapshot?: ServiceStatusSnapshot): string {
    return buildAssistantPrompt({
      draft,
      snapshot: snapshot ?? this.snapshot(),
      platform: process.platform,
      arch: process.arch,
    })
  }

  /** 用未保存的草稿测一次；不写配置，但会写结果（AC8）。 */
  async test(draft: ServiceConfigDraft): Promise<ProbeResult> {
    const snapshot = await this.run(draft, 'test')
    return { snapshot, prompt: this.prompt(draft, snapshot) }
  }

  /** 存配置再测一次（AC9）；字段不合法时直接抛给面板。 */
  async save(draft: ServiceConfigDraft): Promise<ProbeResult> {
    const validation = validateDraft(draft)
    if (!validation.ok) {
      throw new AssistantError(
        'ASSISTANT_INVALID_INPUT',
        `assistant: cosy voice draft is invalid (${Object.keys(validation.errors).join(', ')})`,
      )
    }
    writeDraftOverride(this.database.db, draft)
    const snapshot = await this.run(draft, 'save')
    return { snapshot, prompt: this.prompt(draft, snapshot) }
  }

  /** 停掉还在跑的探测；由插件的 disposer 调用。 */
  dispose(): void {
    this.inflight?.controller.abort()
    this.inflight = null
  }

  /** 单飞：新的一轮里上一轮立刻作废，且没有写盘机会。 */
  private run(
    draft: ServiceConfigDraft,
    source: 'test' | 'save',
  ): Promise<ServiceStatusSnapshot> {
    this.inflight?.controller.abort()
    const controller = new AbortController()
    const promise = this.execute(draft, source, controller.signal).finally(() => {
      if (this.inflight?.promise === promise) this.inflight = null
    })
    this.inflight = { controller, promise }
    return promise
  }

  private async execute(
    draft: ServiceConfigDraft,
    source: 'test' | 'save',
    signal: AbortSignal,
  ): Promise<ServiceStatusSnapshot> {
    const targets = describeTargets(draft)
    const checkedAt = new Date().toISOString()

    const unconfigured = unconfiguredServices(draft)
    // 三盏全缺才算「还没开始配」：一条都没填时不做任何请求。只缺一半（比如私有部署
    // 只填了 Cosy Voice 地址）时仍然去探测已配的那一侧，缺的那一侧留给链路自己标红。
    if (unconfigured.length === SERVICE_IDS.length) {
      const services = {} as Record<ServiceId, ServiceProbe>
      for (const id of SERVICE_IDS) {
        services[id] = synthetic(
          id,
          'not-configured',
          '还缺必填项：先选模型与音色（或填地址）。',
          targets[id],
        )
      }
      return snapshotOf(draft.provider, services, source, null)
    }

    if (credentialMissing(draft)) {
      const detail = '还没有填写 API Key。'
      const services = {} as Record<ServiceId, ServiceProbe>
      for (const id of SERVICE_IDS) {
        services[id] = synthetic(id, 'missing-credential', detail, targets[id])
      }
      return this.persist(snapshotOf(draft.provider, services, source, null))
    }

    if (signal.aborted) throw this.superseded()

    if (draft.provider === 'private') {
      const result = await probePrivate({
        draft: draft.private,
        targets,
        timeoutMs: this.config.probeTimeoutMs,
        signal,
      })
      if (signal.aborted) throw this.superseded()
      return this.persist(snapshotOf(draft.provider, result.services, source, checkedAt))
    }

    const apiKey = draft.aliyun.apiKey
    const runtime = await this.runtime(draft.aliyun.pythonPath, signal)
    if (signal.aborted) throw this.superseded()
    if (!runtime.ok) {
      const services = {} as Record<ServiceId, ServiceProbe>
      for (const id of SERVICE_IDS) {
        services[id] = synthetic(id, 'missing-runtime', runtime.detail, targets[id])
      }
      return this.persist(snapshotOf(draft.provider, services, source, checkedAt, { runtime }))
    }

    const result = await probeAliyun({
      aliyun: draft.aliyun,
      apiKey,
      timeoutMs: this.config.probeTimeoutMs,
      targets,
      env: this.env,
      signal,
      runtime,
    })
    if (signal.aborted) throw this.superseded()

    const services = {} as Record<ServiceId, ServiceProbe>
    for (const id of SERVICE_IDS) {
      const probe = result.services[id]
      services[id] = { ...probe, detail: redactSecrets(probe.detail, [apiKey]) }
    }
    return this.persist(
      snapshotOf(draft.provider, services, source, checkedAt, {
        voices: result.voices,
        models: result.models,
        runtime: result.runtime,
        workspace: result.workspace,
      }),
    )
  }

  /** 解释器探测结果按「路径 + 超时」缓存；换了路径就重测（详设 §5）。 */
  private async runtime(pythonPath: string, signal: AbortSignal): Promise<RuntimeInfo> {
    const key = `${pythonPath}|${this.config.probeTimeoutMs}`
    if (this.runtimeCache?.key === key) return this.runtimeCache.value
    const value = await detectRuntime({
      configuredPath: pythonPath,
      timeoutMs: this.config.probeTimeoutMs,
      env: this.env,
      signal,
    })
    this.runtimeCache = { key, value }
    return value
  }

  /** 写盘失败不该让面板看不到结果；记一条日志就够了。 */
  private persist(snapshot: ServiceStatusSnapshot): ServiceStatusSnapshot {
    if (!this.database.report.writable) return snapshot
    try {
      writeSnapshot(this.database.db, snapshot)
    } catch (error) {
      this.log.warn(`assistant: failed to persist cosy voice status: ${String(error)}`)
    }
    return snapshot
  }

  private superseded(): AssistantError {
    return new AssistantError('ASSISTANT_CONFLICT', 'assistant: probe superseded by a newer round')
  }
}
