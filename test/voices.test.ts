import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { Config } from '../src/config.ts'
import { DEFAULT_SESSION_CONFIG } from '../src/shared/session-defaults.ts'
import { ALIYUN_CLONE_MODELS, isCloneModel } from '../src/cosyvoice/aliyunVoices.ts'
import type { CosyVoiceProbes } from '../src/cosyvoice/probe.ts'
import type { ServiceConfigDraft } from '../src/cosyvoice/types.ts'
import { openAssistantDatabase, SILENT_LOGGER } from '../src/store/db.ts'
import {
  decodeCloudUpload,
  decodeVoiceUpload,
  detectAudioMime,
  ensureWav,
  isRiffWav,
  parseWav,
  voiceAudioExists,
} from '../src/voices/audio.ts'
import { bridgeFailureCode, cloudEntry } from '../src/voices/cloud.ts'
import { languageTags } from '../src/voices/languages.ts'
import { LocalVoiceStore } from '../src/voices/local-store.ts'
import { checkPrivateSynthesisTarget, synthesizePrivate } from '../src/voices/private-client.ts'
import { VoiceService } from '../src/voices/service.ts'

/** 造一段合法的 16-bit PCM WAV。 */
function wav(sampleRate = 16_000, seconds = 1, channels = 1, fill = 0): Buffer {
  const dataSize = sampleRate * seconds * channels * 2
  const bytes = Buffer.alloc(44 + dataSize, fill)
  bytes.write('RIFF', 0, 'ascii')
  bytes.writeUInt32LE(36 + dataSize, 4)
  bytes.write('WAVE', 8, 'ascii')
  bytes.write('fmt ', 12, 'ascii')
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(channels, 22)
  bytes.writeUInt32LE(sampleRate, 24)
  bytes.writeUInt32LE(sampleRate * channels * 2, 28)
  bytes.writeUInt16LE(channels * 2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36, 'ascii')
  bytes.writeUInt32LE(dataSize, 40)
  return bytes
}

function config(overrides: Partial<Config['voices']> = {}): Config {
  return {
    dataDir: '',
    defaultLocale: '',
    toolTimeoutMs: 120_000,
    provider: 'private',
    aliyun: {
      baseUrl: '',
      workspaceId: '',
      apiKey: '',
      ttsModel: '',
      asrModel: '',
      voice: '',
      pythonPath: '',
    },
    private: {
      cosyVoice: { address: '', port: 50_000 },
      asr: { address: '', port: 50_000, protocol: 'http' },
      voice: '',
    },
    probeTimeoutMs: 8_000,
    session: DEFAULT_SESSION_CONFIG,
    voices: {
      maxAudioBytes: 10 * 1024 * 1024,
      maxTotalAudioBytes: 200 * 1024 * 1024,
      maxTextChars: 500,
      ...overrides,
    },
  }
}

function stubProbes(draft: ServiceConfigDraft): CosyVoiceProbes {
  return { draft: () => draft } as unknown as CosyVoiceProbes
}

function draft(privateAddress = ''): ServiceConfigDraft {
  return {
    provider: 'private',
    aliyun: {
      baseUrl: '',
      workspaceId: '',
      apiKey: '',
      ttsModel: '',
      asrModel: '',
      voice: '',
      pythonPath: '',
    },
    private: {
      cosyVoice: { address: privateAddress, port: 50_000 },
      asr: { address: '', port: 50_000, protocol: 'http' },
      voice: '',
    },
  }
}

test('parseWav reads the sample rate and duration, and rejects non-WAV bytes', () => {
  const parsed = parseWav(wav(16_000, 1, 1))
  assert.equal(parsed.sampleRate, 16_000)
  assert.equal(parsed.channels, 1)
  assert.equal(parsed.durationMs, 1_000)
  assert.throws(() => parseWav(Buffer.alloc(44, 120)), /RIFF/)
})

test('ensureWav wraps raw PCM once and leaves a real WAV untouched', () => {
  const pcm = Buffer.from([1, 0, 2, 0, 3, 0])
  const wrapped = ensureWav(pcm, 16_000)
  assert.equal(isRiffWav(wrapped), true)
  assert.equal(parseWav(wrapped).sampleRate, 16_000)
  assert.equal(parseWav(wrapped).durationMs, 0)
  assert.deepEqual(ensureWav(wrapped, 24_000), wrapped)
})

