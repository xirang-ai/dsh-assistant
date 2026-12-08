/**
 * 助手自己的只读能力工具：列工作区、列会话、读会话内容。
 *
 * 宿主的 `session_*` 工具只按「调用方的当前工作区」授权，助手档要的是整个实例，
 * 所以这三个工具由插件提供，注册在助手 agent 自己的作用域上——别的 agent
 * 不会看见它们，助手的权限快照里也把它们算进「读取会话」这一组。
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'

/** 单条消息最多带出的字符数。 */
const MESSAGE_MAX = 2_000
/** 一次会话读取最多带出的字符数。 */
const READ_MAX = 16_000
/** 会话列表一次最多返回的条数。 */
const SESSION_PAGE_MAX = 100
/** 会话读取一次最多返回的消息条数。 */
const MESSAGE_PAGE_MAX = 200

/** 工作区注册表里本模块用到的部分。 */
interface WorkspaceLike {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly sessionIds: readonly string[]
}

interface WorkspacesLike {
  list(): readonly WorkspaceLike[]
}

interface SessionHeaderLike {
  readonly id: string
  readonly createdAt: number
  readonly cwd?: string
  readonly origin?: 'subagent'
  readonly agentPreset?: string
}

interface SessionRecordLike {
  readonly header: SessionHeaderLike
  readonly live: boolean
  readonly persisted: boolean
}

interface TitleResultLike {
  readonly status: 'fulfilled' | 'rejected'
  readonly value?: {
    readonly session: SessionHeaderLike
    /** 标题快照对象；真正的标题文字在它的 `title` 字段上。 */
    readonly title?: { readonly title: string }
  }
}

interface SessionEventLike {
  readonly seq: number
  readonly type: string
  readonly data?: unknown
}

interface SessionQueryLike {
  listSessions(signal?: AbortSignal): Promise<readonly SessionRecordLike[]>
  readTitleSnapshots(ids: readonly string[], signal?: AbortSignal): Promise<readonly TitleResultLike[]>
  readSession(id: string): Promise<{ readonly session: SessionHeaderLike; readonly events: readonly SessionEventLike[] }>
}

/** 工具注册表里本模块用到的最小接口。 */
interface ToolsLike {
  register(definition: unknown): () => void
}

/** 一条消息的显示形状。 */
interface TranscriptLine {
  readonly role: string
  readonly text: string
}

