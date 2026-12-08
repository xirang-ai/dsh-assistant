/**
 * 本地音色库（`assistant_voices`）的读写。
 *
 * 音频文件与记录分开存放：记录里的 `audio_file` 只是 `voices/` 下的文件名。
 * 删除时先删文件、再删记录——文件删不掉就保留记录，避免出现「列表里没有、
 * 磁盘上还留着」的孤儿文件。
 *
 * @module
 */
import type { AssistantDatabase } from '../store/db.ts'
import { withTransaction } from '../store/transaction.ts'
import {
  ensureVoiceAudioDir,
  newVoiceId,
  readVoiceAudio,
  removeVoiceAudio,
  totalAudioBytes,
  voiceAudioExists,
  writeVoiceAudio,
} from './audio.ts'
import type {
  LocalVoiceUpdatePayload,
  VoiceAudioInfo,
  VoiceBinding,
  VoiceSynthesisMode,
} from './types.ts'

/** 一条本地音色记录。 */
export interface LocalVoiceRecord {
  readonly id: string
  readonly name: string
  readonly mode: VoiceSynthesisMode
  readonly promptText: string
  readonly description: string
  readonly tags: readonly string[]
  readonly language: string
  readonly source: 'upload' | 'builtin'
  readonly binding: VoiceBinding
  readonly audio: VoiceAudioInfo
  readonly audioFile: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly lastUsedAt: string | null
}

/** 新建记录所需的已解码内容。 */
export interface LocalVoiceInsert {
  readonly name: string
  readonly mode: VoiceSynthesisMode
  readonly promptText: string
  readonly description: string
  readonly tags: readonly string[]
  readonly language: string
  readonly source: 'upload' | 'builtin'
  readonly binding: VoiceBinding
  readonly audio: VoiceAudioInfo
  readonly bytes: Uint8Array
}

type Row = Record<string, unknown>

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function integer(value: unknown): number {
  return typeof value === 'number' ? value : Number(value ?? 0)
}

function parseTags(raw: string): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((tag): tag is string => typeof tag === 'string')
  } catch {
    return []
  }
}

function toRecord(row: Row): LocalVoiceRecord {
  return {
    id: text(row['id']),
    name: text(row['name']),
    mode: row['mode'] === 'cross_lingual' ? 'cross_lingual' : 'zero_shot',
    promptText: text(row['prompt_text']),
    description: text(row['description']),
    tags: parseTags(text(row['tags'])),
    language: text(row['language']),
    source: row['source'] === 'builtin' ? 'builtin' : 'upload',
    binding: {
      address: text(row['service_address']),
      port: integer(row['service_port']),
    },
    audio: {
      fileName: text(row['audio_original_name']),
      format: 'wav',
      bytes: integer(row['audio_bytes']),
      durationMs: integer(row['audio_duration_ms']),
      sampleRate: integer(row['audio_sample_rate']),
      sha256: text(row['audio_sha256']),
    },
    audioFile: text(row['audio_file']),
    createdAt: text(row['created_at']),
    updatedAt: text(row['updated_at']),
    lastUsedAt: typeof row['last_used_at'] === 'string' ? row['last_used_at'] : null,
  }
}

/** 本地音色库。 */
export class LocalVoiceStore {
  readonly database: AssistantDatabase
  readonly dataDir: string

  constructor(database: AssistantDatabase, dataDir: string) {
    this.database = database
    this.dataDir = dataDir
    ensureVoiceAudioDir(dataDir)
  }

  /** 全部记录，最近创建的在前。 */
  list(): readonly LocalVoiceRecord[] {
    const rows = this.database.db
      .prepare(`SELECT * FROM assistant_voices ORDER BY created_at DESC, id ASC`)
      .all() as readonly Row[]
    return rows.map(toRecord)
  }

  /** 按 id 取一条；不存在返回 null。 */
  get(id: string): LocalVoiceRecord | null {
    const row = this.database.db
      .prepare(`SELECT * FROM assistant_voices WHERE id = ?`)
      .get(id) as Row | undefined
    return row === undefined ? null : toRecord(row)
  }

  /** 音频文件是否还在。 */
  hasAudio(record: LocalVoiceRecord): boolean {
    return voiceAudioExists(this.dataDir, record.audioFile)
  }

  /** 目录总占用。 */
  totalBytes(): number {
    return totalAudioBytes(this.dataDir)
  }

