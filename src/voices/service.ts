/**
 * 音色目录与试听的业务层。
 *
 * 一个 provider 一个事实来源：阿里云读云端接口，私有部署读本地
 * `assistant_voices`。目录结果同时服务首页下拉与音色管理页，避免两处各拉一份
 * 数据而出现不一致。
 *
 * @module
 */
import type { Config } from '../config.ts'
import type { CosyVoiceProbes } from '../cosyvoice/probe.ts'
import type { AliyunDraft, PrivateDraft } from '../cosyvoice/types.ts'
import type { AssistantDatabase } from '../store/db.ts'
import { META_KEYS } from '../store/schema.ts'
import { AssistantError } from '../errors.ts'
import {
  cloudEntry,
  createCloudVoice,
  deleteCloudVoice,
  listCloudVoices,
  synthesizeCloud,
} from './cloud.ts'
import { decodeCloudUpload, decodeVoiceUpload } from './audio.ts'
import {
  canonicalVoiceId,
  isCloneModel,
  languagesForVoice,
  presetVoicesForAllModels,
} from '../cosyvoice/aliyunVoices.ts'
import { LocalVoiceStore, normalizeTags, type LocalVoiceRecord } from './local-store.ts'
import { languageTags, type VoiceLanguage } from './languages.ts'
import { checkPrivateSynthesisTarget, synthesizePrivate } from './private-client.ts'
import type {
  AuditionPayload,
  AuditionResult,
  CloudVoiceCreatePayload,
  CloudVoiceDeletePayload,
  CloudVoiceRedeployPayload,
  CloudVoiceUpdatePayload,
  LocalVoiceCreatePayload,
  LocalVoiceDeletePayload,
  LocalVoiceUpdatePayload,
  VoiceCatalog,
  VoiceCatalogEntry,
  VoiceCatalogQuery,
  VoiceMutationResult,
  VoiceSynthesisMode,
} from './types.ts'

/** 名称、描述等字段的长度上限；文案里会说明。 */
const MAX_NAME = 80
const MAX_PROMPT = 2_000
const MAX_DESCRIPTION = 200
const MAX_LANGUAGE = 32

function textLength(value: string): number {
  return [...value].length
}

function requireName(raw: string): string {
  const name = raw.trim()
  if (name === '') throw new AssistantError('ASSISTANT_INVALID_INPUT', '音色名称不能为空。')
  if (textLength(name) > MAX_NAME) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', `音色名称最多 ${MAX_NAME} 个字符。`)
  }
  return name
}

/**
 * 复刻前缀由宿主生成：用户不需要理解它，也不应该拿它当展示名。
 * 用 1 位固定字母 + 时间戳 + 随机数，保证 10 位以内且全是字母数字。
 */
function generateClonePrefix(): string {
  const stamp = Date.now().toString(36).slice(-6)
  const random = Math.floor(Math.random() * 36 ** 3)
    .toString(36)
    .padStart(3, '0')
  return `v${stamp}${random}`.slice(0, 10)
}

function requireMode(raw: string): VoiceSynthesisMode {
  if (raw === 'zero_shot' || raw === 'cross_lingual') return raw
  throw new AssistantError('ASSISTANT_INVALID_INPUT', `未知的合成模式：${raw}`)
}

function normalizePrompt(mode: VoiceSynthesisMode, raw: string): string {
  const prompt = raw.trim()
  if (mode === 'zero_shot' && prompt === '') {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'zero-shot 模式必须填写参考文本。')
  }
  if (textLength(prompt) > MAX_PROMPT) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', `参考文本最多 ${MAX_PROMPT} 个字符。`)
  }
  return prompt
}

function normalizeDescription(raw: string): string {
  const value = raw.trim()
  if (textLength(value) > MAX_DESCRIPTION) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', `描述最多 ${MAX_DESCRIPTION} 个字符。`)
  }
  return value
}

function normalizeLanguage(raw: string): string {
  const value = raw.trim()
  if (textLength(value) > MAX_LANGUAGE) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', `语言标签最多 ${MAX_LANGUAGE} 个字符。`)
  }
  return value
}

function requireText(value: string, label: string, max: number): string {
  const trimmed = value.trim()
  if (trimmed === '') throw new AssistantError('ASSISTANT_INVALID_INPUT', `${label}不能为空。`)
  if (textLength(trimmed) > max) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', `${label}最多 ${max} 个字符。`)
  }
  return trimmed
}

