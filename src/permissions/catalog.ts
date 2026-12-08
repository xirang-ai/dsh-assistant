/**
 * 能力分组目录：分组 → 模型可见工具，以及档位 → 生效工具的换算。
 *
 * 工具名取宿主 `docs/tool-catalog.zh.md` 里的模型可见名；名字对不上时结果
 * 是「多拒一个」，不是「多放一个」——守卫只做减法，漏配只会更保守。
 *
 * @module
 */
import type {
  PermissionGroupId,
  PermissionGroups,
  PermissionProfile,
  PermissionResolution,
  PermissionSandbox,
  PermissionTier,
} from './types.ts'

/** 一个能力分组。 */
export interface PermissionGroup {
  readonly id: PermissionGroupId
  /** 精确工具名，或以 `*` 结尾的前缀匹配。 */
  readonly tools: readonly string[]
}

/** 分组目录；顺序即面板里的展示顺序。 */
export const PERMISSION_GROUPS: readonly PermissionGroup[] = Object.freeze([
  { id: 'filesRead', tools: ['read', 'glob', 'grep', 'read_image'] },
  { id: 'filesWrite', tools: ['write', 'edit', 'apply_patch'] },
  {
    id: 'shell',
    tools: ['bash', 'pwsh', 'terminal_open', 'terminal_read', 'terminal_send', 'terminal_signal', 'terminal_close', 'terminal_list'],
  },
  {
    id: 'sessions',
    // 后三个是插件自带的跨工作区只读工具：它们比宿主的 session_* 更宽，归在同一组。
    tools: [
      'session_search',
      'session_trace',
      'session_event_read',
      'session_event_search',
      'session_event_trace',
      'assistant_workspaces',
      'assistant_sessions',
      'assistant_session_read',
    ],
  },
  { id: 'skills', tools: ['skill'] },
  { id: 'mcp', tools: ['mcp__*', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'] },
  { id: 'network', tools: ['web_search', 'web_fetch'] },
  {
    id: 'orchestration',
    tools: [
      'todo_write',
      'present',
      'working_directory',
      'create_goal',
      'get_goal',
      'update_goal',
      'schedule_create',
      'schedule_edit',
      'schedule_list',
      'schedule_view',
      'subagent',
      'subagent_fork',
      'list_subagent_models',
      'list_agents',
      'send_message',
      'wait_agent',
      'workflow',
    ],
  },
  { id: 'system', tools: ['plugin_manager', 'lsp', 'ask_user_question'] },
])

/** 全部合法分组 id。 */
export const PERMISSION_GROUP_IDS: readonly PermissionGroupId[] = Object.freeze(
  PERMISSION_GROUPS.map((group) => group.id),
)

/** 「助手」档默认打开的分组：只读文件、会话与技能。 */
export const ASSISTANT_TIER_GROUPS: readonly PermissionGroupId[] = Object.freeze([
  'filesRead',
  'sessions',
  'skills',
])

/** 自定义档的出厂值：从「助手」档起手，用户再往外开。 */
export const DEFAULT_GROUPS: PermissionGroups = Object.freeze({
  filesRead: true,
  filesWrite: false,
  shell: false,
  sessions: true,
  skills: true,
  mcp: false,
  network: false,
  orchestration: false,
  system: false,
})

/** 出厂档案：只读档，沙箱留在工作区。 */
export const DEFAULT_PROFILE: PermissionProfile = Object.freeze({
  tier: 'assistant',
  groups: DEFAULT_GROUPS,
  sandbox: 'workspace-write',
})

/** 判断一个工具名是否落在白名单里。 */
export function toolAllowed(tools: readonly string[], toolName: string): boolean {
  for (const matcher of tools) {
    if (matcher === '*') return true
    if (matcher.endsWith('*')) {
      if (toolName.startsWith(matcher.slice(0, -1))) return true
    } else if (matcher === toolName) {
      return true
    }
  }
  return false
}

/** 把分组展开成工具名；`mcp__*` 这类前缀原样保留，由守卫自己匹配。 */
function expandGroups(groups: readonly PermissionGroupId[]): readonly string[] {
  const tools: string[] = []
  for (const group of PERMISSION_GROUPS) {
    if (groups.includes(group.id)) tools.push(...group.tools)
  }
  return tools
}

/** 校验未知字符串；只认三个档位。 */
export function isPermissionTier(value: unknown): value is PermissionTier {
  return value === 'assistant' || value === 'butler' || value === 'custom'
}

/** 校验沙箱取值。 */
export function isPermissionSandbox(value: unknown): value is PermissionSandbox {
  return value === 'workspace-write' || value === 'danger-full-access'
}

/** 校验分组 id。 */
export function isPermissionGroupId(value: unknown): value is PermissionGroupId {
  return typeof value === 'string' && (PERMISSION_GROUP_IDS as readonly string[]).includes(value)
}

/**
 * 档位 → 生效结果。
 *
 * 「助手」档的沙箱仍是 workspace-write：实例预设表里没有 read-only，而
 * 白名单已经把写文件与命令工具都摘掉了。不要把它说成「沙箱只读」。
 */
export function resolvePermission(profile: PermissionProfile): PermissionResolution {
  if (profile.tier === 'butler') {
    return { tier: 'butler', sandbox: 'danger-full-access', tools: ['*'] }
  }
  if (profile.tier === 'assistant') {
    return {
      tier: 'assistant',
      sandbox: 'workspace-write',
      tools: expandGroups(ASSISTANT_TIER_GROUPS),
    }
  }
  const enabled = PERMISSION_GROUP_IDS.filter((id) => profile.groups[id])
  return { tier: 'custom', sandbox: profile.sandbox, tools: expandGroups(enabled) }
}
