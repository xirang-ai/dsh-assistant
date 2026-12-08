/**
 * Cosy Voice 链路的单元测试：地址归一化、表单校验、三盏灯的推导、私有部署探测、
 * 状态表的读写往返。
 *
 * 全部离线：桥接走假数据，私有部署走假 `fetch` 与假 WebSocket，不碰真实服务，
 * 也不碰真实 `$DSH_HOME`（用 `mkdtemp` 的临时目录）。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { deriveAliyunStatus, modelKind } from '../src/cosyvoice/aliyun.ts'
import { canonicalVoiceId, languagesForVoice, presetVoicesForModel } from '../src/cosyvoice/aliyunVoices.ts'
import {
  BEIJING_GATEWAY,
  describeTargets,
  normalizeBaseUrl,
  maskApiKey,
  sameDraft,
  unconfiguredServices,
  validateDraft,
} from '../src/cosyvoice/draft.ts'
import { probePrivate } from '../src/cosyvoice/private.ts'
import { childEnv, interpreterCandidates } from '../src/cosyvoice/python.ts'
import {
  loadSnapshot,
  readDraftOverride,
  writeDraftOverride,
  writeSnapshot,
} from '../src/cosyvoice/status.ts'
import type {
  ServiceConfigDraft,
  ServiceProbe,
  ServiceStatusSnapshot,
} from '../src/cosyvoice/types.ts'
import { openAssistantDatabase } from '../src/store/db.ts'

/** 一份填好的阿里云草稿。 */
function aliyunDraft(overrides: Partial<ServiceConfigDraft['aliyun']> = {}): ServiceConfigDraft {
  return {
    provider: 'aliyun',
    aliyun: {
      baseUrl: '',
      workspaceId: '',
      apiKey: 'sk-test-key-0123456789',
      ttsModel: 'cosyvoice-v2',
      asrModel: 'paraformer-realtime-v2',
      voice: 'longxiaochun',
      pythonPath: '',
      ...overrides,
    },
    private: {
      cosyVoice: { address: '', port: 50_000 },
      asr: { address: '', port: 50_000, protocol: 'http' },
      voice: '',
    },
  }
}

/** 一份填好的私有部署草稿。 */
function privateDraft(overrides: Partial<ServiceConfigDraft['private']> = {}): ServiceConfigDraft {
  return {
    provider: 'private',
    aliyun: aliyunDraft().aliyun,
    private: {
      cosyVoice: { address: '127.0.0.1', port: 50_000 },
      asr: { address: '127.0.0.1', port: 10_095, protocol: 'http' },
      voice: '',
      ...overrides,
    },
  }
}

test('interpreter candidates include absolute PATH entries and childEnv strips proxies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-python-'))
  writeFileSync(join(dir, 'python3'), '')
  const configured = join(dir, 'configured-python')
  writeFileSync(configured, '')
  const candidates = interpreterCandidates(configured, {
    PATH: dir,
    HOME: '/tmp',
    all_proxy: 'socks5://127.0.0.1:7890',
  })
  assert.equal(candidates[0], configured)
  assert.ok(candidates.includes(join(dir, 'python3')))
  const env = childEnv({ PATH: dir, HOME: '/tmp', all_proxy: 'socks5://127.0.0.1:7890' })
  assert.equal(env.PATH, dir)
  assert.equal(env.all_proxy, undefined)
})

test('normalizeBaseUrl fills in the scheme and the /api/v1 suffix', () => {
  assert.equal(normalizeBaseUrl(''), '')
  assert.equal(normalizeBaseUrl('   '), '')
  assert.equal(normalizeBaseUrl('dashscope.aliyuncs.com'), `https://${BEIJING_GATEWAY}/api/v1`)
  assert.equal(normalizeBaseUrl('https://dashscope.aliyuncs.com'), `https://${BEIJING_GATEWAY}/api/v1`)
  assert.equal(normalizeBaseUrl('https://dashscope.aliyuncs.com/'), `https://${BEIJING_GATEWAY}/api/v1`)
  assert.equal(normalizeBaseUrl('http://127.0.0.1:8080/api/v1/'), 'http://127.0.0.1:8080/api/v1')
  // 写了别的路径就原样保留，由 Agent 判断对不对。
  assert.equal(normalizeBaseUrl('https://example.test/v2'), 'https://example.test/v2')
})