function currentBinding(draft: PrivateDraft): { address: string; port: number } {
  // 地址可以为空：用户可以先建库，之后再配置服务并重新绑定。空绑定本身
  // 会在目录里显示为「服务不可用」，而不是把新增动作挡在门外。
  return { address: draft.cosyVoice.address.trim(), port: draft.cosyVoice.port }
}

function localReason(
  record: LocalVoiceRecord,
  hasAudio: boolean,
  draft: PrivateDraft,
  serviceIssue: { code: string; detail: string } | null,
): VoiceCatalogEntry['reason'] {
  if (!hasAudio) return 'missing-audio'
  if (record.mode === 'zero_shot' && record.promptText.trim() === '') return 'missing-prompt'
  if (
    record.binding.address !== draft.cosyVoice.address.trim() ||
    record.binding.port !== draft.cosyVoice.port
  ) {
    return 'service-changed'
  }
  if (serviceIssue !== null) return 'service-unreachable'
  return null
}

/** 一条平台内置音色在目录里的样子；它不可改名、删除或重新部署。 */
function presetEntry(
  id: string,
  name: string,
  model: string,
  languages: readonly VoiceLanguage[],
): VoiceCatalogEntry {
  return {
    id,
    name,
    provider: 'aliyun',
    source: 'builtin',
    status: 'OK',
    usable: true,
    reason: null,
    mode: null,
    promptText: '',
    model: model.trim() === '' ? null : model.trim(),
    prefix: null,
    description: '',
    tags: [],
    language: '',
    languages,
    createdAt: null,
    updatedAt: null,
    lastUsedAt: null,
    audio: null,
    binding: null,
  }
}

/** 音色目录与试听。 */
export class VoiceService {
  readonly database: AssistantDatabase
  readonly config: Config
  readonly probes: CosyVoiceProbes
  readonly store: LocalVoiceStore

  constructor(options: {
    readonly database: AssistantDatabase
    readonly config: Config
    readonly probes: CosyVoiceProbes
  }) {
    this.database = options.database
    this.config = options.config
    this.probes = options.probes
    this.store = new LocalVoiceStore(options.database, options.database.dataDir)
  }

