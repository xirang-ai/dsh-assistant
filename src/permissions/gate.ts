/**
 * 工具守门：把权限档案变成进程内的单调拒绝。
 *
 * 宿主 `tools.guard()` 只能拒绝、不能放行，且对进程内每一次工具调用求值，
 * 所以这里用「受管会话快照」划出作用范围：只有插件自己创建、且当前轮次
 * 登记过的会话才受管；其它会话（用户的普通对话、子代理）原样放行。
 *
 * 快照在一轮开始时写入、轮结束时清除——轮中改设置不会改变进行中的一轮。
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'

import { toolAllowed } from './catalog.ts'

/** 守门看到的工具调用；只声明用得到的字段，避免把宿主类型带进来。 */
interface GuardExecution {
  readonly name: string
  readonly agent?: { readonly id: string }
}

/** 宿主工具服务里本模块用到的最小能力。 */
interface ToolsLike {
  guard(guard: (exec: GuardExecution) => string | undefined): () => void
}

/** 一轮的权限快照：会话 id → 允许的工具名（`'*'` 表示全部）。 */
export class PermissionGate {
  private readonly snapshots = new Map<string, readonly string[]>()
  private disposeGuard: (() => void) | null = null
  /** 拒绝回调；插件用它把拒绝写进拦截记录。 */
  onDenied: ((tool: string, sessionId: string) => void) | null = null

  /**
   * 在插件上下文里登记守门。
   *
   * 宿主没有工具服务时静默跳过：权限页仍然可用，只是这一版没有执行链。
   *
   * @param ctx - 插件上下文。
   * @returns 是否真的装上了守门。
   */
  install(ctx: Context): boolean {
    const tools = ctx.get('tools') as Partial<ToolsLike> | undefined
    if (tools === undefined || typeof tools.guard !== 'function') return false
    this.disposeGuard = tools.guard((exec) => this.check(exec))
    return true
  }

  /**
   * 登记一轮的权限快照。
   *
   * @param sessionId - 受管会话。
   * @param tools - 允许的工具名。
   */
  begin(sessionId: string, tools: readonly string[]): void {
    this.snapshots.set(sessionId, [...tools])
  }

  /**
   * 解除一轮的快照；之后这个会话不再受管。
   *
   * @param sessionId - 受管会话。
   */
  end(sessionId: string): void {
    this.snapshots.delete(sessionId)
  }

  /**
   * 求值一次工具调用。
   *
   * @param exec - 工具调用。
   * @returns 拒绝原因；允许时返回 undefined。
   */
  check(exec: GuardExecution): string | undefined {
    const sessionId = exec.agent?.id
    if (sessionId === undefined) return undefined
    const tools = this.snapshots.get(sessionId)
    if (tools === undefined) return undefined
    if (toolAllowed(tools, exec.name)) return undefined
    try {
      this.onDenied?.(exec.name, sessionId)
    } catch {
      // 记不上账不能把这一轮变成别的错误：拒绝本身已经发生。
    }
    return `当前权限档位不允许调用工具「${exec.name}」。请在设置 → 权限管理里打开对应的能力分组。`
  }

  /** 撤掉守门并清空快照。 */
  dispose(): void {
    this.disposeGuard?.()
    this.disposeGuard = null
    this.snapshots.clear()
  }

  /** 当前受管的会话数；给测试与诊断用。 */
  get size(): number {
    return this.snapshots.size
  }
}
