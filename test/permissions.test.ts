/**
 * 权限档案（`assistant_permissions`）与档位换算的测试。
 *
 * 重点在三件事：出厂只读、局部更新不丢其它分组、坏值不把面板拖垮。
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  DEFAULT_GROUPS,
  DEFAULT_PROFILE,
  resolvePermission,
  toolAllowed,
} from '../src/permissions/catalog.ts'
import { DenialStore } from '../src/permissions/audit.ts'
import { PermissionStore } from '../src/permissions/store.ts'
import type { PermissionGroupId } from '../src/permissions/types.ts'
import { openAssistantDatabase } from '../src/store/db.ts'
import { DENIAL_RETENTION, PERMISSIONS_TABLE } from '../src/store/schema.ts'

/** 一次性的空目录。 */
function newDir(): string {
  return mkdtempSync(join(tmpdir(), 'assistant-perms-'))
}

test('an empty table reads as the factory assistant profile', () => {
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: newDir() })
  try {
    const store = new PermissionStore(handle)
    const record = store.read()
    assert.deepEqual(record.profile, DEFAULT_PROFILE)
    assert.equal(record.updatedAt, '')
  } finally {
    handle.close()
  }
})

test('saving a tier keeps the groups and the sandbox', () => {
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: newDir() })
  try {
    const store = new PermissionStore(handle)
    store.save({ groups: { shell: true }, sandbox: 'danger-full-access' })
    const saved = store.save({ tier: 'custom' })
    assert.equal(saved.profile.tier, 'custom')
    assert.equal(saved.profile.sandbox, 'danger-full-access')
    assert.equal(saved.profile.groups.shell, true)
    assert.equal(saved.profile.groups.filesRead, true)
    assert.notEqual(saved.updatedAt, '')
    // 再读一次仍然是同一份，说明真的落盘了。
    assert.deepEqual(store.read().profile, saved.profile)
  } finally {
    handle.close()
  }
})

test('unknown groups are ignored and wrong types are rejected', () => {
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: newDir() })
  try {
    const store = new PermissionStore(handle)
    const saved = store.save({
      groups: { notAGroup: true } as unknown as Partial<Record<PermissionGroupId, boolean>>,
    })
    assert.deepEqual(saved.profile.groups, DEFAULT_GROUPS)

    assert.throws(() => store.save({ tier: 'root' as never }), /unknown permission tier/)
    assert.throws(
      () => store.save({ sandbox: 'read-only' as never }),
      /unknown permission sandbox/,
    )
    assert.throws(
      () => store.save({ groups: { shell: 'yes' as never } }),
      /must be a boolean/,
    )
    // 失败的写入不改动已有档案。
    assert.deepEqual(store.read().profile, DEFAULT_PROFILE)
  } finally {
    handle.close()
  }
})

test('a corrupt row falls back field by field', () => {
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: newDir() })
  try {
    handle.db
      .prepare(`INSERT INTO ${PERMISSIONS_TABLE} (id, tier, groups, sandbox, updated_at) VALUES (?, ?, ?, ?, ?)`)
      .run('assistant', 'root', '{not json', 'read-only', '2026-01-01T00:00:00.000Z')
    const record = new PermissionStore(handle).read()
    assert.equal(record.profile.tier, 'assistant')
    assert.equal(record.profile.sandbox, 'workspace-write')
    assert.deepEqual(record.profile.groups, DEFAULT_GROUPS)
    assert.equal(record.updatedAt, '2026-01-01T00:00:00.000Z')
  } finally {
    handle.close()
  }
})

test('each tier resolves to its own sandbox and tools', () => {
  const assistant = resolvePermission(DEFAULT_PROFILE)
  assert.equal(assistant.sandbox, 'workspace-write')
  assert.ok(assistant.tools.includes('read'))
  assert.ok(assistant.tools.includes('skill'))
  assert.ok(!assistant.tools.includes('bash'))
  assert.ok(!assistant.tools.includes('write'))

  const butler = resolvePermission({ ...DEFAULT_PROFILE, tier: 'butler' })
  assert.equal(butler.sandbox, 'danger-full-access')
  assert.deepEqual(butler.tools, ['*'])

  const custom = resolvePermission({
    tier: 'custom',
    groups: { ...DEFAULT_GROUPS, shell: true, network: true },
    sandbox: 'workspace-write',
  })
  assert.ok(custom.tools.includes('bash'))
  assert.ok(custom.tools.includes('web_search'))
  assert.ok(!custom.tools.includes('write'))
})

test('toolAllowed matches exact names, prefixes and the wildcard', () => {
  assert.equal(toolAllowed(['*'], 'anything'), true)
  assert.equal(toolAllowed(['bash'], 'bash'), true)
  assert.equal(toolAllowed(['bash'], 'bashful'), false)
  assert.equal(toolAllowed(['mcp__*'], 'mcp__api-post__create_project'), true)
  assert.equal(toolAllowed(['mcp__*'], 'inspect'), false)
  assert.equal(toolAllowed([], 'read'), false)
})

test('denials are recorded newest-first and pruned to the retention limit', () => {
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: newDir() })
  try {
    const denials = new DenialStore(handle)
    denials.record('bash', 'session-a')
    denials.record('write', 'session-b')
    const recent = denials.recent()
    assert.deepEqual(
      recent.map((entry) => entry.tool),
      ['write', 'bash'],
    )
    assert.equal(recent[0]?.sessionId, 'session-b')
    assert.notEqual(recent[0]?.at, '')
    for (let index = 0; index < DENIAL_RETENTION + 5; index += 1) {
      denials.record(`tool-${index}`, 'session-c')
    }
    const kept = denials.recent(DENIAL_RETENTION + 50)
    assert.equal(kept.length, DENIAL_RETENTION)
    assert.equal(kept[0]?.tool, `tool-${DENIAL_RETENTION + 4}`)
  } finally {
    handle.close()
  }
})

test('clearing denials empties the record and reports the count', () => {
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: newDir() })
  try {
    const denials = new DenialStore(handle)
    denials.record('bash', 'session-a')
    denials.record('bash', 'session-a')
    assert.equal(denials.clear(), 2)
    assert.deepEqual(denials.recent(), [])
  } finally {
    handle.close()
  }
})
