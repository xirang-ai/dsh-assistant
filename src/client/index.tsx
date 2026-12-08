/**
 * 浏览器入口：注册文案、侧栏入口与主面板，并惰性挂载 Remote 通道。
 *
 * 侧栏入口与 `main` 面板必须成对注册（AGENTS.md R10）：只注册 `main` 会在点击
 * 侧栏时抛 `layout.selectPanel: main panel "<id>" is not registered`，只注册
 * 侧栏则入口点不开。
 *
 * @module
 */
import { REMOTE_CONTRIBUTION } from '../remote/contract.ts'
import type { ClientContext, Disposer, TranslateFn, UiWorkspaceLike } from './context.ts'
import { AssistantIcon } from './icon.tsx'
import { AssistantPage } from './page.tsx'
import type { AssistantRemote } from './remote.ts'
import en from '../../locale/en.json' with { type: 'json' }
import zh from '../../locale/zh.json' with { type: 'json' }

/** 面板与侧栏入口共用的 id。 */
const PANEL_ID = 'assistant.workbench'
/** 文案命名空间，与 `remote.assistant` 同名。 */
const NAMESPACE = 'assistant'

/** 浏览器侧依赖的宿主服务。 */
export const inject = ['slots', 'locale', 'remote'] as const

/** 惰性挂载 Remote 命名空间；失败会保留 rejection，由面板展示原因。 */
function createChannel(ctx: ClientContext): () => Promise<AssistantRemote> {
  let pending: Promise<AssistantRemote> | undefined
  return () => {
    pending ??= (async () => {
      const remote = ctx.get<{ $mount(contribution: unknown): Promise<Disposer> }>('remote')
      await remote.$mount(REMOTE_CONTRIBUTION)
      return ctx.get<AssistantRemote>(`remote.${NAMESPACE}`)
    })()
    return pending
  }
}

/**
 * 读一次宿主的 `uiWorkspace`；没提供或不是预期的形状时返回 undefined。
 *
 * 为什么要「一次」：这个能力由另一个客户端插件提供，本插件 `apply` 时它可能还
 * 没装配好，所以探测放在面板挂载时（见 `inject` 里的 `probeWorkspace`），而不是
 * 插件启动时。
 *
 * @param ctx - 客户端上下文。
 */
export function probeWorkspace(ctx: ClientContext): UiWorkspaceLike | undefined {
  try {
    const workspace = ctx.get<UiWorkspaceLike | undefined>('uiWorkspace')
    return workspace !== undefined && typeof workspace.startSession === 'function'
      ? workspace
      : undefined
  } catch {
    return undefined
  }
}

/**
 * 把 `uiWorkspace.startSession` 折成一个只收提示词的函数。
 *
 * 找不到能力时返回 undefined，面板据此走 AC18 的降级路径：主按钮禁用、
 * 只留「复制提示词」，提示词内容与正常路径完全一致。
 *
 * @param workspace - {@link probeWorkspace} 的结果。
 */
export function createSessionStarter(
  workspace: UiWorkspaceLike | undefined,
): ((prompt: string) => void) | undefined {
  if (workspace === undefined) return undefined
  return (prompt: string) => {
    workspace.startSession(undefined, {
      prompt,
      whenDraftExists: 'append',
      agentPreset: 'standard',
    })
  }
}

/** 注册侧栏入口与主面板。 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NAMESPACE, { en, zh }), 'assistant: locale dictionaries')
  const t: TranslateFn = ctx.locale.bind(NAMESPACE)
  const data = createChannel(ctx)
  // 每次挂载面板时才探测：`uiWorkspace` 由另一个客户端插件提供，本插件 apply 的
  // 时候它往往还没装配好（拿早了会永远走降级路径）。
  const probe = (): { startSession?: (prompt: string) => void } => {
    const startSession = createSessionStarter(probeWorkspace(ctx))
    return startSession === undefined ? {} : { startSession }
  }

  ctx.slots.inject('main', () =>
    ctx.slots.register(
      {
        name: 'main',
        key: PANEL_ID,
        locale: NAMESPACE,
        inject: () => ({ t, data, ...probe() }),
      },
      AssistantPage,
    ),
  )

  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 43,
        locale: NAMESPACE,
        label: () => t('assistant.panel.title'),
      },
      AssistantIcon,
    ),
  )
}