test('aliyun validation only complains about fields the user filled in wrong', () => {
  assert.deepEqual(validateDraft(aliyunDraft()).errors, {})

  // 合成模型与音色不再在界面上配置，也不参与必填校验。
  const empty = aliyunDraft({ ttsModel: '', asrModel: '', voice: '' })
  assert.deepEqual(validateDraft(empty).errors, {
    asrModel: 'assistant.cosyvoice.form.error.modelEmpty',
  })
  assert.equal(validateDraft(empty).ok, false)

  // 没填 Key 不算字段错误：它要变成三盏 missing-credential 的红灯。
  assert.deepEqual(validateDraft(aliyunDraft({ apiKey: '' })).errors, {})
  assert.deepEqual(validateDraft(aliyunDraft()).errors, {})

  assert.deepEqual(validateDraft(aliyunDraft({ baseUrl: 'https://x.test/?a=1' })).errors, {
    baseUrl: 'assistant.cosyvoice.form.error.baseUrlFormat',
  })
  assert.deepEqual(validateDraft(aliyunDraft({ pythonPath: '/opt/python 3/bin/python' })).errors, {
    pythonPath: 'assistant.cosyvoice.form.error.pythonPath',
  })
})

test('private validation wants at least one target and no port inside the address', () => {
  assert.deepEqual(validateDraft(privateDraft()).errors, {})

  const blank = privateDraft({
    cosyVoice: { address: '', port: 50_000 },
    asr: { address: '', port: 50_000, protocol: 'http' },
  })
  assert.deepEqual(validateDraft(blank).errors, {
    cosyAddress: 'assistant.cosyvoice.form.error.addressEmpty',
    asrAddress: 'assistant.cosyvoice.form.error.addressEmpty',
  })

  // 只填一个目标：另一个留空不报错，探测时那两盏灯会是 not-configured。
  const half = privateDraft({ asr: { address: '', port: 50_000, protocol: 'ws' } })
  assert.deepEqual(validateDraft(half).errors, {})

  assert.deepEqual(validateDraft(privateDraft({ cosyVoice: { address: 'http://127.0.0.1', port: 50_000 } })).errors, {
    cosyAddress: 'assistant.cosyvoice.form.error.addressFormat',
  })
  assert.deepEqual(validateDraft(privateDraft({ cosyVoice: { address: '127.0.0.1:50000', port: 50_000 } })).errors, {
    cosyAddress: 'assistant.cosyvoice.form.error.addressFormat',
  })
  assert.deepEqual(validateDraft(privateDraft({ asr: { address: '127.0.0.1', port: 70_000, protocol: 'http' } })).errors, {
    asrPort: 'assistant.cosyvoice.form.error.portRange',
  })
  // IPv6 字面量里的冒号是地址的一部分。
  assert.deepEqual(validateDraft(privateDraft({ cosyVoice: { address: '[::1]', port: 50_000 } })).errors, {})
})

