/**
 * 语音会话状态机与编排。
 *
 * 所有浏览器副作用（采集、播放、Remote 调用）都由依赖注入；控制器本身只
 * 做状态迁移、计时和 epoch 对账，因此可以在 Node 里用假时钟驱动。
 *
 * 两层 epoch：
 * - session：每次 `start()` 递增，结束后回来的 ASR/LLM/TTS 直接丢弃；
 * - turn：每句话递增，用户中途插话会让旧回复的返回全部作废。
 *
 * @module
 */
import type { ChatTurn, Persona } from '../personas/types.ts'
import type { SessionConfig } from '../shared/session-defaults.ts'
import { matchLocalEndIntent, parseReplyEnd } from './end-intent.ts'
import type {
  CaptureFrame,
  PcmCapture,
  Playback,
  PlaybackHandle,
  PlaybackResult,
  RecordedAudio,
} from './audio/types.ts'
import { VadDetector } from './audio/vad.ts'
import type { GreetingCache } from './greeting-cache.ts'

/** 会话阶段。 */
export type SessionPhase =
  | 'closed'
  | 'opening'
  | 'greeting'
  | 'listening'
  | 'capturing'
  | 'transcribing'
  | 'thinking'
  | 'synthesizing'
  | 'speaking'
  | 'paused'
  | 'closing'

/** 暂停原因；聊天记录与页面隐藏可以叠加。 */
export type PauseReason = 'history' | 'hidden'

/** 结束原因。 */
export type EndReason =
  | 'idle'
  | 'button'
  | 'voice'
  | 'navigate'
  | 'persona'
  | 'micError'

/** 一轮对话；只存在内存，会话结束即删。 */
export interface TranscriptTurn extends ChatTurn {
  readonly id: string
  readonly sessionId: string
  readonly note?: string
  readonly interrupted?: boolean
}

/** 面板看到的会话快照。 */
export interface SessionSnapshot {
  readonly phase: SessionPhase
  readonly personaId: string | null
  readonly sessionId: string | null
  readonly idleRemainingMs: number | null
  readonly error: string | null
  readonly lastEndReason: EndReason | null
}

/** 控制器使用的本地化文案；由面板传进来，控制器不碰 i18n。 */
export interface SessionMessages {
  readonly needPersona: string
  readonly needVoice: string
  readonly micDenied: string
  readonly greetingFailed: string
  readonly playbackBlocked: string
  readonly noVoiceNote: string
  readonly ttsFailedNote: string
  readonly nothingHeard: string
}

/** 控制器依赖。 */
export interface VoiceSessionDeps {
  readonly getConfig: () => SessionConfig
  readonly getPersona: () => Persona | null
  readonly capture: PcmCapture
  readonly recognize: (audio: RecordedAudio) => Promise<string>
  readonly reply: (personaId: string, history: readonly ChatTurn[]) => Promise<string>
  readonly synthesize: (persona: Persona, text: string) => Promise<RecordedAudio>
  readonly playback: Playback
  readonly greeting: GreetingCache
  readonly now: () => number
  readonly setTimer: (fn: () => void, ms: number) => number
  readonly clearTimer: (id: number) => void
  readonly messages: SessionMessages
  readonly describeError: (error: unknown) => string
  readonly onSnapshot: (snapshot: SessionSnapshot) => void
  readonly onTurn: (turn: TranscriptTurn) => void
  readonly onEnd: (reason: EndReason) => void
  readonly onAssistantInterrupted?: (sessionId: string) => void
}

/** 会话接口。 */
export interface VoiceSession {
  start(): void
  pause(reason: PauseReason): void
  resume(reason: PauseReason): void
  end(reason: EndReason): void
  dispose(): void
}

