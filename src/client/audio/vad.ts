/**
 * 极简 VAD：RMS + 自适应噪声底 + 双阈值滞回。
 *
 * 不引入模型；只回答「这句话什么时候开始/结束」。端点等待 3 秒由控制器
 * 另算，所以 VAD 的 `speech-end` 只表示「声音落下」，不是「这句话结束」。
 *
 * @module
 */
import type { CaptureFrame } from './types.ts'

/** 帧长；采集层固定按 20ms 切。 */
export const FRAME_MS = 20

/** VAD 调参。绝对阈值先放内部常量，不在 Config 里暴露。 */
export interface VadConfig {
  /** 进入语音态的绝对 RMS 下限。 */
  readonly speechRms: number
  /** 退出语音态的绝对 RMS 上限。 */
  readonly silenceRms: number
  /** 连续多少帧超过 speechRms 才算开口。 */
  readonly speechFrames: number
  /** 播放中要连续有声多久才打断。 */
  readonly bargeInMs: number
}

/** 默认值；噪声底会在此之上自适应抬高。 */
export const DEFAULT_VAD_CONFIG: VadConfig = {
  speechRms: 0.012,
  silenceRms: 0.006,
  speechFrames: 3,
  bargeInMs: 300,
}

/** VAD 事件。 */
export type VadEvent =
  | { readonly type: 'speech-start'; readonly at: number }
  | { readonly type: 'speech-end'; readonly at: number }

/** 有状态的检测器；每次开口前由控制器 `reset()`。 */
export class VadDetector {
  private config: VadConfig
  private speaking = false
  private above = 0
  private below = 0
  private noise = 0
  private barge = false
  private lastVoiceAt: number | null = null

  constructor(config: VadConfig = DEFAULT_VAD_CONFIG) {
    this.config = config
  }

  /** 覆盖 barge-in 连续时长；配置异步加载后调用。 */
  setBargeInMs(ms: number): void {
    if (this.config.bargeInMs === ms) return
    this.config = { ...this.config, bargeInMs: ms }
    this.above = 0
  }

  /** 播放中把「开口」的门槛换成 barge-in 连续时长。 */
  setBargeMode(active: boolean): void {
    if (this.barge === active) return
    this.barge = active
    this.above = 0
    this.below = 0
  }

  /** 清掉一句话的检测状态；噪声底保留。 */
  reset(): void {
    this.speaking = false
    this.above = 0
    this.below = 0
    this.lastVoiceAt = null
  }

  /** 当前帧是否算「有声音」；用于端点计时。 */
  isVoiced(rms: number): boolean {
    return rms >= this.speechThreshold()
  }

  /** 最近一次有声音的帧时间。 */
  get lastSpeechAt(): number | null {
    return this.lastVoiceAt
  }

  /** 当前噪声底，测试可读。 */
  get noiseFloor(): number {
    return this.noise
  }

  /**
   * 喂一帧。
   * @returns 刚好跨过阈值时返回事件，否则 null。
   */
  push(frame: CaptureFrame): VadEvent | null {
    const loud = frame.rms >= this.speechThreshold()
    const quiet = frame.rms < this.silenceThreshold()

    if (!this.speaking) {
      if (!loud) {
        this.noise = this.noise * 0.95 + frame.rms * 0.05
        this.above = 0
        return null
      }
      this.above += 1
      const needed = this.barge
        ? Math.max(1, Math.ceil(this.config.bargeInMs / FRAME_MS))
        : Math.max(1, this.config.speechFrames)
      if (this.above < needed) return null
      this.speaking = true
      this.above = 0
      this.below = 0
      this.lastVoiceAt = frame.at
      return { type: 'speech-start', at: frame.at }
    }

    if (loud) {
      this.lastVoiceAt = frame.at
      this.below = 0
      return null
    }
    if (quiet) {
      this.below += 1
      if (this.below >= 5) {
        this.speaking = false
        this.below = 0
        return { type: 'speech-end', at: frame.at }
      }
    }
    return null
  }

  private speechThreshold(): number {
    return Math.max(this.config.speechRms, this.noise * 2.2)
  }

  private silenceThreshold(): number {
    return Math.max(this.config.silenceRms, this.noise * 1.4)
  }
}