test('describeTargets changes when any field the light depends on changes', () => {
  const base = aliyunDraft()
  const targets = describeTargets(base)
  assert.equal(targets.synthesis, `aliyun:${BEIJING_GATEWAY}::cosyvoice-v2`)
  assert.equal(targets.timbre, `aliyun:${BEIJING_GATEWAY}:`)
  assert.equal(targets.asr, `aliyun:${BEIJING_GATEWAY}::paraformer-realtime-v2`)

  // 音色不参与 target：换音色不该把三盏灯打回未检查。
  assert.deepEqual(describeTargets(aliyunDraft({ voice: 'other' })), targets)
  assert.notEqual(describeTargets(aliyunDraft({ ttsModel: 'cosyvoice-v3' })).synthesis, targets.synthesis)
  assert.equal(
    describeTargets(aliyunDraft({ ttsModel: 'cosyvoice-v3' })).timbre,
    targets.timbre,
    '合成模型变化不该影响音色灯的 target',
  )

  const privateTargets = describeTargets(privateDraft())
  assert.equal(privateTargets.synthesis, 'private:cosy:127.0.0.1:50000')
  assert.equal(privateTargets.timbre, privateTargets.synthesis)
  assert.equal(privateTargets.asr, 'private:asr:http:127.0.0.1:10095')
})

test('sameDraft sees through structural copies', () => {
  const draft = privateDraft()
  const copy = { ...draft, private: { ...draft.private, cosyVoice: { ...draft.private.cosyVoice } } }
  assert.equal(sameDraft(draft, copy), true)
  assert.equal(sameDraft(draft, privateDraft({ voice: 'abc' })), false)
})

const runtimeOk = {
  ok: true,
  pythonVersion: '3.12.1',
  dashscopeVersion: '1.20.0',
  code: 'ok' as const,
  detail: 'Python 3.12.1 · dashscope 1.20.0',
  platform: 'darwin',
}

test('a broken runtime turns all three lights red without probing', () => {
  const draft = aliyunDraft()
  const derived = deriveAliyunStatus({
    bridge: null,
    runtime: { ...runtimeOk, ok: false, code: 'missing-python', detail: '没有找到 python3。' },
    aliyun: draft.aliyun,
    targets: describeTargets(draft),
    latencyMs: null,
  })
  for (const id of ['synthesis', 'timbre', 'asr'] as const) {
    assert.equal(derived.services[id].state, 'red')
    assert.equal(derived.services[id].code, 'missing-runtime')
  }
  assert.deepEqual(derived.models, [])
})

test('the models group only reds synthesis and asr, the voices group only timbre', () => {
  const draft = aliyunDraft()
  const targets = describeTargets(draft)

  const modelsRed = deriveAliyunStatus({
    bridge: {
      ok: true,
      python: '3.12.1',
      dashscope: '1.20.0',
      baseUrl: `https://${BEIJING_GATEWAY}/api/v1`,
      models: null,
      modelsError: { code: 'Unauthorized', statusCode: 401, message: 'invalid api key' },
      voices: [{ voiceId: 'longxiaochun', status: 'OK' }],
      voicesError: null,
    },
    runtime: runtimeOk,
    aliyun: draft.aliyun,
    targets,
    latencyMs: 120,
  })
  assert.equal(modelsRed.services.synthesis.code, 'unauthorized')
  assert.equal(modelsRed.services.asr.code, 'unauthorized')
  assert.equal(modelsRed.services.timbre.state, 'green')

  const voicesRed = deriveAliyunStatus({
    bridge: {
      ok: true,
      python: '3.12.1',
      dashscope: '1.20.0',
      baseUrl: `https://${BEIJING_GATEWAY}/api/v1`,
      models: [{ model: 'cosyvoice-v2', provider: 'tts' }],
      modelsError: null,
      voices: null,
      voicesError: { code: 'Forbidden', statusCode: 403, message: 'no permission' },
    },
    runtime: runtimeOk,
    aliyun: draft.aliyun,
    targets,
    latencyMs: 120,
  })
  assert.equal(voicesRed.services.timbre.code, 'unauthorized')
  assert.equal(voicesRed.services.synthesis.state, 'green')
  assert.equal(voicesRed.services.asr.state, 'green')
})

