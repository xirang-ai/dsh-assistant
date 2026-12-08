/**
 * 参考音频的校验、测量与落盘。
 *
 * 只接受 WAV：Cosy Voice 的 zero-shot / cross-lingual 示例与官方 `load_wav`
 * 都以 16 kHz WAV 为主，插件在没有解码器的前提下也能从 RIFF 头如实算出
 * 时长、采样率与声道数。其他格式会被明确拒绝，而不是存进去再报错。
 *
 * @module
 */
import { createHash, randomBytes } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'

import { AssistantError } from '../errors.ts'
import type { VoiceAudioInfo, VoiceAudioUpload } from './types.ts'

/** 音色音频子目录名。 */
export const VOICE_AUDIO_DIR = 'voices'

/** WAV 头解析结果。 */
export interface ParsedWav {
  readonly sampleRate: number
  readonly channels: number
  readonly durationMs: number
}

/** 解码并校验后的上传内容。 */
export interface DecodedVoiceAudio {
  readonly bytes: Buffer
  readonly info: VoiceAudioInfo
}

/** 音色音频目录。 */
export function voiceAudioDir(dataDir: string): string {
  return join(dataDir, VOICE_AUDIO_DIR)
}

/** 创建音色音频目录（仅本用户可读写）。 */
export function ensureVoiceAudioDir(dataDir: string): string {
  const dir = voiceAudioDir(dataDir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

/** 生成一个本地音色 id。 */
export function newVoiceId(): string {
  return randomBytes(12).toString('hex')
}

/** 计算字节的 SHA-256。 */
export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** 判断一段字节是否已经是完整的 RIFF/WAVE 文件。 */
export function isRiffWav(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return (
    String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)) ===
      'RIFF' &&
    String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11)) ===
      'WAVE'
  )
}

/**
 * 给裸 PCM 加 44 字节 WAV 头。
 *
 * 官方 CosyVoice FastAPI 返回的是 int16 小端单声道裸流，不带 RIFF 头；
 * 浏览器 `<audio>` 需要一个完整容器，所以宿主要补头。已经是 WAV 的响应
 * 原样返回。
 * @param bytes - 裸 PCM 或完整 WAV。
 * @param sampleRate - 采样率（Hz）。
 */
export function ensureWav(bytes: Uint8Array, sampleRate = 24_000): Buffer {
  if (isRiffWav(bytes)) return Buffer.from(bytes)
  const rate = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? Math.round(sampleRate) : 24_000
  const dataSize = bytes.byteLength - (bytes.byteLength % 2)
  const output = Buffer.alloc(44 + dataSize)
  output.write('RIFF', 0, 'ascii')
  output.writeUInt32LE(36 + dataSize, 4)
  output.write('WAVE', 8, 'ascii')
  output.write('fmt ', 12, 'ascii')
  output.writeUInt32LE(16, 16)
  output.writeUInt16LE(1, 20)
  output.writeUInt16LE(1, 22)
  output.writeUInt32LE(rate, 24)
  output.writeUInt32LE(rate * 2, 28)
  output.writeUInt16LE(2, 32)
  output.writeUInt16LE(16, 34)
  output.write('data', 36, 'ascii')
  output.writeUInt32LE(dataSize, 40)
  output.set(bytes.subarray(0, dataSize), 44)
  return output
}

/**
 * 解析 WAV 头。
 * @param bytes - 完整文件字节。
 * @throws {AssistantError} 不是本插件能测量的 PCM/浮点 WAV 时抛出。
 */
export function parseWav(bytes: Uint8Array): ParsedWav {
  if (bytes.byteLength < 44) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'audio file is too short to be a WAV')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ascii = (offset: number, length: number): string => {
    let text = ''
    for (let index = 0; index < length; index += 1) {
      text += String.fromCharCode(view.getUint8(offset + index))
    }
    return text
  }
  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'audio file is not a RIFF/WAVE file')
  }

  let sampleRate = 0
  let channels = 0
  let byteRate = 0
  let dataBytes = -1
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(offset, 4)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (body + size > bytes.byteLength) {
      // 截断的文件：data 块可能是最后一个，按实际剩余字节算；其他块直接拒绝。
      if (id !== 'data') {
        throw new AssistantError('ASSISTANT_INVALID_INPUT', `WAV chunk ${id} is truncated`)
      }
    }
    if (id === 'fmt ' && size >= 16) {
      channels = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      byteRate = view.getUint32(body + 8, true)
    } else if (id === 'data') {
      dataBytes = Math.min(size, bytes.byteLength - body)
      if (sampleRate > 0 && byteRate > 0) break
    }
    offset = body + size + (size % 2)
  }

  if (sampleRate <= 0 || channels <= 0 || byteRate <= 0 || dataBytes < 0) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'WAV file is missing a usable fmt or data chunk')
  }
  if (sampleRate < 1_000 || sampleRate > 384_000) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', `unsupported WAV sample rate ${sampleRate}`)
  }
  if (channels > 8) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', `unsupported WAV channel count ${channels}`)
  }

  return {
    sampleRate,
    channels,
    durationMs: Math.max(0, Math.round((dataBytes / byteRate) * 1_000)),
  }
}

/** 取一个只用于展示的文件名，去掉路径与控制字符。 */
export function displayFileName(raw: string): string {
  const name = [...basename(raw)]
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0
      return code >= 32 && code !== 127
    })
    .join('')
    .trim()
  return name === '' ? 'audio.wav' : name.slice(0, 200)
}

