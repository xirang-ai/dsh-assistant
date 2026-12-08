/**
 * 连续 PCM 采集、20ms 帧、环形缓冲与按句切片。
 *
 * AudioWorklet 优先；CSP 不允许 `addModule` 时退回 ScriptProcessor。两者都
 * 只把 Float32 块送到主线程，RMS、VAD 和切片都在主线程做。
 *
 * 麦克风打开一次后持续采集；`beginUtterance` 把最近 500ms 预录一起收进
 * 当前句，`slice` 在端点后统一重采样成 16k WAV。
 *
 * @module
 */
import { getMicrophone, holdMicrophone, scheduleMicrophoneRelease } from './mic.ts'
import type { CaptureFrame, PcmCapture, RecordedAudio } from './types.ts'
import { FRAME_MS } from './vad.ts'
import { TARGET_RATE, toWav } from './wav.ts'

/** 环形缓冲保留时长。 */
const RING_MS = 5_000
/** 开口前额外保留的预录。 */
const PREROLL_MS = 500
/** 单句最多保留 180 秒，和会话配置的安全上限一致。 */
const UTTERANCE_LIMIT_MS = 180_000

interface BufferedFrame {
  readonly at: number
  readonly samples: Float32Array
}

const WORKLET_SOURCE = `
class AssistantCaptureProcessor extends AudioWorkletProcessor {
  process(inputs, outputs) {
    const input = inputs[0]
    const output = outputs[0]
    if (input && input[0]) this.port.postMessage(input[0].slice(0))
    if (output && output[0]) output[0].fill(0)
    return true
  }
}
registerProcessor('assistant-capture', AssistantCaptureProcessor)
`

/**
 * 浏览器采集实现。
 */
export class PcmCaptureImpl implements PcmCapture {
  private context: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private worklet: AudioWorkletNode | null = null
  private script: ScriptProcessorNode | null = null
  private sink: GainNode | null = null
  private readonly listeners = new Set<(frame: CaptureFrame) => void>()
  private readonly ring: BufferedFrame[] = []
  private utterance: BufferedFrame[] = []
  private utteranceActive = false
  private pending = new Float32Array(0)
  private frameSize = 320
  private framesSeen = 0
  private nonZeroSeen = false
  private zeroCheck: number | null = null
  private lastLevel = 0
  private running = false

  async start(): Promise<void> {
    if (this.running) return
    const stream = await getMicrophone()
    holdMicrophone()
    // 跟随设备采样率。强制 16k 在部分浏览器/蓝牙设备上会让麦克风静音；
    // 重采样已经在 toWav 里做。
    const context = new AudioContext()
    this.context = context
    if (context.state === 'suspended') await context.resume()
    this.frameSize = Math.max(1, Math.round((context.sampleRate * FRAME_MS) / 1_000))
    const source = context.createMediaStreamSource(stream)
    this.source = source
    const sink = context.createGain()
    sink.gain.value = 0
    sink.connect(context.destination)
    this.sink = sink

    this.framesSeen = 0
    this.nonZeroSeen = false
    const workletReady = await this.attachWorklet(context, source, sink)
    if (!workletReady) this.attachScript(context, source, sink)
    let gotFrame = await this.waitForFrame(1_000)
    if (!gotFrame && this.worklet !== null) {
      // Safari 等环境下 AudioWorklet 可能注册成功却收不到输入；退回
      // ScriptProcessor 再试一次。
      this.detachWorklet()
      this.attachScript(context, source, sink)
      gotFrame = await this.waitForFrame(1_500)
    }
    if (!gotFrame) {
      this.stop()
      throw new Error('assistant: microphone produced no audio frames')
    }
    this.running = true
    if (this.worklet !== null) {
      // 个别浏览器里 AudioWorklet 会持续送全零帧；如果两秒内没有出现过
      // 非零采样，切到 ScriptProcessor 再试一次。
      this.zeroCheck = window.setTimeout(() => {
        this.zeroCheck = null
        if (!this.running || this.worklet === null || this.nonZeroSeen) return
        if (this.context !== context || this.source !== source) return
        this.detachWorklet()
        this.attachScript(context, source, sink)
      }, 2_000)
    }
  }

  stop(): void {
    if (!this.running && this.context === null) return
    this.running = false
    if (this.zeroCheck !== null) {
      window.clearTimeout(this.zeroCheck)
      this.zeroCheck = null
    }
    this.detachWorklet()
    this.detachScript()
    this.source?.disconnect()
    this.source = null
    this.sink?.disconnect()
    this.sink = null
    const context = this.context
    this.context = null
    if (context !== null) void context.close()
    this.utteranceActive = false
    this.utterance = []
    this.ring.length = 0
    this.pending = new Float32Array(0)
    this.framesSeen = 0
    this.nonZeroSeen = false
    this.lastLevel = 0
    scheduleMicrophoneRelease()
  }

