/**
 * 打开（必要时创建、必要时升级）插件元数据库，并在启动时完成两件对账：
 * 结构版本（`PRAGMA user_version`）与插件版本（`assistant_meta`）。
 *
 * 两条对账都只「向前」：库结构或插件版本比本构建更高时只告警、禁写，绝不
 * 降级——降级会静默丢数据（AGENTS.md R12/R13）。
 *
 * @module
 */
import { existsSync, renameSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

import { contextualError, toDisplayPath } from '../errors.ts'
import { databaseFile, ensureDataDir, resolveDataDir } from './paths.ts'
import {
  META_KEYS,
  META_TABLE,
  MIGRATIONS,
  SCHEMA_COMMENTS,
  TARGET_SCHEMA_VERSION,
  type Migration,
  type SchemaComment,
} from './schema.ts'
import { withTransaction } from './transaction.ts'
import { runUpgrades, type AppliedUpgrade } from './upgrades.ts'
import { compareVersionStrings } from './versions.ts'

/** 启动日志接口；`SILENT_LOGGER` 供测试与 headless 场景使用。 */
export interface FlowLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

/** 不输出任何内容的日志。 */
export const SILENT_LOGGER: FlowLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

/** 结构对账结果。 */
export type SchemaOutcome = 'initialized' | 'unchanged' | 'upgraded' | 'rebuilt' | 'ahead'

/** 插件版本对账结果。 */
export type PluginVersionOutcome = 'recorded' | 'unchanged' | 'upgraded' | 'downgraded'

/** 启动报告：日志、面板与测试都读它。 */
export interface StartupReport {
  /** 元数据库绝对路径。 */
  readonly file: string
  /** 脱敏后的路径，可直接写日志。 */
  readonly displayFile: string
  readonly outcome: SchemaOutcome
  /** 本次启动前的结构版本。 */
  readonly fromSchemaVersion: number
  /** 本次启动后的结构版本。 */
  readonly schemaVersion: number
  /** 当前构建的插件版本。 */
  readonly pluginVersion: string
  /** 启动结束后库里记着的插件版本；库里一条记录都没有时为 null。 */
  readonly storedPluginVersion: string | null
  readonly pluginVersionOutcome: PluginVersionOutcome
  /** 本次启动跑过的插件升级步骤。 */
  readonly appliedUpgrades: readonly AppliedUpgrade[]
  /** 结构版本高于本构建时为 false：读仍可用，写入被拒绝。 */
  readonly writable: boolean
}

/** 打开选项。 */
export interface OpenDatabaseOptions {
  /** 当前构建的插件版本，通常来自 `readPluginVersion()`。 */
  readonly version: string
  /** 覆盖 `$DSH_HOME/xirang-ai/dsh-assistant`。 */
  readonly dataDir?: string
  readonly log?: FlowLogger
}

/** 打开后的元数据库。 */
export interface AssistantDatabase {
  readonly dataDir: string
  readonly file: string
  readonly displayFile: string
  readonly db: DatabaseSync
  readonly report: StartupReport
  readonly log: FlowLogger
  /** 读一条元数据；不存在时返回 null。 */
  readMeta(key: string): string | null
  /** 写一条元数据（存在即覆盖）。 */
  writeMeta(key: string, value: string): void
  listSchemaComments(): readonly SchemaComment[]
  close(): void
}

/** 连接级 PRAGMA：每个连接固定这一组（AGENTS.md R5）。 */
function configure(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 5000')
}

/** 读取 `PRAGMA user_version`。 */
function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as Record<string, unknown> | undefined
  const value = row?.['user_version']
  return typeof value === 'number' ? value : 0
}

/** 库里现有的用户表。 */
function userTables(db: DatabaseSync): readonly string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as readonly Record<string, unknown>[]
  return rows.map((row) => String(row['name']))
}