/** 截断一段文本，并在末尾说明截掉了多少。 */
function clamp(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}…（已截断 ${text.length - max} 个字符）`
}

/** 从内容块数组里取出可读文本；图片等非文本块只留占位。 */
function blocksToText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const record = block as { type?: unknown; text?: unknown }
    if (record.type === 'text' && typeof record.text === 'string') parts.push(record.text)
    else if (record.type === 'image') parts.push('[图片]')
  }
  return parts.join('\n').trim()
}

/** 把一条会话事件折算成角色与文本；不是消息事件时返回 undefined。 */
function transcriptOf(event: SessionEventLike): TranscriptLine | undefined {
  const data = event.data
  if (typeof data !== 'object' || data === null) return undefined
  const record = data as { content?: unknown; message?: { content?: unknown } }
  if (event.type === 'user/message') {
    const text = blocksToText(record.content)
    return text === '' ? undefined : { role: 'user', text: clamp(text, MESSAGE_MAX) }
  }
  if (event.type === 'assistant/message') {
    const text = blocksToText(record.message?.content)
    return text === '' ? undefined : { role: 'assistant', text: clamp(text, MESSAGE_MAX) }
  }
  return undefined
}

/** 会话标题：读不到就用 cwd 的最后一段兜底。 */
function fallbackTitle(header: SessionHeaderLike): string {
  if (header.cwd === undefined) return header.id.slice(0, 8)
  const parts = header.cwd.split('/').filter(Boolean)
  return parts.at(-1) ?? header.cwd
}

/** 在助手 agent 的作用域里注册三个只读工具。 */
export function installRuntimeTools(agentCtx: Context): void {
  const tools = agentCtx.get('tools') as Partial<ToolsLike> | undefined
  if (tools === undefined || typeof tools.register !== 'function') return

  tools.register(defineTool({
    name: 'assistant_workspaces',
    description: 'List every workspace of this DSH instance: id, title, absolute path and session count. '
      + 'Use this before reading sessions so you can tell which workspace a session belongs to.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          workspaces: {
            type: 'array',
            required: true,
            description: 'Workspaces, most recently updated first.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                path: { type: 'string', required: true },
                sessionCount: { type: 'number', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.workspaces.map(row => `${row.title} · ${row.path} · ${row.sessionCount} 个会话`).join('\n'),
      }],
    },
    async execute() {
      const registry = agentCtx.get('workspaceRegistry') as Partial<WorkspacesLike> | undefined
      const workspaces = registry === undefined || typeof registry.list !== 'function' ? [] : registry.list()
      return {
        workspaces: workspaces.map(workspace => ({
          id: workspace.id,
          title: workspace.title,
          path: workspace.path,
          sessionCount: workspace.sessionIds.length,
        })),
      }
    },
  }))

  tools.register(defineTool({
    name: 'assistant_sessions',
    description: 'List sessions across every workspace of this DSH instance, newest first. '
      + 'Pass a workspace id to narrow the list. Use assistant_session_read to read one session.',
    parameters: {
      workspace: { type: 'string', description: 'Workspace id from assistant_workspaces. Omit to list all workspaces.' },
      limit: { type: 'number', description: 'Page size, 1-100. Defaults to 20.' },
      offset: { type: 'number', description: 'Rows to skip. Defaults to 0.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          total: { type: 'number', required: true, description: 'Matching sessions before pagination.' },
          sessions: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                workspaceId: { type: 'string', description: 'Owning workspace, when the session belongs to one.' },
                cwd: { type: 'string' },
                createdAt: { type: 'string', required: true, description: 'ISO timestamp.' },
                live: { type: 'boolean', required: true },
                subagent: { type: 'boolean', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.sessions.map(row => `${row.createdAt} · ${row.title} · ${row.id}`).join('\n')
          || '没有匹配的会话。',
      }],
    },
    execute: async (args, exec) => {
      const query = agentCtx.get('sessionQuery') as Partial<SessionQueryLike> | undefined
      if (query === undefined || typeof query.listSessions !== 'function') {
        throw new Error('assistant: the session query service is unavailable')
      }
      const registry = agentCtx.get('workspaceRegistry') as Partial<WorkspacesLike> | undefined
      const workspaces = registry === undefined || typeof registry.list !== 'function' ? [] : registry.list()
      const limit = Math.min(Math.max(Math.trunc(args.limit ?? 20), 1), SESSION_PAGE_MAX)
      const offset = Math.max(Math.trunc(args.offset ?? 0), 0)
      const workspaceOf = new Map<string, string>()
      for (const workspace of workspaces) {
        for (const sessionId of workspace.sessionIds) workspaceOf.set(sessionId, workspace.id)
      }
      const wanted = args.workspace === undefined ? undefined : args.workspace
      const records = (await query.listSessions(exec.signal))
        .filter(record => wanted === undefined || workspaceOf.get(record.header.id) === wanted)
        .slice()
        .sort((left, right) => right.header.createdAt - left.header.createdAt)
      const page = records.slice(offset, offset + limit)
      const titles = typeof query.readTitleSnapshots === 'function'
        ? await query.readTitleSnapshots(page.map(record => record.header.id), exec.signal).catch(() => [])
        : []
      const titleOf = new Map<string, string>()
      for (const result of titles) {
        const snapshot = result.status === 'fulfilled' ? result.value : undefined
        if (snapshot?.title !== undefined) titleOf.set(snapshot.session.id, snapshot.title.title)
      }
      return {
        total: records.length,
        sessions: page.map(record => ({
          id: record.header.id,
          title: titleOf.get(record.header.id) ?? fallbackTitle(record.header),
          ...(workspaceOf.get(record.header.id) === undefined ? {} : { workspaceId: workspaceOf.get(record.header.id) as string }),
          ...(record.header.cwd === undefined ? {} : { cwd: record.header.cwd }),
          createdAt: new Date(record.header.createdAt).toISOString(),
          live: record.live,
          subagent: record.header.origin === 'subagent',
        })),
      }
    },
  }))

  tools.register(defineTool({
    name: 'assistant_session_read',
    description: 'Read one session\'s conversation as a transcript (user and assistant messages). '
      + 'Long sessions are paged: pass offset to continue where the previous page ended.',
    parameters: {
      sessionId: { type: 'string', description: 'Session id from assistant_sessions.' },
      limit: { type: 'number', description: 'Messages per page, 1-200. Defaults to 60.' },
      offset: { type: 'number', description: 'Messages to skip. Defaults to 0.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sessionId: { type: 'string', required: true },
          title: { type: 'string', required: true },
          cwd: { type: 'string' },
          total: { type: 'number', required: true, description: 'Messages in the session before pagination.' },
          offset: { type: 'number', required: true },
          hasMore: { type: 'boolean', required: true },
          messages: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                role: { type: 'string', required: true },
                text: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.messages.map(line => `${line.role}: ${line.text}`).join('\n\n') || '这个会话还没有对话内容。',
      }],
    },
    execute: async (args, exec) => {
      const query = agentCtx.get('sessionQuery') as Partial<SessionQueryLike> | undefined
      if (query === undefined || typeof query.readSession !== 'function') {
        throw new Error('assistant: the session query service is unavailable')
      }
      const id = (args.sessionId ?? '').trim()
      if (id === '') throw new ToolArgsError(['sessionId must not be empty'])
      const limit = Math.min(Math.max(Math.trunc(args.limit ?? 60), 1), MESSAGE_PAGE_MAX)
      const offset = Math.max(Math.trunc(args.offset ?? 0), 0)
      const snapshot = await query.readSession(id)
      const lines: TranscriptLine[] = []
      for (const event of snapshot.events) {
        const line = transcriptOf(event)
        if (line !== undefined) lines.push(line)
      }
      const page = lines.slice(offset, offset + limit)
      const capped: TranscriptLine[] = []
      let used = 0
      for (const line of page) {
        if (used + line.text.length > READ_MAX) {
          capped.push({ role: line.role, text: clamp(line.text, Math.max(READ_MAX - used, 0)) })
          break
        }
        capped.push(line)
        used += line.text.length
      }
      const title = typeof query.readTitleSnapshots === 'function'
        ? await query.readTitleSnapshots([id], exec.signal)
          .then(results => results[0]?.status === 'fulfilled' ? results[0].value?.title?.title : undefined)
          .catch(() => undefined)
        : undefined
      return {
        sessionId: id,
        title: title ?? fallbackTitle(snapshot.session),
        ...(snapshot.session.cwd === undefined ? {} : { cwd: snapshot.session.cwd }),
        total: lines.length,
        offset,
        hasMore: offset + page.length < lines.length,
        messages: capped,
      }
    },
  }))
}
