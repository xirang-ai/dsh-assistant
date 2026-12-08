/**
 * 宿主入口：打开插件自己的元数据库，把它发布成 `assistant` 服务，并在宿主带
 * Typert 网关时挂上面板数据通道。
 *
 * 打开数据库是副作用，全部放进 `ctx.effect`；返回的 disposer 是唯一允许
 * 关闭它的入口（AGENTS.md R2）。`typert` 是可选能力，用 `ctx.inject` 探测，
 * 不写进静态 `inject`（R4）。
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'

import { Config } from './config.ts'
import { describeError } from './errors.ts'
import { CosyVoiceProbes } from './cosyvoice/probe.ts'
import type { Config as AssistantConfig } from './config.ts'
import { ChatService } from './llm/service.ts'
import { DenialStore } from './permissions/audit.ts'
import { PermissionGate } from './permissions/gate.ts'
import { PermissionStore } from './permissions/store.ts'
import { PersonaService } from './personas/service.ts'
import { TYPERT_MANIFEST } from './remote/contract.ts'
import { AssistantWorkbenchService } from './remote/service.ts'
import { AssistantRuntime } from './runtime/assistant.ts'
import { SpeechService } from './speech/service.ts'
import { openAssistantDatabase } from './store/db.ts'
import { PreferenceStore } from './store/preferences.ts'
import { readPluginVersion } from './version.ts'
import { VoiceService } from './voices/service.ts'

/** 注册表对外暴露的最小接口：`typert` 服务实际提供了 `register`。 */
interface TypertRegistrar {
  register(contribution: unknown): () => void
}

/** 插件 id，同时是服务键与 patch 行 id。 */
export const name = 'assistant'

/** 没有必需的宿主服务；`typert` 在 apply 里按需探测。 */
export const inject = [] as const

export { Config }
export type { AssistantConfig }

/**
 * 把插件接到宿主上下文。
 * @param ctx - 本插件的宿主上下文。
 * @param config - 已校验的配置。
 */
export function apply(ctx: Context, config: AssistantConfig): void {
  const logger = ctx.logger('assistant')

  ctx.effect(() => {
    // 清单读不到或版本缺失时这里直接抛错：坏安装必须在加载期就可见（R8）。
    const database = openAssistantDatabase({
      version: readPluginVersion(),
      ...(config.dataDir === '' ? {} : { dataDir: config.dataDir }),
      log: logger,
    })

    // 探测器的生命周期与数据库一致：它持有的子进程必须在同一处清理（R2）。
    const probes = new CosyVoiceProbes({ database, config, log: logger })
    const voices = new VoiceService({ database, config, probes })
    const personas = new PersonaService(database, config)
    const preferences = new PreferenceStore(database)
    const permissions = new PermissionStore(database)
  const denials = new DenialStore(database)
    const chat = new ChatService(ctx, config, personas)
    const speech = new SpeechService(config, probes)

    // 守门是进程级的；运行时只在「受管会话」的轮次窗口里登记快照。
    // 用 inject 等工具服务就位：插件加载顺序不保证 tools 已经可用。
    const gate = new PermissionGate()
  gate.onDenied = (tool, sessionId) => {
    try {
      denials.record(tool, sessionId)
    } catch (error: unknown) {
      logger.warn('permission denial was not recorded: %s', describeError(error))
    }
  }
    const runtime = new AssistantRuntime(ctx, personas, permissions, gate)
    ctx.inject(['tools'], (toolCtx) => {
      if (!gate.install(toolCtx)) {
        logger.warn('tool guard was not installed: the tools service exposes no guard()')
      }
    })

    // 服务必须挂在插件自己的上下文上：Gateway 从描述表所属的上下文解析实现。
    ctx.provide('assistant', database)

    ctx.inject(['typert'], (registryCtx) => {
      const typert = registryCtx.get('typert') as unknown as TypertRegistrar | undefined
      if (typert === undefined) return
      void new AssistantWorkbenchService(
        ctx,
        database,
        config,
        probes,
        voices,
        personas,
        preferences,
        chat,
        speech,
        permissions,
        denials,
        runtime,
      )
      return typert.register(TYPERT_MANIFEST)
    })

    return () => {
      void runtime.dispose()
      probes.dispose()
      database.close()
    }
  }, 'assistant: metadata database')
}
