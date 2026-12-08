/**
 * 拦截记录：助手被权限档位挡下的工具调用。
 *
 * 只回答「刚才谁被挡了、挡的是什么」，不是合规审计流水——写入时顺手裁掉旧记录，
 * 让这张表始终只有最近 {@link DENIAL_RETENTION} 条。
 *
 * @module
 */
import type { AssistantDatabase } from '../store/db.ts'
import { DENIAL_RETENTION, PERMISSION_DENIALS_TABLE } from '../store/schema.ts'
import type { PermissionDenial } from './types.ts'

/** 一条刚写入的记录在库里的样子。 */
interface DenialRow extends Record<string, unknown> {
  readonly tool: string
  readonly session_id: string
  readonly created_at: string
}

/**
 * 记录的读写都在这里；调用方只给工具名与会话 id。
 *
 * 裁剪放在写入之后、同一个事务里：记录写入与裁剪要么都成功，要么都不发生。
 */
export class DenialStore {
  private readonly database: AssistantDatabase

  constructor(database: AssistantDatabase) {
    this.database = database
  }

  /** 记一条拒绝；超过保留条数时一起裁掉最老的。 */
  record(tool: string, sessionId: string): void {
    const now = new Date().toISOString()
    const db = this.database.db
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(
        `INSERT INTO ${PERMISSION_DENIALS_TABLE} (tool, session_id, created_at) VALUES (?, ?, ?)`,
      ).run(tool, sessionId, now)
      db.prepare(
        `DELETE FROM ${PERMISSION_DENIALS_TABLE}
          WHERE id NOT IN (
            SELECT id FROM ${PERMISSION_DENIALS_TABLE} ORDER BY id DESC LIMIT ?
          )`,
      ).run(DENIAL_RETENTION)
      db.exec('COMMIT')
    } catch (error: unknown) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  /** 最近的记录，新的在前。 */
  recent(limit = 20): readonly PermissionDenial[] {
    const rows = this.database.db
      .prepare(
        `SELECT tool, session_id, created_at FROM ${PERMISSION_DENIALS_TABLE}
          ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as DenialRow[]
    return rows.map((row) => ({ tool: row.tool, sessionId: row.session_id, at: row.created_at }))
  }

  /** 清空记录；返回被删掉的行数。 */
  clear(): number {
    const result = this.database.db.prepare(`DELETE FROM ${PERMISSION_DENIALS_TABLE}`).run()
    return Number(result.changes)
  }
}
