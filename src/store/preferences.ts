/**
 * 面板级界面偏好：只存用户关掉面板后仍希望保留的开关。
 *
 * 目前存「音色管理里是否显示内置音色」和「首页选中的角色」。存进
 * `assistant_meta`，与业务数据分开：这份偏好不影响业务，读坏了就回默认值，
 * 不阻塞面板启动。
 *
 * @module
 */
import { AssistantError, describeError } from '../errors.ts'
import type { AssistantDatabase } from '../store/db.ts'
import { META_KEYS } from '../store/schema.ts'

/** 面板偏好。 */
export interface UiPreferences {
  /** 音色管理里是否显示平台内置音色。 */
  readonly showBuiltin: boolean
  /** 首页上次选中的角色；角色被删掉时回落到列表第一个。 */
  readonly personaId: string | null
}

/** 默认值：内置音色默认展示。 */
export const DEFAULT_PREFERENCES: UiPreferences = Object.freeze({ showBuiltin: true, personaId: null })

/** 偏好读写。 */
export class PreferenceStore {
  private readonly database: AssistantDatabase

  constructor(database: AssistantDatabase) {
    this.database = database
  }

  /** 读一次；缺省或损坏都回落默认值。 */
  read(): UiPreferences {
    const raw = this.database.readMeta(META_KEYS.uiPreferences)
    if (raw === null || raw === '') return DEFAULT_PREFERENCES
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== 'object' || parsed === null) return DEFAULT_PREFERENCES
      const showBuiltin = (parsed as { showBuiltin?: unknown }).showBuiltin
      const personaId = (parsed as { personaId?: unknown }).personaId
      return {
        showBuiltin: typeof showBuiltin === 'boolean' ? showBuiltin : true,
        personaId: typeof personaId === 'string' && personaId !== '' ? personaId : null,
      }
    } catch (error: unknown) {
      this.database.log.warn(
        `assistant: ignoring unreadable ui preferences: ${describeError(error)}`,
      )
      return DEFAULT_PREFERENCES
    }
  }

  /** 合并写入；只接受已知字段。 */
  save(patch: { readonly showBuiltin?: unknown; readonly personaId?: unknown }): UiPreferences {
    if (patch.showBuiltin !== undefined && typeof patch.showBuiltin !== 'boolean') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: showBuiltin must be a boolean')
    }
    if (
      patch.personaId !== undefined &&
      patch.personaId !== null &&
      typeof patch.personaId !== 'string'
    ) {
      throw new AssistantError(
        'ASSISTANT_INVALID_INPUT',
        'assistant: personaId must be a string or null',
      )
    }
    const current = this.read()
    const next: UiPreferences = {
      showBuiltin: typeof patch.showBuiltin === 'boolean' ? patch.showBuiltin : current.showBuiltin,
      personaId:
        patch.personaId === undefined
          ? current.personaId
          : typeof patch.personaId === 'string' && patch.personaId !== ''
            ? patch.personaId
            : null,
    }
    this.database.writeMeta(META_KEYS.uiPreferences, JSON.stringify(next))
    return next
  }
}
