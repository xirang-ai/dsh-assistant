/**
 * 权限的执行链：用宿主 agent loop 跑一轮对话，并在轮次边界上套用权限档案。
 *
 * 每一轮开始前把档案解析成「允许的工具名」快照，交给 {@link PermissionGate}；
 * 轮中改设置不会影响正在跑的一轮。沙箱与审批走宿主公开的权限预设与
 * `approval.setPolicy`，插件自己不持有沙箱状态。
 *
 * 会话（conversation）复用同一个 agent，因此多轮之间模型记得上下文；
 * 换角色时沿用原来的会话，只换提示词里的身份会在下一轮才生效——这一版
 * 先按「一段对话一个角色」处理：角色变了就新开一段。
 *
 * @module
 */
import { randomUUID } from 'node:crypto'

import type { Context } from '@deepseek-ai/cordis'

import { AssistantError, describeError } from '../errors.ts'
import { resolvePermission } from '../permissions/catalog.ts'
import type { PermissionGate } from '../permissions/gate.ts'
import type { PermissionStore } from '../permissions/store.ts'
import type { PermissionResolution } from '../permissions/types.ts'
import { installRuntimeTools } from '../tools/runtime-tools.ts'
import type { PersonaService } from '../personas/service.ts'
import type { Persona } from '../personas/types.ts'
import type {
  AssistantTurnActivity,
  AssistantTurnCancel,
  AssistantTurnCancelResult,
  AssistantTurnHandle,
  AssistantTurnPoll,
  AssistantTurnSnapshot,
  AssistantTurnStart,
  AssistantTurnStatus,
} from './types.ts'

/** 消息角色里最小可用的形状；与宿主的 `UserMessage` 结构一致。 */
interface UserMessageLike {
  readonly id: string
  readonly role: 'user'
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly source: { readonly kind: 'user' }
}

/** 宿主 agent 句柄里本模块用到的最小能力。 */
interface AgentLike {
  readonly id: string
  readonly ctx: Context
  readonly session: unknown
  followup(message: UserMessageLike): void
  whenIdle(): Promise<void>
  cancel(cause: { readonly kind: 'user' }): void
}

/** 宿主 agent 注册表。 */
interface AgentsLike {
  create(options: {
    readonly sessionId: string
    readonly meta?: { readonly cwd?: string; readonly agentPreset?: string }
    readonly agentOptions?: { readonly provider?: string; readonly model?: string }
    readonly setup?: (agentCtx: Context, agent: AgentLike) => void | Promise<void>
  }): Promise<{ readonly agent: AgentLike; dispose(): Promise<void> }>
}

/** 权限预设服务。 */
interface PresetsLike {
  set(session: unknown, name: string): unknown
}

/** 代理预设注册表：新 agent 要挂上预设才会拿到工具。 */
interface AgentPresetsLike {
  readonly defaultId?: string
  mount(ctx: Context, id?: string): Promise<{ readonly id: string }>
}

/** 审批服务。 */
interface ApprovalLike {
  setPolicy(agent: AgentLike, policy: 'ask' | 'never'): void
}

/** 工作区注册表。 */
interface WorkspacesLike {
  list(): readonly { readonly path: string }[]
}

/** 会话里一段可复用的对话。 */
interface Conversation {
  readonly id: string
  readonly personaId: string
  readonly handle: { readonly agent: AgentLike; dispose(): Promise<void> }
  appliedSandbox: string | null
  activeTurnId: string | null
}

interface MutableTurn {
  readonly id: string
  readonly conversationId: string
  readonly sessionId: string
  status: AssistantTurnStatus
  text: string
  activity: AssistantTurnActivity
  error: string | null
}

/** 已经结束的轮次保留数量；避免长会话把内存撑大。 */
const KEPT_TURNS = 40

