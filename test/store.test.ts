/**
 * 元数据库启动路径的集成测试（AGENTS.md R16/R17）。
 *
 * 每个用例自己建临时目录：默认目录指向真实 `$DSH_HOME`，测试绝不能碰它。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { DATABASE_FILENAME } from '../src/store/paths.ts'
import {
  COSYVOICE_STATUS_TABLE,
  META_TABLE,
  MIGRATIONS,
  SCHEMA_COMMENTS,
  TARGET_SCHEMA_VERSION,
} from '../src/store/schema.ts'
import { openAssistantDatabase } from '../src/store/db.ts'

/** 一次性的空目录。 */
function newDir(): string {
  return mkdtempSync(join(tmpdir(), 'assistant-store-'))
}

/** 读一条 PRAGMA 的单个值；列名随 PRAGMA 变化（例如 busy_timeout 回的是 timeout）。 */
function pragma(db: DatabaseSync, name: string): unknown {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined
  return row === undefined ? undefined : Object.values(row)[0]
}

test('first start creates the database and records the plugin version', () => {
  const dir = newDir()
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: dir })
  try {
    assert.equal(handle.report.outcome, 'initialized')
    assert.equal(handle.report.writable, true)
    assert.equal(handle.report.pluginVersionOutcome, 'recorded')
    assert.equal(handle.report.storedPluginVersion, '0.1.0')
    assert.equal(handle.report.schemaVersion, TARGET_SCHEMA_VERSION)
    assert.equal(handle.report.fromSchemaVersion, TARGET_SCHEMA_VERSION)
    assert.equal(handle.file, join(dir, DATABASE_FILENAME))
    assert.equal(handle.readMeta('plugin_version'), '0.1.0')
    assert.equal(pragma(handle.db, 'journal_mode'), 'wal')
    assert.equal(pragma(handle.db, 'synchronous'), 1)
    assert.equal(pragma(handle.db, 'foreign_keys'), 1)
    assert.equal(pragma(handle.db, 'busy_timeout'), 5000)
  } finally {
    handle.close()
  }
})

test('a second start with the same version changes nothing', () => {
  const dir = newDir()
  openAssistantDatabase({ version: '0.1.0', dataDir: dir }).close()
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: dir })
  try {
    assert.equal(handle.report.outcome, 'unchanged')
    assert.equal(handle.report.pluginVersionOutcome, 'unchanged')
    assert.equal(handle.report.storedPluginVersion, '0.1.0')
    assert.deepEqual(handle.report.appliedUpgrades, [])
  } finally {
    handle.close()
  }
})

test('a newer schema version disables writes instead of downgrading', () => {
  const dir = newDir()
  openAssistantDatabase({ version: '0.1.0', dataDir: dir }).close()

  const raw = new DatabaseSync(join(dir, DATABASE_FILENAME))
  raw.exec('PRAGMA user_version = 99')
  raw.close()

  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: dir })
  try {
    assert.equal(handle.report.outcome, 'ahead')
    assert.equal(handle.report.writable, false)
    assert.equal(handle.report.fromSchemaVersion, 99)
  } finally {
    handle.close()
  }
})

test('a foreign schema is moved aside and rebuilt', () => {
  const dir = newDir()
  const raw = new DatabaseSync(join(dir, DATABASE_FILENAME))
  raw.exec('CREATE TABLE something_else (id TEXT PRIMARY KEY)')
  raw.close()

  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: dir })
  try {
    assert.equal(handle.report.outcome, 'rebuilt')
    const kept = readdirSync(dir).filter((name) => name.includes('.bak-'))
    assert.equal(kept.length, 1)
    assert.ok(kept[0]?.startsWith(DATABASE_FILENAME))
  } finally {
    handle.close()
  }
})

test('a newer recorded plugin version skips upgrades', () => {
  const dir = newDir()
  openAssistantDatabase({ version: '9.9.9', dataDir: dir }).close()

  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: dir })
  try {
    assert.equal(handle.report.pluginVersionOutcome, 'downgraded')
    assert.equal(handle.report.storedPluginVersion, '9.9.9')
    assert.equal(handle.readMeta('plugin_version'), '9.9.9')
  } finally {
    handle.close()
  }
})

test('schema comments cover exactly the live tables and columns', () => {
  const dir = newDir()
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: dir })
  try {
    const tables = handle.db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as readonly Record<string, unknown>[]

    const actual = new Set<string>()
    for (const row of tables) {
      const table = String(row['name'])
      const sql = String(row['sql'])
      actual.add(`${table}:`)
      // 列注释必须写在 CREATE TABLE 内部才会被 sqlite_master 保留。
      assert.ok(sql.includes('--'), `${table}: DDL lost its inline comments`)
      const columns = handle.db.prepare(`PRAGMA table_info(${table})`).all() as readonly Record<
        string,
        unknown
      >[]
      for (const column of columns) actual.add(`${table}:${String(column['name'])}`)
    }

    const declared = new Set<string>()
    for (const comment of SCHEMA_COMMENTS) {
      declared.add(comment.column === '' ? `${comment.table}:` : `${comment.table}:${comment.column}`)
    }

    assert.deepEqual([...actual].sort(), [...declared].sort())
    assert.ok(actual.has(`${META_TABLE}:`), 'expected a table-level comment for the meta table')
  } finally {
    handle.close()
  }
})

test('a version 1 database gains the Cosy Voice status table on start', () => {
  const dir = newDir()
  const file = join(dir, DATABASE_FILENAME)

  // 手工造一个 v1 库：只有 assistant_meta，user_version = 1。
  const raw = new DatabaseSync(file)
  const first = MIGRATIONS[0]
  assert.ok(first !== undefined, 'expected the initial migration to exist')
  first.up(raw)
  raw.exec('PRAGMA user_version = 1')
  raw.close()

  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: dir })
  try {
    assert.equal(handle.report.outcome, 'upgraded')
    assert.equal(handle.report.schemaVersion, TARGET_SCHEMA_VERSION)
    const tables = handle.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as readonly Record<string, unknown>[]
    assert.ok(
      tables.some((row) => row['name'] === COSYVOICE_STATUS_TABLE),
      'expected the status table after the v1 → v2 migration',
    )
    assert.equal(handle.readMeta('plugin_version'), '0.1.0')
  } finally {
    handle.close()
  }
})

test('a dataDir that points at a file fails loudly', () => {
  const dir = newDir()
  const file = join(dir, 'not-a-directory')
  writeFileSync(file, '')
  assert.throws(
    () => openAssistantDatabase({ version: '0.1.0', dataDir: file }),
    /points at a file, not a directory/u,
  )
})