/**
 * 解码浏览器上传的 base64，校验大小与 WAV 头。
 * @param upload - 文件名与 base64。
 * @param maxBytes - 单文件上限。
 */
export function decodeVoiceUpload(upload: VoiceAudioUpload, maxBytes: number): DecodedVoiceAudio {
  const encoded = upload.base64.trim()
  if (encoded === '' || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'audio payload is not valid base64')
  }
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.byteLength === 0) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'audio file is empty')
  }
  if (bytes.byteLength > maxBytes) {
    throw new AssistantError(
      'ASSISTANT_INVALID_INPUT',
      `audio file is ${bytes.byteLength} bytes, above the ${maxBytes} byte limit`,
    )
  }
  const parsed = parseWav(bytes)
  return {
    bytes,
    info: {
      fileName: displayFileName(upload.fileName),
      format: 'wav',
      bytes: bytes.byteLength,
      durationMs: parsed.durationMs,
      sampleRate: parsed.sampleRate,
      sha256: sha256(bytes),
    },
  }
}

/** 云端复刻允许的 MIME 与扩展名映射。 */
const CLOUD_AUDIO_MIME: Readonly<Record<string, string>> = {
  'audio/wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/mpeg': 'audio/mpeg',
  'audio/mp3': 'audio/mpeg',
  'audio/mp4': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
}

/** 按文件头识别云端复刻支持的三种音频格式。 */
export function detectAudioMime(bytes: Uint8Array): string | null {
  if (isRiffWav(bytes)) return 'audio/wav'
  // MP3：ID3 标签或裸帧同步字（11 位全 1）。
  if (bytes.byteLength >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return 'audio/mpeg'
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) {
    return 'audio/mpeg'
  }
  // M4A/MP4：第 4–7 字节是 'ftyp'。
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return 'audio/mp4'
  }
  return null
}

/**
 * 解码云端复刻上传：只校验 base64、大小与容器头，不强制 WAV。
 *
 * 阿里云复刻接受 WAV / MP3 / M4A；本地音色仍走 `decodeVoiceUpload` 的严格
 * WAV 解析。WAV 顺便做一次时长校验（5–60 秒），其他格式交给平台。
 * @param upload - 文件名、可选 MIME 与 base64。
 * @param maxBytes - 单文件上限。
 */
export function decodeCloudUpload(
  upload: VoiceAudioUpload,
  maxBytes: number,
): { readonly bytes: Buffer; readonly mimeType: string } {
  const encoded = upload.base64.trim()
  if (encoded === '' || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', '音频内容的 base64 不合法。')
  }
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.byteLength === 0) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', '音频文件是空的。')
  }
  if (bytes.byteLength > maxBytes) {
    throw new AssistantError(
      'ASSISTANT_INVALID_INPUT',
      `音频文件 ${bytes.byteLength} 字节，超过 ${maxBytes} 字节上限。`,
    )
  }
  const declared = CLOUD_AUDIO_MIME[(upload.mimeType ?? '').toLowerCase()] ?? null
  const detected = detectAudioMime(bytes)
  const mimeType = detected ?? declared
  if (mimeType === null) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', '只支持 WAV、MP3 或 M4A 音频。')
  }
  if (mimeType === 'audio/wav') {
    try {
      const parsed = parseWav(bytes)
      const seconds = parsed.durationMs / 1000
      if (seconds < 5) {
        throw new AssistantError('ASSISTANT_INVALID_INPUT', '参考音频至少需要 5 秒。')
      }
      if (seconds > 60) {
        throw new AssistantError('ASSISTANT_INVALID_INPUT', '参考音频不能超过 60 秒。')
      }
    } catch (error) {
      if (error instanceof AssistantError && /参考音频/.test(error.message)) throw error
      // 头部无法算出时长时仍交给平台判断，避免把可用的 WAV 拦在本地。
    }
  }
  return { bytes, mimeType }
}

/** 把音频原子写入 `voices/<id>.wav`，返回相对文件名。 */
export function writeVoiceAudio(dataDir: string, id: string, bytes: Uint8Array): string {
  const dir = ensureVoiceAudioDir(dataDir)
  const fileName = `${id}.wav`
  const finalPath = join(dir, fileName)
  const temporary = `${finalPath}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(temporary, bytes, { mode: 0o600 })
  renameSync(temporary, finalPath)
  return fileName
}

/** 读取音频；文件不存在时返回 null。 */
export function readVoiceAudio(dataDir: string, fileName: string): Buffer | null {
  try {
    return readFileSync(join(voiceAudioDir(dataDir), fileName))
  } catch {
    return null
  }
}

/** 音频文件是否存在。 */
export function voiceAudioExists(dataDir: string, fileName: string): boolean {
  try {
    return statSync(join(voiceAudioDir(dataDir), fileName)).isFile()
  } catch {
    return false
  }
}

/** 删除音频；文件已经不在时视为成功。 */
export function removeVoiceAudio(dataDir: string, fileName: string): void {
  try {
    rmSync(join(voiceAudioDir(dataDir), fileName), { force: true })
  } catch (error) {
    throw new AssistantError(
      'ASSISTANT_INTERNAL',
      `failed to remove voice audio ${fileName}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** 目录里所有音频的字节数。 */
export function totalAudioBytes(dataDir: string): number {
  let total = 0
  try {
    for (const entry of readdirSync(voiceAudioDir(dataDir), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.wav')) continue
      try {
        total += statSync(join(voiceAudioDir(dataDir), entry.name)).size
      } catch {
        // 统计期间被删掉的文件不计入。
      }
    }
  } catch {
    return 0
  }
  return total
}
