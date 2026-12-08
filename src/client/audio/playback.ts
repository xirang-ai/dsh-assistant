/**
 * 可中断播放：`done` 在播完、被停、出错三种情况下都会 resolve。
 *
 * 复用同一个 AudioContext，并在用户手势里 `unlock()`；这样异步 TTS 返回后
 * 不会被自动播放策略拦住。停止时先做很短的淡出，避免爆音。
 *
 * @module
 */
import type { Playback, PlaybackHandle, PlaybackResult, RecordedAudio } from './types.ts'
import { attachWaveAnalyser } from '../waveform.tsx'

interface ActivePlayback {
  readonly element: HTMLAudioElement
  readonly source: MediaElementAudioSourceNode
  readonly analyser: AnalyserNode
  readonly gain: GainNode
  readonly finish: (result: PlaybackResult) => void
}

/** 浏览器播放器。 */
export class BrowserPlayback implements Playback {
  private context: AudioContext | null = null
  private active: ActivePlayback | null = null

  unlock(): void {
    if (this.context === null) this.context = new AudioContext()
    if (this.context.state === 'suspended') void this.context.resume()
  }

  play(audio: RecordedAudio): PlaybackHandle {
    this.stop()
    const context = this.context ?? new AudioContext()
    this.context = context
    if (context.state === 'suspended') void context.resume()

    const element = new Audio(`data:${audio.mimeType};base64,${audio.base64}`)
    const source = context.createMediaElementSource(element)
    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    const gain = context.createGain()
    source.connect(analyser)
    analyser.connect(gain)
    gain.connect(context.destination)
    attachWaveAnalyser(analyser)

    let settled = false
    let resolveDone: (result: PlaybackResult) => void = () => undefined
    const done = new Promise<PlaybackResult>((resolve) => {
      resolveDone = resolve
    })

    const finish = (result: PlaybackResult): void => {
      if (settled) return
      settled = true
      element.onended = null
      element.onerror = null
      try {
        source.disconnect()
        analyser.disconnect()
        gain.disconnect()
      } catch {
        // 已经断开时忽略。
      }
      if (this.active?.element === element) {
        this.active = null
        attachWaveAnalyser(null)
      }
      resolveDone(result)
    }

    this.active = { element, source, analyser, gain, finish }
    element.onended = () => {
      finish({ kind: 'ended' })
    }
    element.onerror = () => {
      finish({ kind: 'error', error: new Error('assistant: audio playback failed') })
    }
    void element.play().catch((error: unknown) => {
      finish({ kind: 'error', error })
    })

    return {
      done,
      stop: () => {
        this.stop()
      },
    }
  }

  stop(): void {
    const active = this.active
    if (active === null) return
    this.active = null
    const context = this.context
    if (context !== null) {
      const now = context.currentTime
      active.gain.gain.cancelScheduledValues(now)
      active.gain.gain.setValueAtTime(active.gain.gain.value, now)
      active.gain.gain.linearRampToValueAtTime(0, now + 0.06)
    }
    active.element.pause()
    active.element.src = ''
    attachWaveAnalyser(null)
    active.finish({ kind: 'interrupted' })
  }
}
