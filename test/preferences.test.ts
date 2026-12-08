/**
 * 面板偏好（`assistant_meta.ui_preferences`）的读写测试。
 *
 * 偏好读坏时必须回默认值，不能拖垮面板启动；写入只接受已知字段。
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { openAssistantDatabase } from '../src/store/db.ts'
import { DEFAULT_PREFERENCES, PreferenceStore } from '../src/store/preferences.ts'
import { META_KEYS } from '../src/store/schema.ts'

/** 一次性的空目录。 */
function newDir(): string {
  return mkdtempSync(join(tmpdir(), 'assistant-prefs-'))
}

test('preferences merge known fields and keep defaults', () => {
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: newDir() })
  try {
    const store = new PreferenceStore(handle)
    assert.deepEqual(store.read(), DEFAULT_PREFERENCES)

    assert.deepEqual(store.save({ showBuiltin: false, personaId: 'p1' }), {
      showBuiltin: false,
      personaId: 'p1',
    })
    // 只改一个字段时，另一个保持原值。
    assert.deepEqual(store.save({ personaId: 'p2' }), { showBuiltin: false, personaId: 'p2' })
    assert.deepEqual(store.save({ showBuiltin: true }), { showBuiltin: true, personaId: 'p2' })
    assert.deepEqual(store.save({ personaId: null }), { showBuiltin: true, personaId: null })
  } finally {
    handle.close()
  }
})

test('preferences fall back to defaults when unreadable or unknown', () => {
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: newDir() })
  try {
    const store = new PreferenceStore(handle)

    handle.writeMeta(META_KEYS.uiPreferences, '{not json')
    assert.deepEqual(store.read(), DEFAULT_PREFERENCES)

    handle.writeMeta(
      META_KEYS.uiPreferences,
      JSON.stringify({ showBuiltin: 'yes', personaId: 42 }),
    )
    assert.deepEqual(store.read(), DEFAULT_PREFERENCES)

    handle.writeMeta(META_KEYS.uiPreferences, JSON.stringify({ showBuiltin: false, personaId: '' }))
    assert.deepEqual(store.read(), { showBuiltin: false, personaId: null })
  } finally {
    handle.close()
  }
})

test('preferences reject wrong types', () => {
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: newDir() })
  try {
    const store = new PreferenceStore(handle)
    assert.throws(() => store.save({ showBuiltin: 'yes' }), /showBuiltin/)
    assert.throws(() => store.save({ personaId: 42 }), /personaId/)
  } finally {
    handle.close()
  }
})