  /** 读复刻音色的本地展示名；坏数据按空表处理，不影响列表。 */
  private readAliases(): Record<string, string> {
    const raw = this.database.readMeta(META_KEYS.voiceAliases)
    if (raw === null || raw.trim() === '') return {}
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const aliases: Record<string, string> = {}
      for (const [id, name] of Object.entries(parsed)) {
        if (typeof name === 'string' && name.trim() !== '') aliases[id] = name.trim()
      }
      return aliases
    } catch {
      return {}
    }
  }

  private writeAliases(aliases: Record<string, string>): void {
    this.database.writeMeta(META_KEYS.voiceAliases, JSON.stringify(aliases))
  }

  /** 当前 provider 的真实音色列表。 */
  async catalog(query: VoiceCatalogQuery): Promise<VoiceCatalog> {
    return query.provider === 'aliyun' ? this.cloudCatalog() : this.privateCatalog()
  }

  private limits(): VoiceCatalog['limits'] {
    return {
      maxAudioBytes: this.config.voices.maxAudioBytes,
      maxTotalAudioBytes: this.config.voices.maxTotalAudioBytes,
      maxTextChars: this.config.voices.maxTextChars,
    }
  }

  private async cloudCatalog(): Promise<VoiceCatalog> {
    const draft = this.probes.draft().aliyun
    const checkedAt = new Date().toISOString()
    const aliases = this.readAliases()
    // 平台内置音色不走 voices.list（那个接口只返回账号下复刻的音色），
    // 所以先铺一份全部系列的并集（面板不再强制选合成模型），再把云端复刻
    // 的音色叠上去。当前模型的音色排前面，方便直接挑到同一系列的。
    const all = presetVoicesForAllModels()
    const ordered =
      draft.ttsModel.trim() === ''
        ? all
        : [
            ...all.filter((voice) => voice.model === draft.ttsModel),
            ...all.filter((voice) => voice.model !== draft.ttsModel),
          ]
    const presets = ordered.map((voice) =>
      presetEntry(voice.id, voice.name, voice.model, languagesForVoice(voice.id)),
    )
    // 存量配置里可能写着手动输入的音色 ID（例如早期的 longxiaochun），
    // 它不在按模型派生的内置列表里；补一条当前值，否则面板会把它当成
    // 「没有当前音色」，首页也会错误地落到第一个可用音色上。
    const configured = draft.voice.trim()
    const catalogPresets =
      configured !== '' && !presets.some((entry) => entry.id === configured)
        ? [
            presetEntry(
              configured,
              configured,
              draft.ttsModel,
              languagesForVoice(canonicalVoiceId(draft.ttsModel, configured)),
            ),
            ...presets,
          ]
        : presets
    const listed = await listCloudVoices({
      draft,
      timeoutMs: Math.min(this.config.toolTimeoutMs, 30_000),
      pythonPath: this.config.aliyun.pythonPath,
    })
    if (!listed.ok) {
      return {
        provider: 'aliyun',
        state: catalogPresets.length === 0 ? 'unavailable' : 'ready',
        issueCode: listed.code,
        issueDetail: listed.detail,
        checkedAt,
        limits: this.limits(),
        items: catalogPresets,
      }
    }
    // 用户自己复刻的音色排在最上面，新的在前；平台内置音色跟在后面。
    const clones = listed.value.voices
      .map((voice) => cloudEntry(voice, aliases[voice.voiceId]))
      .sort((left, right) => (right.createdAt ?? '').localeCompare(left.createdAt ?? ''))
    const cloneIds = new Set(clones.map((entry) => entry.id))
    const items = [...clones, ...catalogPresets.filter((entry) => !cloneIds.has(entry.id))]
    return {
      provider: 'aliyun',
      state: items.length === 0 ? 'empty' : 'ready',
      issueCode: null,
      issueDetail: '',
      checkedAt,
      limits: this.limits(),
      items,
    }
  }

  private async privateCatalog(): Promise<VoiceCatalog> {
    const draft = this.probes.draft().private
    const checkedAt = new Date().toISOString()
    const failure = await checkPrivateSynthesisTarget({
      draft,
      timeoutMs: Math.min(this.config.probeTimeoutMs, 4_000),
    })
    const records = this.store.list()
    const items: VoiceCatalogEntry[] = records.map((record) => {
      const hasAudio = this.store.hasAudio(record)
      const reason = localReason(record, hasAudio, draft, failure)
      return {
        id: record.id,
        name: record.name,
        provider: 'private',
        source: record.source === 'builtin' ? 'builtin' : 'local',
        status: null,
        usable: reason === null,
        reason,
        mode: record.mode,
        promptText: record.promptText,
        model: null,
        prefix: null,
        description: record.description,
        tags: record.tags,
        language: record.language,
        languages: languageTags(record.language),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        lastUsedAt: record.lastUsedAt,
        audio: record.audio,
        binding: record.binding,
      }
    })
    return {
      provider: 'private',
      state: failure !== null ? 'unavailable' : items.length === 0 ? 'empty' : 'ready',
      issueCode: failure?.code ?? null,
      issueDetail: failure?.detail ?? '',
      checkedAt,
      limits: this.limits(),
      items,
    }
  }

  /** 新增本地音色：音频落插件数据目录，记录落库。 */
  createLocal(payload: LocalVoiceCreatePayload): VoiceMutationResult {
    const draft = this.probes.draft().private
    const name = requireName(payload.name)
    const mode = requireMode(payload.mode)
    const promptText = normalizePrompt(mode, payload.promptText)
    const description = normalizeDescription(payload.description)
    const language = normalizeLanguage(payload.language)
    const tags = normalizeTags(payload.tags)
    const audio = decodeVoiceUpload(payload.audio, this.config.voices.maxAudioBytes)
    if (this.store.totalBytes() + audio.bytes.byteLength > this.config.voices.maxTotalAudioBytes) {
      throw new AssistantError(
        'ASSISTANT_INVALID_INPUT',
        `音色音频总容量将超过 ${this.config.voices.maxTotalAudioBytes} 字节，请先删除不用的音色。`,
      )
    }
    const record = this.store.create({
      name,
      mode,
      promptText,
      description,
      tags,
      language,
      source: 'upload',
      binding: currentBinding(draft),
      audio: audio.info,
      bytes: audio.bytes,
    })
    return { id: record.id }
  }

  /** 修改本地音色；音频不变，参考文本 / 模式 / 绑定服务可修复。 */
  updateLocal(payload: LocalVoiceUpdatePayload): VoiceMutationResult {
    const current = this.store.get(payload.id)
    if (current === null) throw new AssistantError('ASSISTANT_NOT_FOUND', '本地音色不存在。')
    const mode = payload.mode === undefined ? current.mode : requireMode(payload.mode)
    // 未提交参考文本就保留原值：这样缺参考文本的旧记录仍能改名或重新绑定。
    // 只有用户真的改了参考文本时才做 zero-shot 必填校验。
    const promptText =
      payload.promptText === undefined
        ? current.promptText
        : normalizePrompt(mode, payload.promptText)
    const name = payload.name === undefined ? current.name : requireName(payload.name)
    const description =
      payload.description === undefined
        ? current.description
        : normalizeDescription(payload.description)
    const language =
      payload.language === undefined ? current.language : normalizeLanguage(payload.language)
    const tags = payload.tags === undefined ? current.tags : normalizeTags(payload.tags)
    const binding = payload.bindCurrent === true ? currentBinding(this.probes.draft().private) : null
    this.store.update(
      payload.id,
      { name, mode, promptText, description, language, tags },
      binding,
    )
    if (payload.audio !== undefined) {
      const audio = decodeVoiceUpload(payload.audio, this.config.voices.maxAudioBytes)
      if (
        this.store.totalBytes() - current.audio.bytes + audio.bytes.byteLength >
        this.config.voices.maxTotalAudioBytes
      ) {
        throw new AssistantError(
          'ASSISTANT_INVALID_INPUT',
          `音色音频总容量将超过 ${this.config.voices.maxTotalAudioBytes} 字节，请先删除不用的音色。`,
        )
      }
      this.store.replaceAudio(payload.id, audio.bytes, audio.info)
    }
    return { id: payload.id }
  }

  /** 删除本地音色并清理音频。 */
  deleteLocal(payload: LocalVoiceDeletePayload): VoiceMutationResult {
    if (this.store.get(payload.id) === null) {
      throw new AssistantError('ASSISTANT_NOT_FOUND', '本地音色不存在。')
    }
    this.store.delete(payload.id)
    return { id: payload.id }
  }

  /** 提交阿里云复刻。 */
  async createCloud(payload: CloudVoiceCreatePayload): Promise<VoiceMutationResult> {
    const name = requireName(payload.name)
    const requestedPrefix = payload.prefix?.trim() ?? ''
    const prefix = requestedPrefix === '' ? generateClonePrefix() : requestedPrefix
    if (!/^[A-Za-z0-9]{1,10}$/.test(prefix)) {
      throw new AssistantError(
        'ASSISTANT_INVALID_INPUT',
        '复刻前缀只能是 1–10 个字母或数字，且不能包含中文。',
      )
    }
    const targetModel = requireText(payload.targetModel, '目标模型', 120)
    if (!isCloneModel(targetModel)) {
      throw new AssistantError(
        'ASSISTANT_INVALID_INPUT',
        '当前只支持 CosyVoice 系列的目标模型：cosyvoice-v3.5-plus / v3.5-flash / v3-plus / v3-flash / v2。',
      )
    }
    const url = payload.url?.trim() ?? ''
    if (url !== '') {
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        throw new AssistantError('ASSISTANT_INVALID_INPUT', '公网音频地址不是有效的 URL。')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new AssistantError('ASSISTANT_INVALID_INPUT', '公网音频地址必须是 http 或 https。')
      }
    }
    let audioBase64: string | undefined
    let audioMimeType: string | undefined
    if (payload.audio.base64.trim() !== '') {
      const audio = decodeCloudUpload(payload.audio, this.config.voices.maxAudioBytes)
      audioBase64 = audio.bytes.toString('base64')
      audioMimeType = audio.mimeType
    } else if (url === '') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', '复刻需要本地音频或公网 URL。')
    }
    const created = await createCloudVoice({
      draft: this.probes.draft().aliyun,
      timeoutMs: Math.min(this.config.toolTimeoutMs, 120_000),
      pythonPath: this.config.aliyun.pythonPath,
      prefix,
      targetModel,
      ...(url === '' ? {} : { url }),
      ...(audioBase64 === undefined ? {} : { audioBase64 }),
      ...(audioMimeType === undefined ? {} : { audioMimeType }),
    })
    if (!created.ok) throw new AssistantError('ASSISTANT_UNAVAILABLE', created.detail)
    const aliases = this.readAliases()
    aliases[created.value.voiceId] = name
    this.writeAliases(aliases)
    return { id: created.value.voiceId }
  }

  /** 删除云端音色。 */
  async deleteCloud(payload: CloudVoiceDeletePayload): Promise<VoiceMutationResult> {
    const voiceId = requireText(payload.voiceId, '音色 id', 200)
    const deleted = await deleteCloudVoice({
      draft: this.probes.draft().aliyun,
      timeoutMs: Math.min(this.config.toolTimeoutMs, 60_000),
      pythonPath: this.config.aliyun.pythonPath,
      voiceId,
    })
    if (!deleted.ok) throw new AssistantError('ASSISTANT_UNAVAILABLE', deleted.detail)
    const aliases = this.readAliases()
    if (aliases[voiceId] !== undefined) {
      delete aliases[voiceId]
      this.writeAliases(aliases)
    }
    return { id: voiceId }
  }

  /**
   * 平台没有改名接口，但展示名是插件自己的元数据：把它存进
   * `assistant_meta.voice_aliases`，列表每次读云端时叠上去。
   * 平台上的音色 ID / 前缀不会变，所以不会出现「刷新后名字被冲掉」。
   */
  updateCloud(payload: CloudVoiceUpdatePayload): Promise<VoiceMutationResult> {
    const voiceId = requireText(payload.voiceId, '音色 id', 200)
    const name = requireName(payload.name)
    const aliases = this.readAliases()
    aliases[voiceId] = name
    this.writeAliases(aliases)
    return Promise.resolve({ id: voiceId })
  }

  /** 平台没有重新部署接口；参考音频更新需要重新提供音频 URL。 */
  redeployCloud(_payload: CloudVoiceRedeployPayload): Promise<VoiceMutationResult> {
    return Promise.reject(
      new AssistantError(
        'ASSISTANT_UNAVAILABLE',
        '百炼当前没有重新部署接口，请删除后重新提交复刻。',
      ),
    )
  }

  /** 按当前 provider 合成一段短文本。 */
  async audition(payload: AuditionPayload): Promise<AuditionResult> {
    const text = payload.text.trim()
    if (text === '') throw new AssistantError('ASSISTANT_INVALID_INPUT', '试听文本不能为空。')
    if (textLength(text) > this.config.voices.maxTextChars) {
      throw new AssistantError(
        'ASSISTANT_INVALID_INPUT',
        `试听文本最多 ${this.config.voices.maxTextChars} 个字符。`,
      )
    }
    const started = Date.now()
    if (payload.provider === 'aliyun') {
      const draft: AliyunDraft = this.probes.draft().aliyun
      const model = (payload.model ?? draft.ttsModel).trim()
      if (model === '') {
        throw new AssistantError('ASSISTANT_INVALID_INPUT', '还没有选择阿里云 TTS 模型。')
      }
      const voiceId = canonicalVoiceId(model, requireText(payload.voiceId, '音色 id', 200))
      const synthesized = await synthesizeCloud({
        draft,
        timeoutMs: Math.min(this.config.toolTimeoutMs, 120_000),
        pythonPath: this.config.aliyun.pythonPath,
        model,
        voiceId,
        text,
      })
      if (!synthesized.ok) throw new AssistantError('ASSISTANT_UNAVAILABLE', synthesized.detail)
      return {
        audioBase64: synthesized.value.audio.toString('base64'),
        mimeType: synthesized.value.mimeType,
        format: synthesized.value.format,
        elapsedMs: Date.now() - started,
      }
    }

    const record = this.store.get(payload.voiceId)
    if (record === null) throw new AssistantError('ASSISTANT_NOT_FOUND', '本地音色不存在。')
    if (record.mode === 'zero_shot' && record.promptText.trim() === '') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'zero-shot 音色缺少参考文本，请先修复。')
    }
    const audio = this.store.readAudio(record)
    if (audio === null) {
      throw new AssistantError('ASSISTANT_NOT_FOUND', '参考音频文件已丢失，请在音色管理里替换参考音频后再试听。')
    }
    const draft = this.probes.draft().private
    if (
      record.binding.address !== draft.cosyVoice.address.trim() ||
      record.binding.port !== draft.cosyVoice.port
    ) {
      throw new AssistantError(
        'ASSISTANT_INVALID_INPUT',
        '这个音色绑定的服务与当前配置不一致，请在音色管理里重新绑定后再试听。',
      )
    }
    const serviceIssue = await checkPrivateSynthesisTarget({
      draft,
      timeoutMs: Math.min(this.config.probeTimeoutMs, 4_000),
    })
    if (serviceIssue !== null) {
      throw new AssistantError('ASSISTANT_UNAVAILABLE', serviceIssue.detail)
    }
    const synthesized = await synthesizePrivate({
      draft,
      mode: record.mode,
      promptText: record.promptText,
      audio,
      text,
      timeoutMs: Math.min(this.config.toolTimeoutMs, 120_000),
    })
    if (!synthesized.ok) {
      throw new AssistantError('ASSISTANT_UNAVAILABLE', synthesized.error.detail)
    }
    this.store.markUsed(record.id)
    return {
      audioBase64: synthesized.value.bytes.toString('base64'),
      mimeType: synthesized.value.mimeType,
      format: synthesized.value.format,
      elapsedMs: Date.now() - started,
    }
  }
}
