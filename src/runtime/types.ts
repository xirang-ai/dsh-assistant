/**
 * 助手执行链路上跨进程传递的纯 JSON 类型。
 *
 * 一轮对话分三步：`turn.start` 立刻返回凭据，客户端用 `turn.poll` 取进度
 * 与最终文本，必要时 `turn.cancel` 中断。中间态只留在宿主内存里，不落库。
 *
 * @module
 */
import type { PermissionTier } from '../permissions/types.ts'

/** 一轮对话的状态。 */
export type AssistantTurnStatus = 'running' | 'done' | 'failed' | 'cancelled'

/** 主进程正在做什么；`null` 表示暂无更细的信息。 */
export type AssistantTurnActivity = { readonly kind: 'tool'; readonly name: string } | null

/** 开始一轮对话。 */
export interface AssistantTurnStart {
  /** 复用上一轮的会话；省略表示新开一段对话。 */
  readonly conversationId?: string
  /** 用哪个角色的人设与模型路线。 */
  readonly personaId: string
  /** 用户这一次说的话。 */
  readonly text: string
}

/** `turn.start` 的结果。 */
export interface AssistantTurnHandle {
  readonly conversationId: string
  readonly turnId: string
  /** 这一轮实际使用的档位，用于界面提示。 */
  readonly tier: PermissionTier
}

/** 查询一轮对话。 */
export interface AssistantTurnPoll {
  readonly turnId: string
}

/** 一轮对话的当前快照。 */
export interface AssistantTurnSnapshot {
  readonly status: AssistantTurnStatus
  /** 已经生成的回复文本；`running` 时可能是空串。 */
  readonly text: string
  readonly activity: AssistantTurnActivity
  /** 失败原因；其它状态为 `null`。 */
  readonly error: string | null
}

/** 中断一轮对话。 */
export interface AssistantTurnCancel {
  readonly turnId: string
}

/** `turn.cancel` 的结果。 */
export interface AssistantTurnCancelResult {
  readonly cancelled: boolean
}
