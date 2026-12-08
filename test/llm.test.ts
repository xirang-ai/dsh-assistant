/**
 * 模型目录的分组与容错：面板的「服务商 → 模型」联动完全依赖这里的形状。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ChatService } from '../src/llm/service.ts'

interface FakeModel {
  readonly provider: string
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** 用一个只实现 catalog 所需能力的最小 ctx 构造服务。 */
function serviceWith(llm: unknown): ChatService {
  const ctx = { get: (key: string) => (key === 'llm' ? llm : undefined) }
  return new ChatService(ctx as never, {} as never, {} as never)
}

test('catalog groups models under their provider', async () => {
  const models: Record<string, FakeModel[]> = {
    alpha: [{ provider: 'alpha', id: 'a-1', name: 'A1', description: 'first' }],
    beta: [{ provider: 'beta', id: 'b-1', name: 'B1' }],
  }
  const catalog = await serviceWith({
    listProviders: () => [
      { id: 'alpha', name: 'Alpha' },
      { id: 'beta', name: 'Beta' },
    ],
    listModels: async (provider: string) => models[provider] ?? [],
    stream: () => undefined,
  }).catalog()

  assert.equal(catalog.available, true)
  assert.equal(catalog.error, null)
  assert.deepEqual(
    catalog.providers.map((provider) => ({
      id: provider.id,
      error: provider.error,
      models: provider.models.map((model) => model.id),
    })),
    [
      { id: 'alpha', error: null, models: ['a-1'] },
      { id: 'beta', error: null, models: ['b-1'] },
    ],
  )
})

test('one failing provider keeps the rest of the catalog', async () => {
  const catalog = await serviceWith({
    listProviders: () => [
      { id: 'good', name: 'Good' },
      { id: 'bad', name: 'Bad' },
    ],
    listModels: async (provider: string) => {
      if (provider === 'bad') throw new Error('no credentials')
      return [{ provider: 'good', id: 'g-1', name: 'G1' }]
    },
    stream: () => undefined,
  }).catalog()

  assert.equal(catalog.available, true)
  assert.deepEqual(catalog.providers[0]?.models.map((model) => model.id), ['g-1'])
  assert.equal(catalog.providers[1]?.models.length, 0)
  assert.equal(catalog.providers[1]?.error, 'no credentials')
})

test('empty rejection values do not leak into the UI as "undefined"', async () => {
  const catalog = await serviceWith({
    listProviders: () => [{ id: 'mute', name: 'Mute' }],
    listModels: async () => {
      throw undefined
    },
    stream: () => undefined,
  }).catalog()

  assert.equal(catalog.providers[0]?.error, null)
})

test('a missing llm service yields an unavailable catalog', async () => {
  const catalog = await serviceWith(undefined).catalog()
  assert.equal(catalog.available, false)
  assert.deepEqual(catalog.providers, [])
})
