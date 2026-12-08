/**
 * 版本比较与插件升级调度的纯逻辑测试。
 *
 * 这里不碰数据库：升级步骤的取舍只取决于两个版本字符串，是最容易被改坏的
 * 一段逻辑（AGENTS.md R16）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PLUGIN_UPGRADES, runUpgrades, type UpgradeContext, type UpgradeStep } from '../src/store/upgrades.ts'
import { compareVersionStrings, parseVersion } from '../src/store/versions.ts'

test('parseVersion accepts releases and prereleases', () => {
  assert.deepEqual(parseVersion('0.1.0'), { major: 0, minor: 1, patch: 0, prerelease: [] })
  assert.deepEqual(parseVersion('v0.2.0-rc.1'), {
    major: 0,
    minor: 2,
    patch: 0,
    prerelease: ['rc', '1'],
  })
  assert.equal(parseVersion('0.1'), undefined)
  assert.equal(parseVersion('not-a-version'), undefined)
})

test('compareVersionStrings orders by semantic-version precedence', () => {
  assert.equal(compareVersionStrings('0.1.0', '0.1.0'), 0)
  assert.ok(compareVersionStrings('0.1.9', '0.1.10') < 0)
  assert.ok(compareVersionStrings('0.2.0-rc.1', '0.2.0') < 0)
  assert.ok(compareVersionStrings('1.0.0', '0.99.99') > 0)
})

/** 造一个只记录执行顺序的步骤表。 */
function fixture(): { readonly steps: readonly UpgradeStep[]; readonly ran: string[] } {
  const ran: string[] = []
  const steps: readonly UpgradeStep[] = [
    { version: '0.2.0', description: 'newer', run: () => void ran.push('0.2.0') },
    { version: '0.1.5', description: 'older', run: () => void ran.push('0.1.5') },
    { version: '0.3.0', description: 'too new', run: () => void ran.push('0.3.0') },
  ]
  return { steps, ran }
}

function context(from: string, to: string): UpgradeContext {
  // 步骤本身不碰 db，这里只满足类型；生产调用总是传真实句柄。
  return { db: {} as UpgradeContext['db'], from, to, log: () => undefined }
}

test('runUpgrades runs steps inside (from, to] in ascending order', () => {
  const { steps, ran } = fixture()
  const applied = runUpgrades(context('0.1.0', '0.2.0'), steps)
  assert.deepEqual(ran, ['0.1.5', '0.2.0'])
  assert.deepEqual(
    applied.map((step) => step.version),
    ['0.1.5', '0.2.0'],
  )
})

test('runUpgrades skips a step equal to the stored version', () => {
  const { steps, ran } = fixture()
  runUpgrades(context('0.1.5', '0.2.0'), steps)
  assert.deepEqual(ran, ['0.2.0'])
})

test('runUpgrades tolerates an unreadable stored version', () => {
  const { steps, ran } = fixture()
  runUpgrades(context('garbage', '0.2.0'), steps)
  assert.deepEqual(ran, ['0.1.5', '0.2.0'])
})

test('the shipped upgrade list stays empty until a release needs it', () => {
  assert.deepEqual(PLUGIN_UPGRADES, [])
})