test('modelKind trusts capabilities and falls back to names only when they are absent', () => {
  assert.equal(modelKind('qwen3-tts-flash', ['TTS']), 'tts')
  assert.equal(modelKind('qwen-audio-3.1-tts-plus', ['Realtime-Text-to-Speech', 'TTS']), 'tts')
  assert.equal(modelKind('qwen3-asr-flash', ['ASR']), 'asr')
  assert.equal(modelKind('fun-asr-realtime', ['Realtime-ASR']), 'asr')
  assert.equal(modelKind('qwen3-max', ['Reasoning', 'TG']), null)
  // 没有 capabilities 时才退回名字启发式。
  assert.equal(modelKind('paraformer-realtime-v2'), 'asr')
  assert.equal(modelKind('cosyvoice-v2'), 'tts')
  assert.equal(modelKind('qwen3-max'), null)
})

test('preset voices follow the selected synthesis model family', () => {
  assert.ok(presetVoicesForModel('cosyvoice-v2').some((voice) => voice.id === 'longxiaochun_v2'))
  // v3.5 没有系统音色，必须留空让用户复刻/设计后再填。
  assert.deepEqual(presetVoicesForModel('cosyvoice-v3.5-plus'), [])
  assert.ok(presetVoicesForModel('cosyvoice-v3-plus').every((voice) => voice.id.startsWith('longan')))
  assert.ok(presetVoicesForModel('qwen3-tts-flash').some((voice) => voice.id === 'Cherry'))
  assert.deepEqual(presetVoicesForModel('qwen3-tts-flash-realtime'), [])
  assert.deepEqual(presetVoicesForModel('sambert-zhichu-v1'), [])
  assert.deepEqual(presetVoicesForModel(''), [])
})

test('legacy v2 voice ids are canonicalized and carry language tags', () => {
  assert.equal(canonicalVoiceId('cosyvoice-v2', 'longxiaochun'), 'longxiaochun_v2')
  assert.equal(canonicalVoiceId('cosyvoice-v2', 'longxiaochun_v2'), 'longxiaochun_v2')
  assert.equal(canonicalVoiceId('cosyvoice-v2', 'my-clone'), 'my-clone')
  assert.equal(canonicalVoiceId('cosyvoice-v3-plus', 'longxiaochun'), 'longxiaochun')
  assert.deepEqual(languagesForVoice('loongkyong_v2'), ['ko'])
  assert.deepEqual(languagesForVoice('longanyue_v3'), ['zh', 'en'])
  assert.ok(languagesForVoice('longxiaochun_v2').includes('zh'))
})

test('the bridge keeps only audio models and merges presets, clones and the manual voice', () => {
  const draft = aliyunDraft()
  const derived = deriveAliyunStatus({
    bridge: {
      ok: true,
      python: '3.12.1',
      dashscope: '1.20.0',
      baseUrl: `https://${BEIJING_GATEWAY}/api/v1`,
      workspace: 'llm-test-workspace',
      models: [
        { model: 'qwen3-tts-flash', provider: 'p', capabilities: ['TTS'] },
        { model: 'qwen3-asr-flash', provider: 'p', capabilities: ['ASR'] },
        { model: 'cosyvoice-v3-plus', provider: 'p', capabilities: ['TTS'] },
        { model: 'qwen3-max', provider: 'p', capabilities: ['Reasoning', 'TG'] },
        { model: 'qwen-voice-enrollment', provider: 'p', capabilities: ['TTS'] },
        { model: 'qwen-audio-3.1-captioner', provider: 'p', capabilities: ['ASR'] },
      ],
      modelsError: null,
      voices: [
        { voiceId: 'longxiaochun_v2', status: 'OK' },
        { voiceId: 'my-clone', status: 'DEPLOYING' },
      ],
      voicesError: null,
    },
    runtime: runtimeOk,
    aliyun: draft.aliyun,
    targets: describeTargets(draft),
    latencyMs: 50,
  })

  assert.deepEqual(
    derived.models.map((model) => `${model.id}:${model.kind}`),
    ['qwen3-tts-flash:tts', 'qwen3-asr-flash:asr', 'cosyvoice-v3-plus:tts'],
  )
  assert.equal(derived.workspace, 'llm-test-workspace')
  // 预置音色排在前面；同名复刻音色被去重，预置版本保留。
  assert.equal(derived.voices[0]?.source, 'builtin')
  assert.equal(derived.voices.filter((voice) => voice.id === 'longxiaochun_v2').length, 1)
  assert.ok(derived.voices.some((voice) => voice.id === 'my-clone' && voice.status === 'DEPLOYING'))
  // 当前草稿里的手填音色仍保留，避免升级后配置失效。
  assert.ok(derived.voices.some((voice) => voice.id === 'longxiaochun' && voice.source === 'manual'))
})