/** 迁移后确认没有留下外键违例；有违例说明这次迁移是错的，必须回滚。 */
function assertForeignKeys(db: DatabaseSync, version: number): void {
  const rows = db.prepare('PRAGMA foreign_key_check').all() as readonly Record<string, unknown>[]
  const first = rows[0]
  if (first !== undefined) {
    throw new Error(
      `assistant: schema migration ${version} left ${rows.length} foreign-key violation(s) ` +
        `(table ${String(first['table'])})`,
    )
  }
}

/**
 * 逐条执行待应用迁移，每条一个事务。
 * @returns 本次实际应用的迁移版本号。
 */
function migrate(db: DatabaseSync, current: number, log: FlowLogger): readonly number[] {
  const pending = MIGRATIONS.filter((migration) => migration.version > current).sort(
    (left, right) => left.version - right.version,
  )
  const applied: number[] = []
  for (const migration of pending) {
    log.info(`migrating metadata schema to v${migration.version}: ${migration.description}`)
    withTransaction(db, () => {
      migration.up(db)
      assertForeignKeys(db, migration.version)
      db.exec(`PRAGMA user_version = ${Math.trunc(migration.version)}`)
    })
    applied.push(migration.version)
  }
  return applied
}

/** 把外来结构的库挪到旁边保留数据，再在原路径重建。 */
function quarantine(file: string, log: FlowLogger): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const target = `${file}.bak-${stamp}`
  renameSync(file, target)
  for (const suffix of ['-wal', '-shm']) {
    if (existsSync(`${file}${suffix}`)) renameSync(`${file}${suffix}`, `${target}${suffix}`)
  }
  log.warn(
    `metadata file ${toDisplayPath(file)} has a foreign schema; moved it to ${toDisplayPath(target)}`,
  )
}

/** 读一条元数据。 */
function readMetaRow(db: DatabaseSync, key: string): string | null {
  const row = db.prepare(`SELECT value FROM ${META_TABLE} WHERE key = ?`).get(key) as
    | Record<string, unknown>
    | undefined
  const value = row?.['value']
  return typeof value === 'string' ? value : null
}

