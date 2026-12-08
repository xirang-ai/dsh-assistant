/**
 * 音频层对会话控制器暴露的纯契约。
 *
 * 这里只放类型，不碰浏览器 API；控制器因此可以在 Node 测试里用假采集、
 * 假播放驱动。
 *
 * @module
 */

/** 一段录好的音频。 */
export interface RecordedAudio {
  /** 不含 `data:` 前缀的 base64。 */
  readonly base64: string
  readonly mimeType: string
}

/** 20ms 一帧的响度样本。 */
export interface CaptureFrame {
  /** `performance.now()` 时间戳。 */
  readonly at: number
  /** 这一帧的 RMS，0..1。 */
  readonly rms: number
}

/** 连续采集与切片。 */
export interface PcmCapture {
  /** 打开麦克风并开始采集。 */
  start(): Promise<void>
  /** 停止采集并释放音频图；麦克风流按空闲策略处理。 */
  stop(): void
  /** 订阅 20ms 帧；返回取消订阅函数。 */
  onFrame(listener: (frame: CaptureFrame) => void): () => void
  /**
   * 标记一句话的开始。
   * @param at - 检测到语音的时间；此前约 500ms 会作为预录一并保留。
   */
  beginUtterance(at: number): void
  /** 标记这句话结束；之后的帧不再进入这一句。 */
  endUtterance(): void
  /** 从已标记的这句话里取 [startAt, endAt) 的 16k 单声道 WAV。 */
  slice(startAt: number, endAt: number): Promise<RecordedAudio>
  /** 0..1，给界面电平环用；不走 React state。 */
  level(): number
}

/** 播放结果；三种情况都必须 resolve，控制器才能可靠地进入下一步。 */
export type PlaybackResult =
  | { readonly kind: 'ended' }
  | { readonly kind: 'interrupted' }
  | { readonly kind: 'error'; readonly error: unknown }

/** 一次播放的句柄。 */
export interface PlaybackHandle {
  readonly done: Promise<PlaybackResult>
  /** 主动停止；`done` 立即以 `interrupted` resolve。 */
  stop(): void
}

/** 可中断播放器。 */
export interface Playback {
  /** 在用户手势里同步创建/恢复 AudioContext，避免异步 TTS 返回后被自动播放策略拦。 */
  unlock(): void
  /** 播一段音频；开始前会停掉上一段。 */
  play(audio: RecordedAudio): PlaybackHandle
  /** 停掉当前播放。 */
  stop(): void
}
