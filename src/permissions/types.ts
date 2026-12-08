/**
 * 权限档案的纯 JSON 契约。
 *
 * 这一页只管助手自己：档位决定它能调用哪些工具，分组只在「自定义」档里
 * 生效。类型必须能 `JSON.stringify`，面板与宿主共用同一份（R20）。
 *
 * @module
 */

/** 助手自己的权限档位。 */
export type PermissionTier = 'assistant' | 'butler' | 'custom'

/** 能力分组；每个分组对应一组模型可见工具，见 `catalog.ts`。 */
export type PermissionGroupId =
  | 'filesRead'
  | 'filesWrite'
  | 'shell'
  | 'sessions'
  | 'skills'
  | 'mcp'
  | 'network'
  | 'orchestration'
  | 'system'

/** 文件写入范围；与宿主的沙箱模式同名。 */
export type PermissionSandbox = 'workspace-write' | 'danger-full-access'

/** 九组开关的完整取值。 */
export type PermissionGroups = Readonly<Record<PermissionGroupId, boolean>>

/** 一份完整档案。 */
export interface PermissionProfile {
  /** 当前档位。 */
  readonly tier: PermissionTier
  /** 自定义分组；预设档位下原样保留，便于切回来。 */
  readonly groups: PermissionGroups
  /** 自定义档位的沙箱；预设档位由档位决定，这里只是保留值。 */
  readonly sandbox: PermissionSandbox
}

/** 一次局部修改；未提交的字段保持原值。 */
export interface PermissionPatch {
  readonly tier?: PermissionTier
  /** 只提交发生变化的分组；未知分组会被忽略。 */
  readonly groups?: Readonly<Partial<Record<PermissionGroupId, boolean>>>
  readonly sandbox?: PermissionSandbox
}

/** 生效结果：档位算出来的沙箱与工具白名单。 */
export interface PermissionResolution {
  readonly tier: PermissionTier
  readonly sandbox: PermissionSandbox
  /** 允许的工具名；`'*'` 表示不设限。 */
  readonly tools: readonly string[]
}

/** 一条被权限档位挡下的工具调用。 */
export interface PermissionDenial {
  /** 被拒绝的模型可见工具名。 */
  readonly tool: string
  /** 发起调用的助手会话 id。 */
  readonly sessionId: string
  /** 拒绝时间（ISO 8601，UTC）。 */
  readonly at: string
}

/** 面板读到的完整状态。 */
export interface PermissionView {
  readonly profile: PermissionProfile
  readonly resolution: PermissionResolution
  /** 最近一次修改时间（ISO 8601，UTC）；从未改过为空串。 */
  readonly updatedAt: string
  /** 最近的拦截记录，新的在前。 */
  readonly denials: readonly PermissionDenial[]
}