test('decodeVoiceUpload measures the file and enforces the byte limit', () => {
  const bytes = wav(16_000, 2, 1)
  const decoded = decodeVoiceUpload({ fileName: '../../prompt.wav', base64: bytes.toString('base64') }, 10_000_000)
  assert.equal(decoded.info.format, 'wav')
  assert.equal(decoded.info.bytes, bytes.byteLength)
  assert.equal(decoded.info.durationMs, 2_000)
  assert.equal(decoded.info.fileName, 'prompt.wav')
  assert.equal(decoded.info.sha256.length, 64)
  assert.throws(
    () => decodeVoiceUpload({ fileName: 'a.wav', base64: bytes.toString('base64') }, 100),
    /above the 100 byte limit/,
  )
  assert.throws(
    () => decodeVoiceUpload({ fileName: 'a.mp3', base64: Buffer.from('ID3').toString('base64') }, 100),
    /too short/,
  )
})

test('the local voice store writes audio, lists it and removes both on delete', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-voices-'))
  const database = openAssistantDatabase({ version: '0.0.0', dataDir: dir, log: SILENT_LOGGER })
  try {
    const store = new LocalVoiceStore(database, database.dataDir)
    const bytes = wav(16_000, 1, 1)
    const decoded = decodeVoiceUpload({ fileName: 'one.wav', base64: bytes.toString('base64') }, 10_000_000)
    const record = store.create({
      name: 'One',
      mode: 'zero_shot',
      promptText: 'hello',
      description: 'demo',
      tags: ['a', 'a', 'b'],
      language: 'en',
      source: 'upload',
      binding: { address: '127.0.0.1', port: 50_000 },
      audio: decoded.info,
      bytes: decoded.bytes,
    })
    assert.equal(store.list().length, 1)
    assert.equal(store.get(record.id)?.name, 'One')
    assert.deepEqual(store.get(record.id)?.tags, ['a', 'b'])
    assert.equal(voiceAudioExists(database.dataDir, record.audioFile), true)
    assert.equal(store.hasAudio(record), true)
    store.markUsed(record.id)
    assert.notEqual(store.get(record.id)?.lastUsedAt, null)

    const replacementBytes = wav(24_000, 2, 1, 1)
    const replacement = decodeVoiceUpload(
      { fileName: 'two.wav', base64: replacementBytes.toString('base64') },
      10_000_000,
    )
    store.replaceAudio(record.id, replacement.bytes, replacement.info)
    const replaced = store.get(record.id)
    assert.equal(replaced?.audio.fileName, 'two.wav')
    assert.equal(replaced?.audio.sampleRate, 24_000)
    assert.equal(replaced?.audio.durationMs, 2_000)
    assert.equal(replaced?.audio.bytes, replacementBytes.byteLength)
    assert.equal(store.readAudio(replaced!)?.byteLength, replacementBytes.byteLength)

    store.delete(record.id)
    assert.equal(store.list().length, 0)
    assert.equal(voiceAudioExists(database.dataDir, record.audioFile), false)
  } finally {
    database.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('local voices survive closing and reopening the plugin database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-voices-'))
  const first = openAssistantDatabase({ version: '0.0.0', dataDir: dir, log: SILENT_LOGGER })
  let id = ''
  try {
    const store = new LocalVoiceStore(first, first.dataDir)
    const bytes = wav(16_000, 1, 1)
    const decoded = decodeVoiceUpload({ fileName: 'persist.wav', base64: bytes.toString('base64') }, 10_000_000)
    id = store.create({
      name: 'Persisted',
      mode: 'zero_shot',
      promptText: 'hello',
      description: '',
      tags: [],
      language: '',
      source: 'upload',
      binding: { address: '127.0.0.1', port: 50_000 },
      audio: decoded.info,
      bytes: decoded.bytes,
    }).id
  } finally {
    first.close()
  }

  const second = openAssistantDatabase({ version: '0.0.0', dataDir: dir, log: SILENT_LOGGER })
  try {
    const store = new LocalVoiceStore(second, second.dataDir)
    const record = store.get(id)
    assert.equal(record?.name, 'Persisted')
    assert.equal(store.hasAudio(record!), true)
    store.delete(id)
  } finally {
    second.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('private catalog marks missing audio, missing prompt and changed bindings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-voices-'))
  const database = openAssistantDatabase({ version: '0.0.0', dataDir: dir, log: SILENT_LOGGER })
  try {
    const cfg = config()
    const service = new VoiceService({
      database,
      config: cfg,
      probes: stubProbes(draft('')),
    })
    const created = service.createLocal({
      name: 'Local',
      promptText: '',
      mode: 'cross_lingual',
      description: '',
      tags: [],
      language: 'zh-CN',
      audio: { fileName: 'ref.wav', base64: wav(16_000, 1, 1).toString('base64') },
    })
    const record = service.store.get(created.id)
    assert.notEqual(record, null)
    if (record === null) return

    let catalog = await service.catalog({ provider: 'private' })
    assert.equal(catalog.state, 'unavailable')
    assert.equal(catalog.items[0]?.reason, 'service-unreachable')

    service.store.update(record.id, { mode: 'zero_shot', promptText: '' }, {
      address: '127.0.0.1',
      port: 50_000,
    })
    catalog = await service.catalog({ provider: 'private' })
    assert.equal(catalog.items[0]?.reason, 'missing-prompt')

    service.store.update(record.id, { promptText: 'hello' }, null)
    catalog = await service.catalog({ provider: 'private' })
    assert.equal(catalog.items[0]?.reason, 'service-changed')
    rmSync(join(database.dataDir, 'voices', record.audioFile))
    catalog = await service.catalog({ provider: 'private' })
    assert.equal(catalog.items[0]?.reason, 'missing-audio')
  } finally {
    database.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('creating a local voice respects the total audio budget', () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-voices-'))
  const database = openAssistantDatabase({ version: '0.0.0', dataDir: dir, log: SILENT_LOGGER })
  try {
    const service = new VoiceService({
      database,
      config: config({ maxTotalAudioBytes: 100 }),
      probes: stubProbes(draft('')),
    })
    assert.throws(
      () =>
        service.createLocal({
          name: 'Too big',
          promptText: 'hello',
          mode: 'zero_shot',
          description: '',
          tags: [],
          language: 'zh-CN',
          audio: { fileName: 'ref.wav', base64: wav(16_000, 1, 1).toString('base64') },
        }),
      /总容量/,
    )
  } finally {
    database.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('private synthesis posts the official form fields and wraps raw PCM', async () => {
  const calls: { url: string; form: FormData }[] = []
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), form: init?.body as FormData })
    return new Response(Buffer.from([1, 0, 2, 0]), {
      status: 200,
      headers: { 'content-type': 'audio/wav', 'x-sample-rate': '16000' },
    })
  }) as typeof fetch

  const result = await synthesizePrivate({
    draft: draft('127.0.0.1').private,
    mode: 'zero_shot',
    promptText: 'hello',
    audio: wav(16_000, 1, 1),
    text: 'hi',
    timeoutMs: 2_000,
    fetchImpl: fakeFetch,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(parseWav(result.value.bytes).sampleRate, 16_000)
  const form = calls[0]?.form
  assert.equal(form?.get('tts_text'), 'hi')
  assert.equal(form?.get('prompt_text'), 'hello')
  assert.equal(form?.get('prompt_wav') instanceof File, true)
  assert.equal(calls[0]?.url, 'http://127.0.0.1:50000/inference_zero_shot')

  const failure = await synthesizePrivate({
    draft: draft('127.0.0.1').private,
    mode: 'cross_lingual',
    promptText: '',
    audio: wav(16_000, 1, 1),
    text: 'hi',
    timeoutMs: 2_000,
    fetchImpl: (async () => new Response('denied', { status: 401 })) as typeof fetch,
  })
  assert.equal(failure.ok, false)
  if (!failure.ok) assert.equal(failure.error.code, 'unauthorized')
})

test('checkPrivateSynthesisTarget refuses a blank address without touching the network', async () => {
  const issue = await checkPrivateSynthesisTarget({
    draft: draft('').private,
    timeoutMs: 1_000,
    fetchImpl: (() => {
      throw new Error('must not be called')
    }) as unknown as typeof fetch,
  })
  assert.equal(issue?.code, 'not-configured')
})

test('cloud entries expose the real status/model and fold failures into probe codes', () => {
  const entry = cloudEntry({
    voiceId: 'cosyvoice-v2-myvoice-abc',
    status: 'DEPLOYING',
    targetModel: 'cosyvoice-v2',
    prefix: 'myvoice',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: null,
  })
  assert.equal(entry.usable, false)
  assert.equal(entry.reason, 'deploying')
  assert.equal(entry.model, 'cosyvoice-v2')
  assert.equal(entry.name, 'myvoice')
  assert.equal(bridgeFailureCode({ ok: false, stage: 'import', code: 'X', message: 'x' }), 'missing-runtime')
  assert.equal(
    bridgeFailureCode({ ok: false, stage: 'voices', code: 'X', statusCode: 401, message: 'denied' }),
    'unauthorized',
  )
})

test('language tags normalize platform strings and BCP-47', () => {
  assert.deepEqual(languageTags('中英双语'), ['zh', 'en'])
  assert.deepEqual(languageTags('美式英语'), ['en'])
  assert.deepEqual(languageTags('日语'), ['ja'])
  assert.deepEqual(languageTags('中文粤语'), ['zh', 'yue'])
  assert.deepEqual(languageTags('中文东北话'), ['zh', 'dialect'])
  assert.deepEqual(languageTags('中文（四川话）、英语、法语'), ['zh', 'en', 'dialect', 'other'])
  assert.deepEqual(languageTags('zh-CN'), ['zh'])
  assert.deepEqual(languageTags('en-US'), ['en'])
  assert.deepEqual(languageTags(''), [])
})

test('only the CosyVoice cloning models are accepted for cloud clones', () => {
  assert.deepEqual([...ALIYUN_CLONE_MODELS], [
    'cosyvoice-v3.5-plus',
    'cosyvoice-v3.5-flash',
    'cosyvoice-v3-plus',
    'cosyvoice-v3-flash',
    'cosyvoice-v2',
  ])
  assert.equal(isCloneModel('cosyvoice-v2'), true)
  assert.equal(isCloneModel(' cosyvoice-v3.5-flash '), true)
  assert.equal(isCloneModel('qwen3-tts-flash'), false)
  assert.equal(isCloneModel(''), false)
})

test('cloud upload detection accepts WAV, MP3 and M4A and rejects unknown bytes', () => {
  const wavBytes = wav(16_000, 6)
  assert.equal(detectAudioMime(wavBytes), 'audio/wav')
  assert.equal(detectAudioMime(Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00])), 'audio/mpeg')
  assert.equal(detectAudioMime(Buffer.from([0xff, 0xfb, 0x90, 0x64])), 'audio/mpeg')
  const m4a = Buffer.alloc(16)
  m4a.write('ftypM4A ', 4, 'ascii')
  assert.equal(detectAudioMime(m4a), 'audio/mp4')
  assert.equal(detectAudioMime(Buffer.from([0x00, 0x01, 0x02, 0x03])), null)
})