/** 会话事件；状态机测试与后续拆分保留这个形状。 */
export type SessionEvent =
  | { type: 'START' }
  | { type: 'MIC_READY' }
  | { type: 'MIC_ERROR'; error: unknown }
  | { type: 'GREETING_OK'; audio: RecordedAudio }
  | { type: 'GREETING_FAILED'; error: unknown }
  | { type: 'PLAYBACK_RESULT'; result: PlaybackResult }
  | { type: 'SPEECH_START'; at: number }
  | { type: 'SPEECH_END'; at: number }
  | { type: 'ASR_OK'; text: string; epoch: number }
  | { type: 'ASR_EMPTY'; epoch: number }
  | { type: 'ASR_ERROR'; error: unknown; epoch: number }
  | { type: 'REPLY_OK'; text: string; epoch: number }
  | { type: 'REPLY_ERROR'; error: unknown; epoch: number }
  | { type: 'TTS_OK'; audio: RecordedAudio; epoch: number }
  | { type: 'TTS_ERROR'; error: unknown; epoch: number }
  | { type: 'ENDPOINT' }
  | { type: 'IDLE_TIMEOUT' }
  | { type: 'MAX_UTTERANCE' }
  | { type: 'PAUSE'; reason: PauseReason }
  | { type: 'RESUME'; reason: PauseReason }
  | { type: 'END'; reason: EndReason }

/** 固定的关闭态快照，面板初始化用。 */
export function closedSnapshot(): SessionSnapshot {
  return {
    phase: 'closed',
    personaId: null,
    sessionId: null,
    idleRemainingMs: null,
    error: null,
    lastEndReason: null,
  }
}

/** 是否允许从这个阶段暂停。 */
function pausable(phase: SessionPhase): boolean {
  return phase === 'greeting' || phase === 'listening' || phase === 'speaking' || phase === 'paused'
}