test('an international gateway reds only the asr light of a Beijing-only model', () => {
  const draft = aliyunDraft({ baseUrl: 'https://dashscope-intl.aliyuncs.com' })
  const derived = deriveAliyunStatus({
    bridge: {
      ok: true,
      python: '3.12.1',
      dashscope: '1.20.0',
      baseUrl: 'https://dashscope-intl.aliyuncs.com/api/v1',
      models: [{ model: 'cosyvoice-v2', provider: 'tts' }],
      modelsError: null,
      voices: [],
      voicesError: null,
    },
    runtime: runtimeOk,
    aliyun: draft.aliyun,
    targets: describeTargets(draft),
    latencyMs: 80,
  })
  assert.equal(derived.services.asr.code, 'region-unsupported')
  assert.equal(derived.services.synthesis.state, 'green')
  // 空候选仍然是绿灯：能列出来（哪怕是空的）就说明权限通了。
  assert.equal(derived.services.timbre.state, 'green')
})

/** 造一个只回答 `openapi.json` 的假 fetch。 */
function fakeFetch(paths: readonly string[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input)
    assert.ok(url.endsWith('/openapi.json'), `unexpected probe url ${url}`)
    return new Response(JSON.stringify({ paths: Object.fromEntries(paths.map((p) => [p, {}])) }), {
      status: 200,
    })
  }) as typeof fetch
}

test('private probing reads the openapi paths and never spawns Python', async () => {
  const draft = privateDraft()
  const result = await probePrivate({
    draft: draft.private,
    targets: describeTargets(draft),
    timeoutMs: 1_000,
    fetchImpl: fakeFetch(['/inference_sft', '/inference_zero_shot', '/api/v1/asr']),
  })
  assert.equal(result.services.synthesis.state, 'green')
  assert.equal(result.services.timbre.state, 'green')
  assert.equal(result.services.asr.state, 'green')

  const wrong = await probePrivate({
    draft: draft.private,
    targets: describeTargets(draft),
    timeoutMs: 1_000,
    fetchImpl: fakeFetch(['/health']),
  })
  assert.equal(wrong.services.synthesis.code, 'wrong-service')
  assert.equal(wrong.services.timbre.code, 'wrong-service')
  assert.equal(wrong.services.asr.code, 'wrong-service')
})

test('a half-configured private draft still probes the side that has an address', () => {
  const draft = privateDraft({ asr: { address: '', port: 50_000, protocol: 'http' } })
  assert.deepEqual(unconfiguredServices(draft), ['asr'])
  const both: ServiceConfigDraft = {
    ...draft,
    private: { ...draft.private, cosyVoice: { ...draft.private.cosyVoice, address: '' } },
  }
  assert.deepEqual(unconfiguredServices(both), ['synthesis', 'timbre', 'asr'])
})

test('private probing leaves an unaddressable target not-configured', async () => {
  const draft = privateDraft({ asr: { address: '', port: 50_000, protocol: 'http' } })
  const result = await probePrivate({
    draft: draft.private,
    targets: describeTargets(draft),
    timeoutMs: 1_000,
    fetchImpl: fakeFetch(['/inference_sft', '/inference_zero_shot']),
  })
  assert.equal(result.services.synthesis.state, 'green')
  assert.equal(result.services.asr.code, 'not-configured')
})

