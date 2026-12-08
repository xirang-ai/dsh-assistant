/**
 * 权限档案的读写。
 *
 * 固定一行（`PERMISSION_ROW_ID`），只存助手自己的档位、自定义分组与沙箱。
 * 分组整份存成 JSON：分组集合由代码定义，新增分组时读方按默认值补齐，
 * 不需要再来一次结构迁移。
 *
 * @module
 */
import { AssistantError, describeError } from '../errors.ts'
import type { AssistantDatabase } from '../store/db.ts'
import { PERMISSION_ROW_ID, PERMISSIONS_TABLE } from '../store/schema.ts'
import {
  DEFAULT_GROUPS,
  DEFAULT_PROFILE,
  isPermissionGroupId,
  isPermissionSandbox,
  isPermissionTier,
} from './catalog.ts'
import type {
  PermissionGroups,
  PermissionPatch,
  PermissionProfile,
  PermissionSandbox,
  PermissionTier,
} from './types.ts'

/** 一次读取的结果：档案本体 + 最近修改时间。 */
export interface PermissionRecord {
  readonly profile: PermissionProfile
  /** 从未写过为空串。 */
  readonly updatedAt: string
}

type Row = Record<string, unknown>

/** 从库里读出的分组覆盖默认值；坏值逐项回落，不让一行脏 JSON 卡住面板。 */
function parseGroups(raw: unknown): PermissionGroups {
  const groups: Record<string, boolean> = { ...DEFAULT_GROUPS }
  if (typeof raw !== 'string' || raw === '') return Object.freeze(groups)
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return Object.freeze(groups)
    }
    for (const [key, value] of Object.entries(parsed)) {
      if (isPermissionGroupId(key) && typeof value === 'boolean') groups[key] = value
    }
  } catch {
    return Object.freeze(groups)
  }
  return Object.freeze(groups)
}

/** 校验补丁里的档位。 */
function requireTier(value: unknown): PermissionTier {
  if (!isPermissionTier(value)) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: unknown permission tier')
  }
  return value
}

/** 校验补丁里的沙箱。 */
function requireSandbox(value: unknown): PermissionSandbox {
  if (!isPermissionSandbox(value)) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: unknown permission sandbox')
  }
  return value
}

/** 权限档案读写。 */
export class PermissionStore {
  private readonly database: AssistantDatabase

  constructor(database: AssistantDatabase) {
    this.database = database
  }

  /** 读一次；没有写过就是出厂档案。 */
  read(): PermissionRecord {
    let row: Row | undefined
    try {
      row = this.database.db
        .prepare(`SELECT tier, groups, sandbox, updated_at FROM ${PERMISSIONS_TABLE} WHERE id = ?`)
        .get(PERMISSION_ROW_ID) as Row | undefined
    } catch (error: unknown) {
      this.database.log.warn(`assistant: reading permissions failed: ${describeError(error)}`)
      return { profile: DEFAULT_PROFILE, updatedAt: '' }
    }
    if (row === undefined) return { profile: DEFAULT_PROFILE, updatedAt: '' }
    const tier = isPermissionTier(row['tier']) ? row['tier'] : DEFAULT_PROFILE.tier
    const sandbox = isPermissionSandbox(row['sandbox']) ? row['sandbox'] : DEFAULT_PROFILE.sandbox
    return {
      profile: { tier, groups: parseGroups(row['groups']), sandbox },
      updatedAt: typeof row['updated_at'] === 'string' ? row['updated_at'] : '',
    }
  }

  /** 只取档案本体；执行链用它取快照。 */
  profile(): PermissionProfile {
    return this.read().profile
  }

  /** 局部更新；只接受已知字段，未提交的保持原值。 */
  save(patch: PermissionPatch): PermissionRecord {
    const current = this.read()
    const tier = patch.tier === undefined ? current.profile.tier : requireTier(patch.tier)
    const sandbox =
      patch.sandbox === undefined ? current.profile.sandbox : requireSandbox(patch.sandbox)
    const groups: Record<string, boolean> = { ...current.profile.groups }
    if (patch.groups !== undefined) {
      if (patch.groups === null || typeof patch.groups !== 'object' || Array.isArray(patch.groups)) {
        throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: permission groups must be an object')
      }
      for (const [key, value] of Object.entries(patch.groups)) {
        if (!isPermissionGroupId(key)) continue
        if (typeof value !== 'boolean') {
          throw new AssistantError(
            'ASSISTANT_INVALID_INPUT',
            `assistant: permission group "${key}" must be a boolean`,
          )
        }
        groups[key] = value
      }
    }
    const updatedAt = new Date().toISOString()
    this.database.db
      .prepare(
        `INSERT INTO ${PERMISSIONS_TABLE} (id, tier, groups, sandbox, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           tier = excluded.tier,
           groups = excluded.groups,
           sandbox = excluded.sandbox,
           updated_at = excluded.updated_at`,
      )
      .run(PERMISSION_ROW_ID, tier, JSON.stringify(groups), sandbox, updatedAt)
    return {
      profile: { tier, groups: Object.freeze(groups) as PermissionGroups, sandbox },
      updatedAt,
    }
  }
}
