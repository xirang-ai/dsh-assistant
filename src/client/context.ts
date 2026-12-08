/**
 * 面板依赖的最小客户端上下文契约。
 *
 * 类型包 `dsh-client-ui-slots` 不随插件安装；这里只声明本插件用到的
 * 方法，组件保持纯 props（AGENTS.md R20）。
 *
 * @module
 */
import type { RemoteContributionLike } from './remote.ts'

/** 释放函数。 */
export type Disposer = () => void

/** 文案函数；`{name}` 占位符由 locale 服务替换。 */
export type TranslateFn = (key: string, params?: Readonly<Record<string, string | number>>) => string

/** locale 服务。 */
export interface LocaleService {
  register(
    namespace: string,
    dictionaries: {
      readonly en: Readonly<Record<string, string>>
      readonly zh: Readonly<Record<string, string>>
    },
  ): Disposer
  bind(namespace: string): TranslateFn
  getLocale(): { readonly active: string; readonly locales: readonly { readonly id: string }[] }
}

/** 槽位注册参数（只列本插件用到的字段）。 */
export interface SlotOptions<Props> {
  readonly name: string
  readonly id?: string
  readonly key?: string
  readonly order?: number
  readonly locale?: string
  readonly label?: () => string
  readonly inject?: () => Props
}

/**
 * 槽位服务。
 *
 * 组件拿到的 props 分两半：`inject` 返回的业务 props，加上宿主按作用域补的
 * 标准 props。所以 `inject` 只提供一部分，`Props` 由组件自己声明。
 */
export interface SlotService {
  register<Props extends object>(
    options: SlotOptions<Partial<Props>>,
    component: (props: Props) => unknown,
  ): Disposer
  inject(slot: string, declare: () => Disposer): Disposer
}

/**
 * 新建会话时可以带上的初始化参数。
 *
 * 这是宿主 `dsh-client-ui-workspace` 契约里 {@link StartSessionOptions} 的子集：
 * 只声明本插件真的会传的字段，避免把宿主类型拖进浏览器构建。
 */
export interface StartSessionOptionsLike {
  readonly prompt?: string
  readonly whenDraftExists?: 'replace' | 'append' | 'keep'
  readonly agentPreset?: string
}

/** `uiWorkspace` 服务里本插件用到的那一个方法（AC18 的降级依据）。 */
export interface UiWorkspaceLike {
  startSession(workspaceId: string | undefined, options?: StartSessionOptionsLike): void
}

/**
 * 宿主补的标准 prop：问「当前用户能不能做这个动作」。
 *
 * 由 `dsh-api-remote-access` 发布，走 `global` 资源，不发请求。
 */
export type UseRemoteAccess = (action: string) => boolean

/** Remote 挂载入口。 */
export interface RemoteService {
  $mount(contribution: RemoteContributionLike): Promise<Disposer>
}

/** 插件拿到的客户端上下文。 */
export interface ClientContext {
  effect(setup: () => Disposer, label?: string): Disposer
  readonly locale: LocaleService
  readonly slots: SlotService
  get<T>(name: string): T
}