test('cloud upload decodes MP3 bytes without a WAV header', () => {
  const mp3 = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]), Buffer.alloc(120)])
  const decoded = decodeCloudUpload({ fileName: 'sample.mp3', base64: mp3.toString('base64') }, 10 * 1024 * 1024)
  assert.equal(decoded.mimeType, 'audio/mpeg')
  assert.equal(decoded.bytes.byteLength, mp3.byteLength)
})

test('cloud upload still enforces WAV duration and unknown formats', () => {
  const short = wav(16_000, 1)
  assert.throws(
    () => decodeCloudUpload({ fileName: 'short.wav', base64: short.toString('base64') }, 10 * 1024 * 1024),
    /至少需要 5 秒/,
  )
  const unknown = Buffer.alloc(64, 0x7f)
  assert.throws(
    () => decodeCloudUpload({ fileName: 'x.bin', base64: unknown.toString('base64') }, 10 * 1024 * 1024),
    /WAV、MP3 或 M4A/,
  )
})

test('cloud display names come from the local alias and can be renamed', async () => {
  assert.equal(
    cloudEntry(
      {
        voiceId: 'cosyvoice-v2-myvoice-abc',
        status: 'OK',
        targetModel: 'cosyvoice-v2',
        prefix: 'myvoice',
        createdAt: null,
        updatedAt: null,
      },
      '我的声音',
    ).name,
    '我的声音',
  )

  const dir = mkdtempSync(join(tmpdir(), 'assistant-voices-alias-'))
  const database = openAssistantDatabase({ version: '0.0.0', dataDir: dir, log: SILENT_LOGGER })
  try {
    const service = new VoiceService({
      database,
      config: config(),
      probes: stubProbes(draft('')),
    })
    const renamed = await service.updateCloud({ voiceId: 'cosyvoice-v2-myvoice-abc', name: '我的声音' })
    assert.equal(renamed.id, 'cosyvoice-v2-myvoice-abc')
    assert.deepEqual(JSON.parse(database.readMeta('voice_aliases') ?? '{}'), {
      'cosyvoice-v2-myvoice-abc': '我的声音',
    })
    assert.throws(() => service.updateCloud({ voiceId: 'x', name: '   ' }), /音色名称不能为空/)
    await assert.rejects(
      service.createCloud({
        name: '',
        targetModel: 'cosyvoice-v2',
        audio: { fileName: 'x.wav', base64: '' },
      }),
      /音色名称不能为空/,
    )
  } finally {
    database.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