test('private asr over websocket only proves something is listening', async () => {
  const draft = privateDraft({ asr: { address: '127.0.0.1', port: 10_095, protocol: 'ws' } })
  const opened = await probePrivate({
    draft: draft.private,
    targets: describeTargets(draft),
    timeoutMs: 1_000,
    fetchImpl: fakeFetch(['/inference_sft']),
    webSocketFactory: () => ({
      close: () => undefined,
      addEventListener: (_type, listener) => {
        if (_type === 'open') setTimeout(() => (listener as () => void)(), 0)
      },
    }),
  })
  assert.equal(opened.services.asr.state, 'green')

  const refused = await probePrivate({
    draft: draft.private,
    targets: describeTargets(draft),
    timeoutMs: 1_000,
    fetchImpl: fakeFetch(['/inference_sft']),
    webSocketFactory: () => ({
      close: () => undefined,
      addEventListener: (_type, listener) => {
        if (_type === 'error') {
          setTimeout(() => (listener as (event: unknown) => void)({ code: 'ECONNREFUSED' }), 0)
        }
      },
    }),
  })
  assert.equal(refused.services.asr.code, 'unreachable')
  assert.match(refused.services.asr.detail, /ECONNREFUSED/)
  assert.doesNotMatch(refused.services.asr.detail, /\[object/)
})

test('a websocket ErrorEvent is reported by its inner message, not as object', async () => {
  const draft = privateDraft({ asr: { address: '127.0.0.1', port: 10_095, protocol: 'ws' } })
  const failed = await probePrivate({
    draft: draft.private,
    targets: describeTargets(draft),
    timeoutMs: 1_000,
    fetchImpl: fakeFetch(['/inference_sft']),
    webSocketFactory: () => ({
      close: () => undefined,
      addEventListener: (_type, listener) => {
        if (_type === 'error') {
          const event = new ErrorEvent('error', { error: new Error('connect ECONNREFUSED 127.0.0.1:10095') })
          setTimeout(() => (listener as (event: unknown) => void)(event), 0)
        }
      },
    }),
  })
  assert.equal(failed.services.asr.code, 'unreachable')
  assert.match(failed.services.asr.detail, /ECONNREFUSED/)
  assert.doesNotMatch(failed.services.asr.detail, /\[object/)
})

test('a bare ErrorEvent still reports something readable', async () => {
  const draft = privateDraft({ asr: { address: '127.0.0.1', port: 10_095, protocol: 'ws' } })
  const failed = await probePrivate({
    draft: draft.private,
    targets: describeTargets(draft),
    timeoutMs: 1_000,
    fetchImpl: fakeFetch(['/inference_sft']),
    webSocketFactory: () => ({
      close: () => undefined,
      addEventListener: (_type, listener) => {
        if (_type === 'error') {
          setTimeout(() => (listener as (event: unknown) => void)({ message: 'TypeError' }), 0)
        }
      },
    }),
  })
  assert.equal(failed.services.asr.code, 'unreachable')
  assert.match(failed.services.asr.detail, /端口上没有 WebSocket 在听/)
  assert.doesNotMatch(failed.services.asr.detail, /TypeError|\[object/)
})

/** 三盏灯全绿的一份快照。 */
function greenSnapshot(draft: ServiceConfigDraft): ServiceStatusSnapshot {
  const targets = describeTargets(draft)
  const probe = (id: ServiceProbe['id']): ServiceProbe => ({
    id,
    state: 'green',
    code: null,
    detail: 'ok',
    latencyMs: 12,
    target: targets[id],
  })
  return {
    checkedAt: '2026-11-25T10:00:00.000Z',
    source: 'test',
    provider: draft.provider,
    services: { synthesis: probe('synthesis'), timbre: probe('timbre'), asr: probe('asr') },
    voices: [{ id: 'longxiaochun', status: 'OK', source: 'cloned' }],
    models: [{ id: 'cosyvoice-v2', kind: 'tts' }],
    runtime: runtimeOk,
    aggregate: 'green',
  }
}

test('the status table round-trips and invalidates itself when the target changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-cosy-'))
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: dir })
  try {
    const draft = aliyunDraft()
    writeDraftOverride(handle.db, draft)
    writeSnapshot(handle.db, greenSnapshot(draft))

    const stored = readDraftOverride(handle.db)
    assert.ok(stored !== null)
    assert.equal(stored.aliyun.ttsModel, 'cosyvoice-v2')

    const fresh = loadSnapshot(handle.db, draft, )
    assert.equal(fresh.aggregate, 'green')
    assert.equal(fresh.source, 'load')
    assert.equal(fresh.services.synthesis.detail, 'ok')
    assert.equal(fresh.checkedAt, '2026-11-25T10:00:00.000Z')
    assert.equal(fresh.voices.length, 1)
    assert.equal(fresh.runtime?.pythonVersion, '3.12.1')

    // 改了识别模型：只有识别那盏灯回到未检查，其余结果仍然可用。
    const changed = aliyunDraft({ asrModel: 'paraformer-v1' })
    const stale = loadSnapshot(handle.db, changed, )
    assert.equal(stale.services.asr.code, 'not-checked')
    assert.equal(stale.services.synthesis.state, 'green')
    assert.equal(stale.services.timbre.state, 'green')
    assert.equal(stale.aggregate, 'red')
    assert.equal(stale.voices.length, 1)

    // 没填 Key：三盏灯都是 missing-credential。
    const credential = loadSnapshot(handle.db, aliyunDraft({ apiKey: '' }))
    assert.equal(credential.services.asr.code, 'missing-credential')
    assert.equal(credential.aggregate, 'red')

    // 识别模型没填：三盏灯都是 not-configured（AC1）。
    const unconfigured = loadSnapshot(handle.db, aliyunDraft({ asrModel: '' }), )
    assert.equal(unconfigured.services.synthesis.code, 'not-configured')
    assert.equal(unconfigured.services.timbre.code, 'not-configured')
    assert.equal(unconfigured.aggregate, 'red')

    // 换成私有部署：provider 变了，上一轮的阿里云结果一律不认。
    const switched = loadSnapshot(handle.db, privateDraft())
    assert.equal(switched.services.synthesis.code, 'not-checked')
    assert.equal(switched.provider, 'private')
  } finally {
    handle.close()
  }
})