/** 归一化文本，用于判断 barge-in 是否只是 TTS 自己。 */
function normalizeSpeech(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * 创建会话控制器。
 * @param deps - 采集、播放、Remote 与 UI 回调。
 */
export function createVoiceSession(deps: VoiceSessionDeps): VoiceSession {
  return new VoiceSessionController(deps)
}

class VoiceSessionController implements VoiceSession {
  private readonly deps: VoiceSessionDeps
  private readonly vad = new VadDetector()
  private readonly unsubscribeCapture: () => void

  private phase: SessionPhase = 'closed'
  private sessionId: string | null = null
  private sessionSeq = 0
  private turn = 0
  private turnSeq = 0
  private persona: Persona | null = null
  private error: string | null = null
  private lastEndReason: EndReason | null = null

  private micReady = false
  private greetingDone = false
  private greetingAudio: RecordedAudio | null = null

  private idleDeadline: number | null = null
  private idleTimer: number | null = null
  private idleTick: number | null = null
  private endpointTimer: number | null = null
  private maxTimer: number | null = null
  private guardTimer: number | null = null
  private guardUntil = 0

  private readonly pausedReasons = new Set<PauseReason>()
  private history: ChatTurn[] = []
  private pendingAssistant: { readonly text: string; readonly turn: number } | null = null
  private lastSpokenText = ''
  private bargeGuardTurn: number | null = null
  private utteranceStartAt = 0
  private lastVoiceAt = 0
  private playing: PlaybackHandle | null = null
  private disposed = false

  constructor(deps: VoiceSessionDeps) {
    this.deps = deps
    this.unsubscribeCapture = deps.capture.onFrame((frame) => {
      this.handleFrame(frame)
    })
  }

  start(): void {
    if (this.disposed || this.phase !== 'closed') return
    const persona = this.deps.getPersona()
    if (persona === null) {
      this.error = this.deps.messages.needPersona
      this.emit()
      return
    }
    if (persona.voiceId === '') {
      this.error = this.deps.messages.needVoice
      this.emit()
      return
    }

    this.sessionSeq += 1
    this.sessionId = `voice-${String(this.sessionSeq)}`
    this.persona = persona
    this.phase = 'opening'
    this.error = null
    this.lastEndReason = null
    this.history = []
    this.pendingAssistant = null
    this.lastSpokenText = ''
    this.bargeGuardTurn = null
    this.turn = 0
    this.turnSeq = 0
    this.micReady = false
    this.greetingDone = false
    this.greetingAudio = null
    this.vad.setBargeInMs(this.deps.getConfig().bargeInSpeechMs)
    this.pausedReasons.clear()
    this.clearAllTimers()
    this.vad.reset()
    this.vad.setBargeMode(false)
    this.deps.playback.unlock()
    this.emit()

    const sessionId = this.sessionId
    const greetingText = persona.greeting.trim()
    if (greetingText === '') {
      this.greetingDone = true
    } else {
      const cached = this.deps.greeting.get(persona)
      if (cached !== null) {
        this.greetingAudio = cached
        this.greetingDone = true
      } else {
        void this.deps
          .synthesize(persona, greetingText)
          .then((audio) => {
            if (this.sessionId !== sessionId) return
            this.deps.greeting.put(persona, audio)
            this.greetingAudio = audio
            this.greetingDone = true
            this.prepare()
          })
          .catch(() => {
            if (this.sessionId !== sessionId) return
            this.greetingDone = true
            this.greetingAudio = null
            this.error = this.deps.messages.greetingFailed
            this.prepare()
          })
      }
    }

    void this.deps.capture
      .start()
      .then(() => {
        if (this.sessionId !== sessionId) {
          this.deps.capture.stop()
          return
        }
        this.micReady = true
        this.prepare()
      })
      .catch(() => {
        if (this.sessionId !== sessionId) return
        this.error = this.deps.messages.micDenied
        this.end('micError')
      })
  }

  pause(reason: PauseReason): void {
    if (this.disposed) return
    if (!pausable(this.phase)) return
    this.pausedReasons.add(reason)
    if (this.phase === 'paused') {
      this.emit()
      return
    }
    this.clearAllTimers()
    this.clearGuard()
    this.playing?.stop()
    this.playing = null
    this.deps.capture.stop()
    this.vad.reset()
    this.vad.setBargeMode(false)
    this.phase = 'paused'
    this.emit()
  }

  resume(reason: PauseReason): void {
    if (this.disposed || this.phase !== 'paused') return
    this.pausedReasons.delete(reason)
    if (this.pausedReasons.size > 0) {
      this.emit()
      return
    }
    const sessionId = this.sessionId
    this.phase = 'listening'
    this.error = null
    this.emit()
    void this.deps.capture
      .start()
      .then(() => {
        if (this.sessionId !== sessionId || this.phase !== 'listening') {
          if (this.sessionId !== sessionId) this.deps.capture.stop()
          return
        }
        this.vad.reset()
        this.vad.setBargeMode(false)
        this.armIdle()
      })
      .catch(() => {
        if (this.sessionId !== sessionId) return
        this.error = this.deps.messages.micDenied
        this.end('micError')
      })
  }

  end(reason: EndReason): void {
    if (this.disposed || this.phase === 'closed' || this.phase === 'closing') return
    this.clearAllTimers()
    this.clearGuard()
    this.playing?.stop()
    this.playing = null
    this.deps.capture.endUtterance()
    this.deps.capture.stop()
    this.vad.reset()
    this.vad.setBargeMode(false)

    this.phase = 'closing'
    this.emit()

    this.history = []
    this.pendingAssistant = null
    this.lastSpokenText = ''
    this.bargeGuardTurn = null
    this.deps.onEnd(reason)
    this.sessionId = null
    this.turn = 0
    this.persona = null
    this.lastEndReason = reason
    this.phase = 'closed'
    this.emit()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearAllTimers()
    this.clearGuard()
    this.playing?.stop()
    this.playing = null
    this.deps.capture.endUtterance()
    this.deps.capture.stop()
    this.unsubscribeCapture()
    this.phase = 'closed'
    this.sessionId = null
    this.persona = null
  }

  private prepare(): void {
    if (this.phase !== 'opening' || !this.micReady || !this.greetingDone) return
    if (this.greetingAudio !== null) {
      this.phase = 'greeting'
      this.lastSpokenText = this.persona?.greeting.trim() ?? ''
      this.emit()
      this.play(this.greetingAudio, 'greeting', 0)
      return
    }
    this.phase = 'listening'
    this.vad.reset()
    this.vad.setBargeMode(false)
    this.armIdle()
  }

  private play(audio: RecordedAudio, kind: 'greeting' | 'reply', turn: number): void {
    const sessionId = this.sessionId
    if (sessionId === null) return
    if (this.playing !== null) {
      this.playing.stop()
      this.playing = null
    }
    const handle = this.deps.playback.play(audio)
    this.playing = handle
    this.armGuard()
    void handle.done.then((result) => {
      if (this.playing !== handle) return
      this.playing = null
      this.onPlaybackDone(result, sessionId, turn, kind)
    })
  }

  private onPlaybackDone(
    result: PlaybackResult,
    sessionId: string,
    turn: number,
    kind: 'greeting' | 'reply',
  ): void {
    this.clearGuard()
    this.vad.setBargeMode(false)
    if (this.sessionId !== sessionId || this.turn !== turn) return
    const expected = kind === 'greeting' ? 'greeting' : 'speaking'
    if (this.phase !== expected) return
    if (result.kind === 'error') {
      this.error = this.deps.messages.playbackBlocked
      this.toListening()
      return
    }
    if (result.kind === 'interrupted') {
      this.toListening()
      return
    }
    this.toListening()
  }

  private armGuard(): void {
    this.clearGuard()
    this.vad.setBargeMode(false)
    this.vad.reset()
    const guardUntil = this.deps.now() + this.deps.getConfig().bargeInGuardMs
    this.guardUntil = guardUntil
    this.guardTimer = this.deps.setTimer(() => {
      this.guardTimer = null
      if (this.phase !== 'greeting' && this.phase !== 'speaking') return
      this.vad.reset()
      this.vad.setBargeMode(true)
    }, this.deps.getConfig().bargeInGuardMs)
  }

  private handleFrame(frame: CaptureFrame): void {
    if (this.disposed || this.phase === 'closed' || this.phase === 'closing' || this.phase === 'paused') {
      return
    }
    const event = this.vad.push(frame)
    if (event?.type === 'speech-start') {
      // 起播后的回声保护窗口内，VAD 仍然在跑，但不许触发 barge-in。
      if (
        (this.phase === 'greeting' || this.phase === 'speaking') &&
        frame.at < this.guardUntil
      ) {
        return
      }
      this.onSpeechStart(frame.at)
      return
    }
    if (this.phase === 'capturing' && this.vad.isVoiced(frame.rms)) {
      this.scheduleEndpoint(frame.at)
    }
  }

  private onSpeechStart(at: number): void {
    switch (this.phase) {
      case 'greeting':
        this.playing?.stop()
        this.playing = null
        this.clearGuard()
        this.beginCapture(at, true)
        return
      case 'speaking':
        if (this.sessionId !== null) this.deps.onAssistantInterrupted?.(this.sessionId)
        this.playing?.stop()
        this.playing = null
        this.clearGuard()
        this.beginCapture(at, true)
        return
      case 'opening':
      case 'listening':
      case 'transcribing':
      case 'thinking':
      case 'synthesizing':
        this.playing?.stop()
        this.playing = null
        this.beginCapture(at, false)
        return
      default:
        return
    }
  }

  private beginCapture(at: number, fromPlayback: boolean): void {
    this.clearIdle()
    this.clearEndpoint()
    this.clearMax()
    this.turn += 1
    this.pendingAssistant = null
    this.error = null
    this.utteranceStartAt = Math.max(0, at - 400)
    this.lastVoiceAt = at
    this.bargeGuardTurn = fromPlayback ? this.turn : null
    this.deps.capture.beginUtterance(this.utteranceStartAt)
    this.phase = 'capturing'
    this.maxTimer = this.deps.setTimer(() => {
      this.maxTimer = null
      if (this.phase === 'capturing') this.endpoint()
    }, this.deps.getConfig().maxUtteranceMs)
    this.endpointTimer = this.deps.setTimer(() => {
      this.endpointTimer = null
      if (this.phase === 'capturing') this.endpoint()
    }, this.deps.getConfig().endpointSilenceMs)
    this.emit()
  }

  private scheduleEndpoint(at: number): void {
    this.lastVoiceAt = at
    this.clearEndpoint()
    this.endpointTimer = this.deps.setTimer(() => {
      this.endpointTimer = null
      if (this.phase === 'capturing') this.endpoint()
    }, this.deps.getConfig().endpointSilenceMs)
  }

  private endpoint(): void {
    if (this.phase !== 'capturing') return
    this.clearEndpoint()
    this.clearMax()
    this.deps.capture.endUtterance()
    this.vad.reset()
    this.vad.setBargeMode(false)
    const sessionId = this.sessionId
    const turn = this.turn
    const startAt = this.utteranceStartAt
    const endAt = this.lastVoiceAt + 200
    this.phase = 'transcribing'
    this.emit()
    void this.runAsr(sessionId, turn, startAt, endAt)
  }

  private async runAsr(
    sessionId: string | null,
    turn: number,
    startAt: number,
    endAt: number,
  ): Promise<void> {
    if (sessionId === null) return
    try {
      const audio = await this.deps.capture.slice(startAt, endAt)
      const text = (await this.deps.recognize(audio)).trim()
      if (!this.currentTurn(sessionId, turn, 'transcribing')) return
      if (text === '') {
        this.error = this.deps.messages.nothingHeard
        this.toListening()
        return
      }
      void this.runReply(text, sessionId, turn)
    } catch (error: unknown) {
      if (!this.currentTurn(sessionId, turn, 'transcribing')) return
      this.error = this.deps.describeError(error)
      this.toListening()
    }
  }

  private async runReply(text: string, sessionId: string, turn: number): Promise<void> {
    if (matchLocalEndIntent(text) === 'end') {
      this.end('voice')
      return
    }
    if (this.bargeGuardTurn === turn && isEcho(text, this.lastSpokenText)) {
      this.bargeGuardTurn = null
      this.toListening()
      return
    }
    this.bargeGuardTurn = null
    this.appendTurn({ role: 'user', text }, sessionId)
    const persona = this.persona
    if (persona === null) {
      this.toListening()
      return
    }
    this.phase = 'thinking'
    this.emit()
    try {
      const reply = await this.deps.reply(persona.id, this.history.map((item) => ({ ...item })))
      if (!this.currentTurn(sessionId, turn, 'thinking')) return
      const parsed = parseReplyEnd(reply)
      if (parsed.kind === 'end') {
        this.end('voice')
        return
      }
      if (persona.voiceId === '') {
        this.appendTurn(
          { role: 'assistant', text: parsed.text },
          sessionId,
          this.deps.messages.noVoiceNote,
        )
        this.toListening()
        return
      }
      this.pendingAssistant = { text: parsed.text, turn }
      this.phase = 'synthesizing'
      this.emit()
      const audio = await this.deps.synthesize(persona, parsed.text)
      if (
        !this.currentTurn(sessionId, turn, 'synthesizing') ||
        this.pendingAssistant === null
      ) {
        return
      }
      const pending = this.pendingAssistant
      this.pendingAssistant = null
      this.appendTurn({ role: 'assistant', text: pending.text }, sessionId)
      this.lastSpokenText = pending.text
      this.phase = 'speaking'
      this.emit()
      this.play(audio, 'reply', turn)
    } catch (error: unknown) {
      if (!this.currentTurn(sessionId, turn, this.phase)) return
      if (this.phase === 'synthesizing') {
        const pending = this.pendingAssistant
        this.pendingAssistant = null
        if (pending !== null) {
          this.appendTurn(
            { role: 'assistant', text: pending.text },
            sessionId,
            this.deps.messages.ttsFailedNote,
          )
        }
      }
      this.error = this.deps.describeError(error)
      this.toListening()
    }
  }

  private toListening(): void {
    this.clearEndpoint()
    this.clearMax()
    this.clearGuard()
    this.pendingAssistant = null
    this.phase = 'listening'
    this.vad.reset()
    this.vad.setBargeMode(false)
    this.armIdle()
  }

  private armIdle(): void {
    this.clearIdle()
    if (this.phase !== 'listening') return
    this.idleDeadline = this.deps.now() + this.deps.getConfig().idleTimeoutMs
    this.idleTimer = this.deps.setTimer(() => {
      this.idleTimer = null
      this.idleDeadline = null
      if (this.phase === 'listening') this.end('idle')
    }, this.deps.getConfig().idleTimeoutMs)
    this.idleTick = this.deps.setTimer(() => {
      this.tickIdle()
    }, 1_000)
    this.emit()
  }

  private tickIdle(): void {
    this.idleTick = null
    if (this.phase !== 'listening' || this.idleDeadline === null) return
    this.emit()
    this.idleTick = this.deps.setTimer(() => {
      this.tickIdle()
    }, 1_000)
  }

  private appendTurn(turn: ChatTurn, sessionId: string, note?: string): void {
    this.turnSeq += 1
    this.history.push({ role: turn.role, text: turn.text })
    this.deps.onTurn({
      id: `${sessionId}-${String(this.turnSeq)}`,
      sessionId,
      role: turn.role,
      text: turn.text,
      ...(note === undefined ? {} : { note }),
    })
  }

  private currentTurn(sessionId: string, turn: number, phase: SessionPhase): boolean {
    return this.sessionId === sessionId && this.turn === turn && this.phase === phase
  }

  private clearEndpoint(): void {
    if (this.endpointTimer !== null) {
      this.deps.clearTimer(this.endpointTimer)
      this.endpointTimer = null
    }
  }

  private clearMax(): void {
    if (this.maxTimer !== null) {
      this.deps.clearTimer(this.maxTimer)
      this.maxTimer = null
    }
  }

  private clearIdle(): void {
    if (this.idleTimer !== null) {
      this.deps.clearTimer(this.idleTimer)
      this.idleTimer = null
    }
    if (this.idleTick !== null) {
      this.deps.clearTimer(this.idleTick)
      this.idleTick = null
    }
    this.idleDeadline = null
  }

  private clearGuard(): void {
    this.guardUntil = 0
    if (this.guardTimer !== null) {
      this.deps.clearTimer(this.guardTimer)
      this.guardTimer = null
    }
  }

  private clearAllTimers(): void {
    this.clearEndpoint()
    this.clearMax()
    this.clearIdle()
  }

  private emit(): void {
    this.deps.onSnapshot({
      phase: this.phase,
      personaId: this.persona?.id ?? null,
      sessionId: this.sessionId,
      idleRemainingMs:
        this.phase === 'listening' && this.idleDeadline !== null
          ? Math.max(0, Math.ceil(this.idleDeadline - this.deps.now()))
          : null,
      error: this.error,
      lastEndReason: this.lastEndReason,
    })
  }
}

/** barge-in 后的 ASR 如果只是刚播过的 TTS，按自触发丢弃。 */
function isEcho(text: string, spoken: string): boolean {
  const left = normalizeSpeech(text)
  const right = normalizeSpeech(spoken)
  if (left.length < 2 || right.length < 2) return false
  return left === right || left.includes(right) || right.includes(left)
}
