/**
 * 双语字典守卫（AGENTS.md R15/R16）。
 *
 * 三件事必须同时成立，否则界面会出现英文夹中文或干脆空白的条目：
 * 1. 两本字典键集完全一致；
 * 2. 源码里写死的 `assistant.*` 键在两本字典里都有译文；
 * 3. 每个错误码、每个枚举取值都有对应文案。
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import en from '../locale/en.json' with { type: 'json' }
import zh from '../locale/zh.json' with { type: 'json' }
import { PROBE_CODES, RUNTIME_CODES, SERVICE_IDS } from '../src/cosyvoice/types.ts'

const root = fileURLToPath(new URL('..', import.meta.url))

/** 递归收集 `src/` 下的源码文本。 */
function sourceTexts(dir: string): string[] {
  const texts: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) texts.push(...sourceTexts(path))
    else if (/\.tsx?$/.test(entry.name)) texts.push(readFileSync(path, 'utf8'))
  }
  return texts
}

const SOURCES = sourceTexts(join(root, 'src'))

/** 从源码里出现的字面量收集匹配项。 */
function collect(pattern: RegExp): string[] {
  const found = new Set<string>()
  for (const text of SOURCES) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1]
      if (value !== undefined) found.add(value)
    }
  }
  return [...found].sort()
}

test('both dictionaries carry the same keys', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
})

// 只收 `t('assistant.…')` 这种真正的取文案调用；面板 id、文件名不在此列。
test('every literal key used in source has a translation', () => {
  const keys = collect(/\bt\(\s*'(assistant\.[A-Za-z0-9_.]+)'/g)
  assert.ok(keys.length > 0, 'expected at least one literal key in src/')
  const missing = keys.filter((key) => !Object.hasOwn(en, key) || !Object.hasOwn(zh, key))
  assert.deepEqual(missing, [])
})

test('every error code has a translation', () => {
  const codes = collect(/'((?:ASSISTANT_)[A-Z_]+)'/g)
  assert.ok(codes.length > 0, 'expected at least one error code in src/')
  const missing = codes.filter((code) => !Object.hasOwn(en, `assistant.error.${code}`))
  assert.deepEqual(missing, [])
})

test('every enum family member has a translation', () => {
  const families: Readonly<Record<string, readonly string[]>> = {
    // 与 store/db.ts 的 SchemaOutcome / PluginVersionOutcome 保持一致。
    'assistant.outcome': ['initialized', 'unchanged', 'upgraded', 'rebuilt', 'ahead'],
    'assistant.versionOutcome': ['recorded', 'unchanged', 'upgraded', 'downgraded'],
    // 直接取运行时常量：新增一个红灯码或运行时状态时，这里自动跟着要译文。
    'assistant.cosyvoice.probe': PROBE_CODES,
    'assistant.cosyvoice.runtime': RUNTIME_CODES,
    'assistant.cosyvoice.status': SERVICE_IDS,
  }
  const missing: string[] = []
  for (const [family, members] of Object.entries(families)) {
    for (const member of members) {
      const key = `${family}.${member}`
      if (!Object.hasOwn(en, key) || !Object.hasOwn(zh, key)) missing.push(key)
    }
  }
  assert.deepEqual(missing, [])
})