/** 助手运行时。 */
export class AssistantRuntime {
  private readonly conversations = new Map<string, Conversation>()
  private readonly turns = new Map<string, MutableTurn>()
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly personas: PersonaService,
    private readonly permissions: PermissionStore,
    private readonly gate: PermissionGate,
  ) {}

  /**
   * 开始一轮对话。
   *
   * @param input - 角色、文本与可选的会话 id。
   * @returns 供轮询与取消使用的凭据。
   */
  async start(input: AssistantTurnStart): Promise<AssistantTurnHandle> {
    if (this.disposed) {
      throw new AssistantError('ASSISTANT_UNAVAILABLE', 'assistant: runtime is disposed')
    }
    const text = input.text.trim()
    if (text === '') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: turn text is required')
    }
    const persona = this.personas.get(input.personaId)
    const resolution = resolvePermission(this.permissions.profile())
    const conversation = await this.conversation(input.conversationId, persona)
    if (conversation.activeTurnId !== null) {
      throw new AssistantError('ASSISTANT_CONFLICT', 'assistant: previous turn is still running')
    }
    await this.applyPermissions(conversation, resolution)

    const turn: MutableTurn = {
      id: randomUUID(),
      conversationId: conversation.id,
      sessionId: conversation.handle.agent.id,
      status: 'running',
      text: '',
      activity: null,
      error: null,
    }
    this.turns.set(turn.id, turn)
    conversation.activeTurnId = turn.id
    this.gate.begin(conversation.handle.agent.id, resolution.tools)
    this.prune()

    conversation.handle.agent.followup({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    })
    void this.settle(conversation, turn)
    return { conversationId: conversation.id, turnId: turn.id, tier: resolution.tier }
  }

  /**
   * 读取一轮的当前进展。
   *
   * @param input - 轮次 id。
   * @returns 快照；未知轮次抛出 `ASSISTANT_NOT_FOUND`。
   */
  poll(input: AssistantTurnPoll): AssistantTurnSnapshot {
    const turn = this.turns.get(input.turnId)
    if (turn === undefined) {
      throw new AssistantError('ASSISTANT_NOT_FOUND', 'assistant: turn not found')
    }
    return {
      status: turn.status,
      text: turn.text,
      activity: turn.activity,
      error: turn.error,
    }
  }

  /**
   * 中断一轮对话。
   *
   * @param input - 轮次 id。
   * @returns 是否真的发出了中断。
   */
  cancel(input: AssistantTurnCancel): AssistantTurnCancelResult {
    const turn = this.turns.get(input.turnId)
    if (turn === undefined || turn.status !== 'running') return { cancelled: false }
    const conversation = this.conversations.get(turn.conversationId)
    if (conversation === undefined) return { cancelled: false }
    conversation.handle.agent.cancel({ kind: 'user' })
    turn.status = 'cancelled'
    return { cancelled: true }
  }

  /** 释放所有 agent；插件卸载时调用。 */
  async dispose(): Promise<void> {
    this.disposed = true
    const handles = [...this.conversations.values()]
    this.conversations.clear()
    this.turns.clear()
    this.gate.dispose()
    await Promise.allSettled(handles.map((conversation) => conversation.handle.dispose()))
  }

  /** 取或建一段对话。 */
  private async conversation(
    conversationId: string | undefined,
    persona: Persona,
  ): Promise<Conversation> {
    if (conversationId !== undefined) {
      const existing = this.conversations.get(conversationId)
      if (existing === undefined) {
        throw new AssistantError('ASSISTANT_NOT_FOUND', 'assistant: conversation not found')
      }
      if (existing.personaId !== persona.id) {
        throw new AssistantError(
          'ASSISTANT_INVALID_INPUT',
          'assistant: persona cannot change within a conversation',
        )
      }
      return existing
    }
    const agents = this.ctx.get('agents') as Partial<AgentsLike> | undefined
    if (agents === undefined || typeof agents.create !== 'function') {
      throw new AssistantError('ASSISTANT_UNAVAILABLE', 'assistant: agent runtime is unavailable')
    }
    const prompt = this.personas.systemPrompt(persona)
    const cwd = this.workspacePath()
    const presets = this.ctx.get('agentPresets') as Partial<AgentPresetsLike> | undefined
    const presetId = typeof presets?.defaultId === 'string' && presets.defaultId !== ''
      ? presets.defaultId
      : undefined
    const route = persona.llmProvider !== '' && persona.llmModel !== ''
      ? { provider: persona.llmProvider, model: persona.llmModel }
      : undefined
    const id = randomUUID()
    const meta = {
      ...(cwd === undefined ? {} : { cwd }),
      ...(presetId === undefined ? {} : { agentPreset: presetId }),
    }
    const handle = await agents.create({
      sessionId: id,
      ...(Object.keys(meta).length === 0 ? {} : { meta }),
      ...(route === undefined ? {} : { agentOptions: route }),
      setup: async (agentCtx) => {
        // 预设挂在 agent 自己的作用域上：工具、指令包与压缩策略都来自它。
        // 没有这一步，新 agent 只会看到宿主直接注册的那几个工具。
        if (presetId !== undefined && presets !== undefined && typeof presets.mount === 'function') {
          await presets.mount(agentCtx, presetId)
        }
        const sections = agentCtx.get('systemPrompt') as
          | { section(section: { name: string; order: number; text: string; interpolate?: boolean }): unknown }
          | undefined
        sections?.section({ name: 'assistant-persona', order: 100, text: prompt, interpolate: false })
        installRuntimeTools(agentCtx)
        this.subscribe(agentCtx, id)
      },
    })
    const conversation: Conversation = {
      id,
      personaId: persona.id,
      handle,
      appliedSandbox: null,
      activeTurnId: null,
    }
    this.conversations.set(id, conversation)
    return conversation
  }

  /** 订阅这个 agent 的会话事件，折算成一轮的进度。 */
  private subscribe(agentCtx: Context, conversationId: string): void {
    const on = agentCtx.on as unknown as (
      name: string,
      listener: (session: unknown, event: unknown) => void,
    ) => unknown
    on.call(agentCtx, 'session/event', (_session, event) => this.absorb(conversationId, event))
  }

  /** 把一条会话事件折进当前轮次。 */
  private absorb(conversationId: string, event: unknown): void {
    if (typeof event !== 'object' || event === null) return
    const record = event as { type?: unknown; data?: unknown }
    const conversation = this.conversations.get(conversationId)
    const turnId = conversation?.activeTurnId ?? null
    if (turnId === null) return
    const turn = this.turns.get(turnId)
    if (turn === undefined) return
    const data = record.data as Record<string, unknown> | undefined
    if (data === undefined) return
    switch (record.type) {
      case 'assistant/message': {
        const text = messageText(data['message'])
        if (text !== '') turn.text = text
        break
      }
      case 'tool/call': {
        const name = data['name']
        if (typeof name === 'string' && name !== '') turn.activity = { kind: 'tool', name }
        break
      }
      case 'turn/end': {
        const reason = data['reason'] as { kind?: unknown; error?: unknown } | undefined
        const kind = reason?.kind
        if (kind === 'aborted') turn.status = 'cancelled'
        else if (kind === 'blocked') {
          turn.status = 'failed'
          turn.error = 'assistant: turn was blocked'
        } else if (kind === 'error') {
          turn.status = 'failed'
          turn.error = describeError(reason?.error)
        }
        break
      }
      default:
        break
    }
  }

  /** 等这一轮空转，落定最终状态并解除快照。 */
  private async settle(conversation: Conversation, turn: MutableTurn): Promise<void> {
    try {
      await conversation.handle.agent.whenIdle()
      if (turn.status === 'running') turn.status = 'done'
    } catch (error) {
      turn.status = 'failed'
      turn.error = describeError(error)
    } finally {
      if (turn.status === 'done' && turn.text === '') {
        turn.status = 'failed'
        turn.error = 'assistant: turn produced no reply'
      }
      turn.activity = null
      conversation.activeTurnId = null
      this.gate.end(turn.sessionId)
    }
  }

  /** 把权限档位写进这个 agent 的沙箱与审批。 */
  private async applyPermissions(
    conversation: Conversation,
    resolution: PermissionResolution,
  ): Promise<void> {
    const presets = this.ctx.get('permissionPresets') as Partial<PresetsLike> | undefined
    if (presets?.set !== undefined && conversation.appliedSandbox !== resolution.sandbox) {
      const name = resolution.sandbox === 'danger-full-access' ? 'danger-full-access' : 'workspace-write'
      try {
        await presets.set(conversation.handle.agent.session, name)
        conversation.appliedSandbox = resolution.sandbox
      } catch (error) {
        this.logger.warn('permission preset "%s" was not applied: %s', name, describeError(error))
      }
    }
    const approval = this.ctx.get('approval') as Partial<ApprovalLike> | undefined
    approval?.setPolicy?.(conversation.handle.agent, 'never')
  }

  /** 第一个工作区的路径，作为受管会话的默认目录。 */
  private workspacePath(): string | undefined {
    const registry = this.ctx.get('workspaceRegistry') as Partial<WorkspacesLike> | undefined
    try {
      const first = registry?.list?.()[0]
      if (first !== undefined && first.path !== '') return first.path
    } catch {
      // 没有工作区服务时退回宿主默认目录。
    }
    return undefined
  }

  /** 丢掉过老的轮次记录。 */
  private prune(): void {
    while (this.turns.size > KEPT_TURNS) {
      const oldest = this.turns.keys().next()
      if (oldest.done === true) return
      this.turns.delete(oldest.value)
    }
  }

  private get logger(): { warn(message: string, ...args: unknown[]): void } {
    return this.ctx.logger('assistant')
  }
}

/** 从助手消息里取纯文本；非文本块被忽略。 */
function messageText(message: unknown): string {
  if (typeof message !== 'object' || message === null) return ''
  const content = (message as { content?: unknown }).content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const record = block as { type?: unknown; text?: unknown }
    if (record.type === 'text' && typeof record.text === 'string') parts.push(record.text)
  }
  return parts.join('').trim()
}