test('the API key is stored in full but only ever shown masked', () => {
  // 展示层打码：足够长的 Key 只露出前 3 位与后 4 位，短 Key 全部打码。
  assert.equal(maskApiKey(''), '')
  assert.equal(maskApiKey('sk-abcdef0123456789'), 'sk-…6789')
  assert.equal(maskApiKey('short'), '•••••')

  const dir = mkdtempSync(join(tmpdir(), 'assistant-cosy-key-'))
  const handle = openAssistantDatabase({ version: '0.1.0', dataDir: dir })
  try {
    const key = 'sk-abcdef0123456789'
    const draft = aliyunDraft({ apiKey: key })
    writeDraftOverride(handle.db, draft)

    // 落盘的是完整值：重启后还能继续用它去调百炼。
    const stored = readDraftOverride(handle.db)
    assert.equal(stored?.aliyun.apiKey, key)

    // 快照与提示词里都不出现明文。
    const snapshot = loadSnapshot(handle.db, draft)
    assert.equal(snapshot.aggregate, 'red') // 从未检查过，红是正常的
    assert.ok(!JSON.stringify(snapshot).includes(key))
  } finally {
    handle.close()
  }
})

test('a pasted key with stray whitespace is a field error, not a silent failure', () => {
  assert.deepEqual(validateDraft(aliyunDraft({ apiKey: 'sk-abc def' })).errors, {
    apiKey: 'assistant.cosyvoice.form.error.apiKey',
  })
  // 只含空白的 Key 按「还没填」处理：交给 missing-credential 红灯。
  assert.equal(validateDraft(aliyunDraft({ apiKey: '   ' })).errors.apiKey, undefined)
})