  onFrame(listener: (frame: CaptureFrame) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  beginUtterance(at: number): void {
    this.utterance = []
    const cutoff = at - PREROLL_MS
    for (const frame of this.ring) {
      if (frame.at >= cutoff) this.utterance.push(frame)
    }
    this.utteranceActive = true
  }

  endUtterance(): void {
    this.utteranceActive = false
  }

  async slice(startAt: number, endAt: number): Promise<RecordedAudio> {
    const sourceFrames = this.utterance.length > 0 ? this.utterance : this.ring
    const selected = sourceFrames.filter((frame) => frame.at >= startAt && frame.at <= endAt)
    let total = 0
    for (const frame of selected) total += frame.samples.length
    const merged = new Float32Array(total)
    let offset = 0
    for (const frame of selected) {
      merged.set(frame.samples, offset)
      offset += frame.samples.length
    }
    return toWav(merged, this.context?.sampleRate ?? TARGET_RATE)
  }

  level(): number {
    return this.lastLevel
  }

  private attachWorklet(
    context: AudioContext,
    source: MediaStreamAudioSourceNode,
    sink: GainNode,
  ): Promise<boolean> {
    if (typeof AudioWorkletNode === 'undefined' || context.audioWorklet === undefined) {
      return Promise.resolve(false)
    }
    const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }))
    return context.audioWorklet
      .addModule(url)
      .then(() => {
        const node = new AudioWorkletNode(context, 'assistant-capture')
        node.port.onmessage = (event: MessageEvent<Float32Array>) => {
          this.pushSamples(event.data)
        }
        source.connect(node)
        node.connect(sink)
        this.worklet = node
        return true
      })
      .catch(() => false)
      .finally(() => {
        URL.revokeObjectURL(url)
      })
  }

  private attachScript(
    context: AudioContext,
    source: MediaStreamAudioSourceNode,
    sink: GainNode,
  ): void {
    const processor = context.createScriptProcessor(4_096, 1, 1)
    processor.onaudioprocess = (event) => {
      this.pushSamples(new Float32Array(event.inputBuffer.getChannelData(0)))
    }
    source.connect(processor)
    processor.connect(sink)
    this.script = processor
  }

  private detachWorklet(): void {
    if (this.worklet === null) return
    this.worklet.port.onmessage = null
    this.source?.disconnect(this.worklet)
    this.worklet.disconnect()
    this.worklet = null
  }

  private detachScript(): void {
    if (this.script === null) return
    this.script.onaudioprocess = null
    this.source?.disconnect(this.script)
    this.script.disconnect()
    this.script = null
  }

  private async waitForFrame(timeoutMs: number): Promise<boolean> {
    const deadline = performance.now() + timeoutMs
    while (performance.now() < deadline) {
      if (this.framesSeen > 0) return true
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 25)
      })
    }
    return this.framesSeen > 0
  }

  private pushSamples(samples: Float32Array): void {
    const merged = new Float32Array(this.pending.length + samples.length)
    merged.set(this.pending, 0)
    merged.set(samples, this.pending.length)
    this.pending = merged
    while (this.pending.length >= this.frameSize) {
      const frame = this.pending.slice(0, this.frameSize)
      this.pending = this.pending.slice(this.frameSize)
      this.record(frame)
    }
  }

  private record(samples: Float32Array): void {
    const at = performance.now()
    let sum = 0
    for (let index = 0; index < samples.length; index += 1) {
      const value = samples[index] ?? 0
      sum += value * value
    }
    const rms = Math.sqrt(sum / Math.max(1, samples.length))
    if (rms > 0.0001) this.nonZeroSeen = true
    const frame: BufferedFrame = { at, samples }
    this.framesSeen += 1
    this.ring.push(frame)
    const ringLimit = Math.ceil(RING_MS / FRAME_MS)
    while (this.ring.length > ringLimit) this.ring.shift()
    if (this.utteranceActive) {
      this.utterance.push(frame)
      const limit = Math.ceil(UTTERANCE_LIMIT_MS / FRAME_MS)
      while (this.utterance.length > limit) this.utterance.shift()
    }
    this.lastLevel = Math.min(1, rms * 8)
    if (!this.running) return
    for (const listener of this.listeners) listener({ at, rms })
  }
}
