import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  CaptureFrame,
  PcmCapture,
  Playback,
  PlaybackHandle,
  PlaybackResult,
  RecordedAudio,
} from '../src/client/audio/types.ts'
import type { GreetingCache } from '../src/client/greeting-cache.ts'
import type { TranscriptTurn } from '../src/client/voice-session.ts'
import { createVoiceSession } from '../src/client/voice-session.ts'
import type { ChatTurn, Persona } from '../src/personas/types.ts'
import { DEFAULT_SESSION_CONFIG } from '../src/shared/session-defaults.ts'

const AUDIO: RecordedAudio = { base64: 'AA==', mimeType: 'audio/wav' }

function persona(overrides: Partial<Persona> = {}): Persona {
  return {
    id: 'p1',
    name: 'Tester',
    selfName: '我',
    avatar: '',
    voiceProvider: 'aliyun',
    voiceId: 'v1',
    voiceName: '音色',
    voiceModel: 'cosyvoice-v2',
    llmProvider: '',
    llmModel: '',
    role: '',
    personality: '',
    capability: '',
    speakingStyle: '',
    greeting: '你好',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

class Clock {
  time = 0
  private seq = 1
  private readonly timers = new Map<number, { at: number; fn: () => void }>()

  now = (): number => this.time

  setTimer = (fn: () => void, ms: number): number => {
    const id = this.seq
    this.seq += 1
    this.timers.set(id, { at: this.time + ms, fn })
    return id
  }

  clearTimer = (id: number): void => {
    this.timers.delete(id)
  }

  async advance(ms: number): Promise<void> {
    const target = this.time + ms
    for (;;) {
      let bestId: number | null = null
      let bestAt = Number.POSITIVE_INFINITY
      for (const [id, entry] of this.timers) {
        if (entry.at <= target && entry.at < bestAt) {
          bestAt = entry.at
          bestId = id
        }
      }
      if (bestId === null) break
      const entry = this.timers.get(bestId)
      this.timers.delete(bestId)
      if (entry === undefined) continue
      this.time = entry.at
      entry.fn()
      await flush()
    }
    this.time = target
    await flush()
  }
}

class FakeCapture implements PcmCapture {
  running = false
  beginAt: number | null = null
  sliceArgs: [number, number] | null = null
  private readonly listeners = new Set<(frame: CaptureFrame) => void>()

  async start(): Promise<void> {
    this.running = true
  }

  stop(): void {
    this.running = false
  }

  onFrame(listener: (frame: CaptureFrame) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  beginUtterance(at: number): void {
    this.beginAt = at
  }

  endUtterance(): void {
    // no-op
  }

  async slice(startAt: number, endAt: number): Promise<RecordedAudio> {
    this.sliceArgs = [startAt, endAt]
    return AUDIO
  }

  level(): number {
    return 0
  }

  emit(at: number, rms: number): void {
    for (const listener of this.listeners) listener({ at, rms })
  }
}

class FakeHandle implements PlaybackHandle {
  private settle: ((result: PlaybackResult) => void) | null = null
  settled = false
  readonly done: Promise<PlaybackResult>

  constructor() {
    this.done = new Promise((resolve) => {
      this.settle = resolve
    })
  }

  finish(result: PlaybackResult): void {
    if (this.settled) return
    this.settled = true
    this.settle?.(result)
  }

  stop(): void {
    this.finish({ kind: 'interrupted' })
  }
}

class FakePlayback implements Playback {
  handle: FakeHandle | null = null

  unlock(): void {
    // no-op
  }

  play(): PlaybackHandle {
    const handle = new FakeHandle()
    this.handle = handle
    return handle
  }

  stop(): void {
    this.handle?.stop()
    this.handle = null
  }
}

class FakeGreeting implements GreetingCache {
  value: RecordedAudio | null = AUDIO

  get(): RecordedAudio | null {
    return this.value
  }

  put(): void {
    // no-op
  }

  prewarm(): void {
    // no-op
  }
}

interface Harness {
  readonly clock: Clock
  readonly capture: FakeCapture
  readonly playback: FakePlayback
  readonly greeting: FakeGreeting
  readonly session: ReturnType<typeof createVoiceSession>
  readonly snapshots: string[]
  readonly turns: TranscriptTurn[]
  readonly ends: string[]
  readonly replies: ChatTurn[][]
}

function makeHarness(options: { greeting?: RecordedAudio | null } = {}): Harness {
  const clock = new Clock()
  const capture = new FakeCapture()
  const playback = new FakePlayback()
  const greeting = new FakeGreeting()
  greeting.value = options.greeting === undefined ? AUDIO : options.greeting
  const snapshots: string[] = []
  const turns: TranscriptTurn[] = []
  const ends: string[] = []
  const replies: ChatTurn[][] = []
  const session = createVoiceSession({
    getConfig: () => DEFAULT_SESSION_CONFIG,
    getPersona: () => persona({ greeting: options.greeting === null ? '' : '你好' }),
    capture,
    recognize: async () => '你好',
    reply: async (_personaId, history) => {
      replies.push([...history])
      return '你好呀'
    },
    synthesize: async () => AUDIO,
    playback,
    greeting,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    messages: {
      needPersona: 'need persona',
      needVoice: 'need voice',
      micDenied: 'mic denied',
      greetingFailed: 'greeting failed',
      playbackBlocked: 'playback blocked',
      noVoiceNote: 'no voice',
      ttsFailedNote: 'tts failed',
      nothingHeard: 'nothing heard',
    },
    describeError: (error) => String(error),
    onSnapshot: (snapshot) => {
      snapshots.push(snapshot.phase)
    },
    onTurn: (turn) => {
      turns.push(turn)
    },
    onEnd: (reason) => {
      ends.push(reason)
    },
  })
  return { clock, capture, playback, greeting, session, snapshots, turns, ends, replies }
}

test('greeting plays, then idle closes and clears the transcript', async () => {
  const h = makeHarness()
  h.session.start()
  await flush()
  assert.equal(h.snapshots.at(-1), 'greeting')
  assert.ok(h.playback.handle !== null)

  h.playback.handle.finish({ kind: 'ended' })
  await flush()
  assert.equal(h.snapshots.at(-1), 'listening')

  await h.clock.advance(DEFAULT_SESSION_CONFIG.idleTimeoutMs)
  assert.equal(h.snapshots.at(-1), 'closed')
  assert.deepEqual(h.ends, ['idle'])
  assert.equal(h.turns.length, 0)
})

test('a spoken turn goes through ASR, LLM and TTS, then returns to listening', async () => {
  const h = makeHarness({ greeting: null })
  h.session.start()
  await flush()
  assert.equal(h.snapshots.at(-1), 'listening')

  h.capture.emit(1_000, 0.1)
  h.capture.emit(1_020, 0.1)
  h.capture.emit(1_040, 0.1)
  assert.equal(h.snapshots.at(-1), 'capturing')

  await h.clock.advance(DEFAULT_SESSION_CONFIG.endpointSilenceMs)
  await flush()

  assert.equal(h.replies.length, 1)
  assert.equal(h.replies[0]?.[0]?.text, '你好')
  assert.equal(h.turns.length, 2)
  assert.equal(h.turns[0]?.role, 'user')
  assert.equal(h.turns[1]?.role, 'assistant')
  assert.equal(h.snapshots.at(-1), 'speaking')

  h.playback.handle?.finish({ kind: 'ended' })
  await flush()
  assert.equal(h.snapshots.at(-1), 'listening')

  h.session.end('button')
  assert.deepEqual(h.ends, ['button'])
})

test('pause keeps the transcript and resume reopens idle listening', async () => {
  const h = makeHarness({ greeting: null })
  h.session.start()
  await flush()
  h.session.pause('history')
  assert.equal(h.snapshots.at(-1), 'paused')
  h.session.resume('history')
  await flush()
  assert.equal(h.snapshots.at(-1), 'listening')
  h.session.end('button')
  assert.deepEqual(h.ends, ['button'])
})

test('a late ASR result from an ended session is ignored', async () => {
  const asr = { resolve: null as ((text: string) => void) | null }
  const clock = new Clock()
  const capture = new FakeCapture()
  const playback = new FakePlayback()
  const turns: TranscriptTurn[] = []
  const session = createVoiceSession({
    getConfig: () => DEFAULT_SESSION_CONFIG,
    getPersona: () => persona({ greeting: '' }),
    capture,
    recognize: () =>
      new Promise<string>((resolve) => {
        asr.resolve = resolve
      }),
    reply: async () => 'late reply',
    synthesize: async () => AUDIO,
    playback,
    greeting: { get: () => null, put: () => undefined, prewarm: () => undefined },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    messages: {
      needPersona: '',
      needVoice: '',
      micDenied: '',
      greetingFailed: '',
      playbackBlocked: '',
      noVoiceNote: '',
      ttsFailedNote: '',
      nothingHeard: '',
    },
    describeError: (error) => String(error),
    onSnapshot: () => undefined,
    onTurn: (turn) => {
      turns.push(turn)
    },
    onEnd: () => undefined,
  })

  session.start()
  await flush()
  capture.emit(1_000, 0.1)
  capture.emit(1_020, 0.1)
  capture.emit(1_040, 0.1)
  await clock.advance(DEFAULT_SESSION_CONFIG.endpointSilenceMs)
  session.end('button')
  asr.resolve?.('迟到的文本')
  await flush()
  assert.equal(turns.length, 0)
})
