/**
 * 采样率转换与 PCM16 WAV 编码（纯函数）。
 *
 * 识别桥只收 16kHz 单声道 PCM16 WAV；采集侧可能跑在 16k、44.1k 或 48k，
 * 所以切片后统一在这里重采样。纯函数便于单测，不依赖浏览器。
 *
 * @module
 */
import type { RecordedAudio } from './types.ts'

/** 识别链路的目标采样率。 */
export const TARGET_RATE = 16_000

/** 把 PCM 采样编码成 RIFF/WAVE，单声道、16 位小端。 */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const writeText = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index))
    }
  }
  writeText(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  writeText(8, 'WAVE')
  writeText(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeText(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  let offset = 44
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0))
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
    offset += 2
  }
  return bytes
}

/** 线性插值重采样；采样率相同则返回副本。 */
export function resampleLinear(
  samples: Float32Array,
  sourceRate: number,
  targetRate = TARGET_RATE,
): Float32Array {
  if (sourceRate === targetRate) return samples.slice()
  if (samples.length === 0 || sourceRate <= 0 || targetRate <= 0) return new Float32Array(0)
  const ratio = sourceRate / targetRate
  const length = Math.max(1, Math.round(samples.length / ratio))
  const output = new Float32Array(length)
  const last = samples.length - 1
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio
    const left = Math.min(last, Math.floor(position))
    const right = Math.min(last, left + 1)
    const fraction = position - left
    const from = samples[left] ?? 0
    const to = samples[right] ?? from
    output[index] = from + (to - from) * fraction
  }
  return output
}

/** 大数组分块转 base64，避免 `String.fromCharCode(...slice)` 爆调用栈。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    const slice = bytes.subarray(offset, offset + chunk)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

/** 任意采样率的 PCM 转识别链路要的 16k WAV。 */
export function toWav(
  samples: Float32Array,
  sourceRate: number,
  targetRate = TARGET_RATE,
): RecordedAudio {
  const resampled = resampleLinear(samples, sourceRate, targetRate)
  const wav = encodeWav(resampled, targetRate)
  return { base64: bytesToBase64(wav), mimeType: 'audio/wav' }
}