  /** 插入一条记录，并把音频写入 `voices/<id>.wav`。 */
  create(input: LocalVoiceInsert): LocalVoiceRecord {
    const id = newVoiceId()
    const audioFile = writeVoiceAudio(this.dataDir, id, input.bytes)
    const now = new Date().toISOString()
    try {
      this.database.db
        .prepare(
          `INSERT INTO assistant_voices (
             id, name, mode, prompt_text, description, tags, language, source,
             service_address, service_port, audio_file, audio_original_name, audio_format, audio_bytes,
             audio_duration_ms, audio_sample_rate, audio_sha256,
             created_at, updated_at, last_used_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          id,
          input.name,
          input.mode,
          input.promptText,
          input.description,
          JSON.stringify(normalizeTags(input.tags)),
          input.language,
          input.source,
          input.binding.address,
          input.binding.port,
          audioFile,
          input.audio.fileName,
          input.audio.format,
          input.audio.bytes,
          input.audio.durationMs,
          input.audio.sampleRate,
          input.audio.sha256,
          now,
          now,
        )
    } catch (error) {
      removeVoiceAudio(this.dataDir, audioFile)
      throw error
    }
    const record = this.get(id)
    if (record === null) throw new Error('assistant: local voice row vanished after insert')
    return record
  }

  /** 修改元数据；音频本身不变。 */
  update(
    id: string,
    patch: Omit<LocalVoiceUpdatePayload, 'id'>,
    binding: VoiceBinding | null,
  ): LocalVoiceRecord {
    const current = this.get(id)
    if (current === null) throw new Error(`assistant: local voice ${id} not found`)
    const nextTags = patch.tags ?? current.tags
    this.database.db
      .prepare(
        `UPDATE assistant_voices SET
           name = ?, mode = ?, prompt_text = ?, description = ?, tags = ?, language = ?,
           service_address = ?, service_port = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? current.name,
        patch.mode ?? current.mode,
        patch.promptText ?? current.promptText,
        patch.description ?? current.description,
        JSON.stringify(normalizeTags(nextTags)),
        patch.language ?? current.language,
        binding?.address ?? current.binding.address,
        binding?.port ?? current.binding.port,
        new Date().toISOString(),
        id,
      )
    const record = this.get(id)
    if (record === null) throw new Error(`assistant: local voice ${id} vanished after update`)
    return record
  }

  /** 替换参考音频：先原子覆盖文件，再把测量结果写回记录。 */
  replaceAudio(id: string, bytes: Uint8Array, info: VoiceAudioInfo): LocalVoiceRecord {
    const current = this.get(id)
    if (current === null) throw new Error(`assistant: local voice ${id} not found`)
    const audioFile = writeVoiceAudio(this.dataDir, id, bytes)
    const now = new Date().toISOString()
    this.database.db
      .prepare(
        `UPDATE assistant_voices SET
           audio_file = ?, audio_original_name = ?, audio_format = ?, audio_bytes = ?,
           audio_duration_ms = ?, audio_sample_rate = ?, audio_sha256 = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        audioFile,
        info.fileName,
        info.format,
        info.bytes,
        info.durationMs,
        info.sampleRate,
        info.sha256,
        now,
        id,
      )
    const record = this.get(id)
    if (record === null) throw new Error(`assistant: local voice ${id} vanished after audio replace`)
    return record
  }

  /** 删除记录并清理音频；文件删不掉时保留记录并抛错。 */
  delete(id: string): LocalVoiceRecord {
    const current = this.get(id)
    if (current === null) throw new Error(`assistant: local voice ${id} not found`)
    removeVoiceAudio(this.dataDir, current.audioFile)
    withTransaction(this.database.db, () => {
      this.database.db.prepare(`DELETE FROM assistant_voices WHERE id = ?`).run(id)
    })
    return current
  }

  /** 记录最近一次成功试听。 */
  markUsed(id: string): void {
    this.database.db
      .prepare(`UPDATE assistant_voices SET last_used_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), id)
  }

  /** 读取参考音频字节；文件缺失返回 null。 */
  readAudio(record: LocalVoiceRecord): Buffer | null {
    return readVoiceAudio(this.dataDir, record.audioFile)
  }
}

/** 把创建载荷里的标签收成稳定数组。 */
export function normalizeTags(tags: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of tags) {
    const tag = raw.trim().slice(0, 40)
    if (tag === '' || seen.has(tag)) continue
    seen.add(tag)
    result.push(tag)
    if (result.length >= 12) break
  }
  return result
}

/** 说明本地记录是否由上传产生（用于 UI 的「来源」）。 */
export function describeSource(record: LocalVoiceRecord): string {
  return record.source === 'builtin' ? 'builtin' : 'upload'
}