/** 写一条元数据。 */
function writeMetaRow(db: DatabaseSync, key: string, value: string, now: string): void {
  db.prepare(
    `INSERT INTO ${META_TABLE} (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now)
}

/**
 * 插件版本对账的结果。
 *
 * `stored` 是**启动结束后**库里记着的版本——首次启动与刚升级完都等于当前版本，
 * 面板上「记录的版本」与「插件版本」在那两种情况下相同是正常的。
 */
interface VersionReconciliation {
  readonly outcome: PluginVersionOutcome
  readonly stored: string | null
  readonly applied: readonly AppliedUpgrade[]
}

/**
 * 把记录的插件版本与当前构建对齐。
 *
 * 存储版本更低时，`(from, to]` 的升级步骤与版本号写入放在同一个事务里：
 * 任一步骤抛错就整体回滚，下次启动会重跑。
 */
function reconcilePluginVersion(
  db: DatabaseSync,
  version: string,
  log: FlowLogger,
): VersionReconciliation {
  const stored = readMetaRow(db, META_KEYS.pluginVersion)
  const now = new Date().toISOString()

  if (stored === null) {
    withTransaction(db, () => {
      writeMetaRow(db, META_KEYS.pluginVersion, version, now)
      writeMetaRow(db, META_KEYS.pluginVersionUpdatedAt, now, now)
    })
    return { outcome: 'recorded', stored: version, applied: [] }
  }

  const order = compareVersionStrings(stored, version)
  if (order === 0) return { outcome: 'unchanged', stored, applied: [] }
  if (order > 0) {
    log.warn(
      `metadata records plugin version ${stored}, which is newer than this build (${version}); ` +
        'plugin upgrades are skipped until the plugin is upgraded',
    )
    return { outcome: 'downgraded', stored, applied: [] }
  }

  const applied = withTransaction(db, () => {
    const steps = runUpgrades({ db, from: stored, to: version, log: (message) => log.info(message) })
    writeMetaRow(db, META_KEYS.lastUpgradeFrom, stored, now)
    writeMetaRow(db, META_KEYS.lastUpgradeAt, now, now)
    writeMetaRow(db, META_KEYS.pluginVersion, version, now)
    writeMetaRow(db, META_KEYS.pluginVersionUpdatedAt, now, now)
    return steps
  })
  return { outcome: 'upgraded', stored: version, applied }
}

/**
 * 打开（必要时创建）元数据库。
 * @param options - 当前版本、目录与日志。
 * @returns 数据库句柄、启动报告与元数据访问。
 */
export function openAssistantDatabase(options: OpenDatabaseOptions): AssistantDatabase {
  const log = options.log ?? SILENT_LOGGER
  const dataDir = resolveDataDir(options.dataDir)
  ensureDataDir(dataDir)
  const file = databaseFile(dataDir)
  const displayFile = toDisplayPath(file)
  const existed = existsSync(file)

  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(file)
    configure(db)

    let fromSchemaVersion = readUserVersion(db)
    let rebuilt = false
    const tables = userTables(db)
    if (tables.length > 0 && !tables.includes(META_TABLE)) {
      // 同名的旧结构或别的插件的库：不解读、不迁移，挪到旁边后重建。
      db.close()
      db = undefined
      quarantine(file, log)
      db = new DatabaseSync(file)
      configure(db)
      fromSchemaVersion = 0
      rebuilt = true
    }

    let outcome: SchemaOutcome
    let writable = true
    if (fromSchemaVersion > TARGET_SCHEMA_VERSION) {
      writable = false
      outcome = 'ahead'
      log.warn(
        `metadata schema v${fromSchemaVersion} is newer than this build supports ` +
          `(v${TARGET_SCHEMA_VERSION}); writes are disabled until the plugin is upgraded`,
      )
    } else {
      const applied = migrate(db, fromSchemaVersion, log)
      if (rebuilt) outcome = 'rebuilt'
      else if (applied.length > 0) outcome = existed ? 'upgraded' : 'initialized'
      else if (!existed) outcome = 'initialized'
      else outcome = 'unchanged'
      fromSchemaVersion = readUserVersion(db)
    }

    const reconciled = writable
      ? reconcilePluginVersion(db, options.version, log)
      : {
          // 只读启动：不写任何东西，但照样如实报出库里记着的版本。
          outcome: 'unchanged' as const,
          stored: readMetaRow(db, META_KEYS.pluginVersion),
          applied: [],
        }

    const report: StartupReport = {
      file,
      displayFile,
      outcome,
      fromSchemaVersion,
      schemaVersion: TARGET_SCHEMA_VERSION,
      pluginVersion: options.version,
      storedPluginVersion: reconciled.stored,
      pluginVersionOutcome: reconciled.outcome,
      appliedUpgrades: reconciled.applied,
      writable,
    }

    if (outcome === 'initialized') {
      log.info(`created metadata database ${displayFile} (schema v${TARGET_SCHEMA_VERSION})`)
    }
    if (outcome === 'rebuilt') log.warn(`metadata database ${displayFile}: old schema was reset`)
    if (outcome === 'upgraded') {
      log.info(`metadata database ${displayFile}: schema upgraded to v${TARGET_SCHEMA_VERSION}`)
    }
    if (reconciled.outcome === 'recorded') {
      log.info(`metadata database ${displayFile}: recorded plugin version ${options.version}`)
    }

    const handle = db
    return {
      dataDir,
      file,
      displayFile,
      db: handle,
      report,
      log,
      readMeta: (key: string) => readMetaRow(handle, key),
      writeMeta: (key: string, value: string) =>
        writeMetaRow(handle, key, value, new Date().toISOString()),
      listSchemaComments: () => SCHEMA_COMMENTS,
      close: () => handle.close(),
    }
  } catch (error) {
    try {
      db?.close()
    } catch {
      // 关闭失败不能盖住原始错误。
    }
    throw contextualError(`startup failed for ${displayFile}`, error)
  }
}

export { TARGET_SCHEMA_VERSION, SCHEMA_COMMENTS, MIGRATIONS }
export type { SchemaComment, Migration }
