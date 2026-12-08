/**
 * 音色管理面板：列表、搜索/筛选、复刻/新增、删除、改名/重部署与试听。
 *
 * 数据源与首页下拉相同（都来自 `voices.catalog`）。所有写操作都经宿主完成，
 * 浏览器只拿回结果与已脱敏的错误；平台拒绝时原样显示，不做本地假删除。
 *
 * @module
 */
import {
  Button,
  Checkbox,
  IconCloseOutlineRegular,
  IconEditOutlineRegular,
  IconMicrophoneOutlineRegular,
  IconPlayOutlineRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconStopFillRegular,
  IconTrashOutlineRegular,
  IconUploadOutlineRegular,
  Input,
  Modal,
  SegmentedControl,
  StateDot,
  Switch,
  Tag,
  TextShimmer,
  Toast,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, JSX, ReactNode } from 'react'

import { ALIYUN_CLONE_MODELS, isCloneModel } from '../cosyvoice/aliyunVoices.ts'
import type { CosyProvider } from '../cosyvoice/types.ts'
import type {
  AuditionPayload,
  AuditionResult,
  CloudVoiceCreatePayload,
  LocalVoiceCreatePayload,
  LocalVoiceUpdatePayload,
  VoiceCatalog,
  VoiceCatalogEntry,
  VoiceSynthesisMode,
} from '../voices/types.ts'
import { languageLabelKey, type VoiceLanguage } from '../voices/languages.ts'
import { FilterableSelect, type FilterOption } from './cosyvoice.tsx'
import type { TranslateFn } from './context.ts'
import { actionErrorText } from './error-text.ts'
import { formatBytes, formatDuration, modeLabel, reasonLabel, statusLabel, VoiceGlyph, voiceName, voiceShape } from './voices.tsx'

/**
 * 试听默认文本：按音色自己的第一语言取例句，避免日语/韩语/粤语音色
 * 用中文例句试听时听不出差别。多语种（other）回落到英文。
 */
function auditionSample(entry: VoiceCatalogEntry, t: TranslateFn): string {
  const first = entry.languages?.[0]
  const language = first === undefined || first === 'dialect' ? 'zh' : first === 'other' ? 'en' : first
  return t(`assistant.voice.audition.sample.${language}`, { name: voiceName(entry) })
}

/** 页面交给面板的目录状态与写操作。 */
export interface VoicesState {
  readonly catalog: VoiceCatalog | null
  readonly loading: boolean
  readonly error: string | null
  readonly provider: CosyProvider
  readonly defaultModel: string
  /** 是否展示内置音色；由宿主持久化，刷新后保持上次状态。 */
  readonly showBuiltin: boolean
  readonly onRefresh: () => void
  readonly onToggleBuiltin: (next: boolean) => void
  readonly onCreateLocal: (payload: LocalVoiceCreatePayload) => Promise<void>
  readonly onUpdateLocal: (payload: LocalVoiceUpdatePayload) => Promise<void>
  readonly onDeleteLocal: (id: string) => Promise<void>
  readonly onCreateCloud: (payload: CloudVoiceCreatePayload) => Promise<void>
  readonly onDeleteCloud: (id: string) => Promise<void>
  readonly onRenameCloud: (id: string, name: string) => Promise<void>
  readonly onRedeployCloud: (id: string, targetModel: string) => Promise<void>
  readonly onAudition: (payload: AuditionPayload) => Promise<AuditionResult>
}

type VoiceFilter = 'all' | 'usable' | 'deploying' | 'unusable'

type Dialog =
  | { readonly kind: 'none' }
  | { readonly kind: 'create' }
  | { readonly kind: 'edit'; readonly entry: VoiceCatalogEntry }
  | { readonly kind: 'rename'; readonly entry: VoiceCatalogEntry }
  | { readonly kind: 'redeploy'; readonly entry: VoiceCatalogEntry }
  | { readonly kind: 'delete'; readonly entry: VoiceCatalogEntry }

/** 上传音频的浏览器侧形态。 */
interface AudioUpload {
  readonly fileName: string
  readonly base64: string
  readonly bytes: number
  readonly mimeType?: string
  readonly durationSec?: number | null
}

/** 把字节数组编成 base64（分块，避免超长参数压爆调用栈）。 */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

/** base64 → 字节；坏数据返回 null。 */
function base64ToBytes(value: string): Uint8Array | null {
  try {
    const binary = atob(value)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return null
  }
}

/** 读取用户选的 WAV；文件为空或超限时用一句可读原因拒绝。 */
async function readAudioFile(file: File, maxBytes: number, t: TranslateFn): Promise<AudioUpload> {
  if (!/\.wav$/i.test(file.name)) {
    throw new Error(t('assistant.voice.form.error.unsupported'))
  }
  if (file.size === 0) throw new Error(t('assistant.voice.form.error.emptyAudio'))
  if (file.size > maxBytes) {
    throw new Error(t('assistant.voice.form.error.audioTooLarge', { size: formatBytes(maxBytes) }))
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  return { fileName: file.name, base64: bytesToBase64(bytes), bytes: file.size }
}

/** 标签输入：中英文逗号都认，空项丢掉。 */
function parseTags(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

/** 时间展示：有效 ISO 用本地时间，否则原样给回平台字段。 */
function formatTime(value: string | null): string {
  if (value === null || value === '') return '—'
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? value : time.toLocaleString()
}

/** 状态徽章的色调只表达语义。 */
function statusTone(entry: VoiceCatalogEntry): 'success' | 'warning' | 'danger' | 'neutral' {
  if (entry.usable) return 'success'
  if (entry.reason === 'deploying') return 'warning'
  if (entry.reason === 'missing-audio' || entry.reason === 'service-changed') return 'danger'
  return 'neutral'
}

/** 音色管理面板。 */
export function VoicesPanel(props: {
  readonly t: TranslateFn
  readonly state: VoicesState
}): JSX.Element {
  const { t, state } = props
  const { catalog, loading, error } = state
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<VoiceFilter>('all')
  const [language, setLanguage] = useState<VoiceLanguage | 'all'>('all')
  const [dialog, setDialog] = useState<Dialog>({ kind: 'none' })
  const [auditionId, setAuditionId] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const provider = state.provider
  const entries = catalog?.items ?? []
  const showBuiltin = state.showBuiltin
  const scopedEntries = useMemo(
    () => (showBuiltin ? entries : entries.filter((entry) => entry.source !== 'builtin')),
    [entries, showBuiltin],
  )
  const availableLanguages = useMemo(() => {
    const present = new Set<VoiceLanguage>()
    for (const entry of scopedEntries) for (const item of entry.languages ?? []) present.add(item)
    return (['zh', 'en', 'ja', 'ko', 'yue', 'dialect', 'other'] as const).filter((item) => present.has(item))
  }, [scopedEntries])

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return scopedEntries.filter((entry) => {
      if (filter === 'usable' && !entry.usable) return false
      if (filter === 'unusable' && entry.usable) return false
      if (filter === 'deploying' && entry.reason !== 'deploying') return false
      if (language !== 'all' && !(entry.languages ?? []).includes(language)) return false
      if (needle === '') return true
      const haystack = [
        entry.id,
        entry.name,
        entry.prefix ?? '',
        entry.model ?? '',
        entry.description,
        ...entry.tags,
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(needle)
    })
  }, [scopedEntries, filter, language, search])

  const closeDialog = (): void => setDialog({ kind: 'none' })
  const created = (): void => {
    setToast(t('assistant.voice.manage.created'))
    closeDialog()
  }

  const describeIssue = (): string => {
    if (error !== null) return error
    if (catalog?.issueDetail !== undefined && catalog.issueDetail !== '') return catalog.issueDetail
    return ''
  }

  return (
    <section className="assistant-pane" aria-labelledby="assistant-pane-voices">
      <header className="assistant-pane-head">
        <div className="assistant-pane-heading">
          <h2 className="assistant-pane-title" id="assistant-pane-voices">
            {t('assistant.settings.voices.title')}
          </h2>
          <p className="assistant-pane-description">{t('assistant.settings.voices.description')}</p>
        </div>
        <div className="assistant-pane-action assistant-voice-toolbar">
          <Tag tone="neutral">
            {t(`assistant.cosyvoice.provider.${provider}`)}
          </Tag>
          <Button
            variant="outline"
            size="sm"
            icon={<IconRefreshOutlineRegular size={14} />}
            onClick={state.onRefresh}
            disabled={loading}
          >
            {t('assistant.panel.refresh')}
          </Button>
          {(provider === 'private' || catalog?.state !== 'unavailable') && (
            <Button
              variant="primary"
              size="sm"
              icon={<IconPlusOutlineRegular size={14} />}
              onClick={() => setDialog({ kind: 'create' })}
              disabled={loading}
            >
              {provider === 'aliyun'
                ? t('assistant.voice.manage.cloneCloud')
                : t('assistant.voice.manage.newLocal')}
            </Button>
          )}
        </div>
      </header>

      {loading && catalog === null && (
        <div className="assistant-inline-state" role="status">
          <StateDot state="ongoing" />
          <TextShimmer active>{t('assistant.panel.loading')}</TextShimmer>
        </div>
      )}

      {error !== null && (
        <div className="assistant-notice" data-tone="danger" role="alert">
          <div className="assistant-notice-text">
            <p className="assistant-notice-title">{t('assistant.voice.unavailable')}</p>
            <p className="assistant-notice-body">{error}</p>
          </div>
          <Button variant="outline" size="sm" onClick={state.onRefresh}>
            {t('assistant.voice.retry')}
          </Button>
        </div>
      )}

      {catalog !== null && catalog.state === 'ready' && catalog.issueCode !== null && (
        <div className="assistant-notice" data-tone="warn" role="status">
          <div className="assistant-notice-text">
            <p className="assistant-notice-title">{t('assistant.voice.partial')}</p>
            <p className="assistant-notice-body">{describeIssue()}</p>
          </div>
          <Button variant="outline" size="sm" onClick={state.onRefresh}>
            {t('assistant.voice.retry')}
          </Button>
        </div>
      )}

      {catalog?.state === 'unavailable' && error === null && (
        <div className="assistant-notice" data-tone="warn" role="status">
          <div className="assistant-notice-text">
            <p className="assistant-notice-title">{t('assistant.voice.unavailable')}</p>
            <p className="assistant-notice-body">{describeIssue()}</p>
          </div>
          <Button variant="outline" size="sm" onClick={state.onRefresh}>
            {t('assistant.voice.retry')}
          </Button>
        </div>
      )}

      {catalog !== null &&
        (provider === 'private' || catalog.state !== 'unavailable' || entries.length > 0) && (
        <>
          <div className="assistant-voice-filters">
            <Input
              className="assistant-voice-search"
              icon={<IconSearchOutlineRegular size={14} />}
              value={search}
              placeholder={t('assistant.voice.manage.searchPlaceholder')}
              aria-label={t('assistant.voice.manage.searchLabel')}
              onChange={(event) => setSearch(event.target.value)}
            />
            <SegmentedControl<VoiceFilter>
              id="assistant-voice-filter"
              value={filter}
              options={[
                { value: 'all', label: t('assistant.voice.manage.filter.all') },
                { value: 'usable', label: t('assistant.voice.manage.filter.usable') },
                { value: 'deploying', label: t('assistant.voice.manage.filter.deploying') },
                { value: 'unusable', label: t('assistant.voice.manage.filter.unusable') },
              ]}
              onChange={setFilter}
              label={t('assistant.voice.manage.filterLabel')}
            />
            <span className="assistant-voice-count">
              {t('assistant.voice.manage.count', { count: visible.length })}
            </span>
          </div>

          {availableLanguages.length > 1 && (
            <div className="assistant-voice-filters assistant-voice-language-filter">
              <SegmentedControl<VoiceLanguage | 'all'>
                id="assistant-voice-language-filter"
                value={language}
                options={[
                  { value: 'all', label: t('assistant.voice.manage.filter.allLanguages') },
                  ...availableLanguages.map((item) => ({
                    value: item,
                    label: t(languageLabelKey(item)),
                  })),
                ]}
                onChange={setLanguage}
                label={t('assistant.voice.manage.filter.languageLabel')}
              />
            </div>
          )}

          {provider === 'aliyun' && entries.some((entry) => entry.source === 'builtin') && (
            <div className="assistant-voice-builtin-toggle">
              <Switch
                checked={showBuiltin}
                onChange={state.onToggleBuiltin}
                label={t('assistant.voice.manage.builtinToggle')}
              />
              <span>{t('assistant.voice.manage.builtinToggle')}</span>
              <span className="assistant-field-hint">
                {t('assistant.voice.manage.builtinToggleHint')}
              </span>
            </div>
          )}

          {entries.length === 0 ? (
            <div className="assistant-empty">
              <span className="assistant-empty-icon" aria-hidden="true">
                <IconMicrophoneOutlineRegular size={22} />
              </span>
              <div className="assistant-empty-copy">
                <div className="assistant-empty-title">{t('assistant.voice.manage.empty.title')}</div>
                <p className="assistant-empty-body">
                  {provider === 'aliyun'
                    ? t('assistant.voice.manage.empty.cloud')
                    : t('assistant.voice.manage.empty.private')}
                </p>
              </div>
            </div>
          ) : visible.length === 0 ? (
            <div className="assistant-empty" role="status">
              <div className="assistant-empty-copy">
                <div className="assistant-empty-title">{t('assistant.voice.manage.noResults')}</div>
                <p className="assistant-empty-body">{t('assistant.voice.manage.noResultsHint')}</p>
              </div>
            </div>
          ) : (
            <div className="assistant-voice-cards" role="list">
              {visible.map((entry) => (
                <Fragment key={entry.id}>
                  <VoiceCard
                    t={t}
                    entry={entry}
                    onAudition={() => setAuditionId(entry.id)}
                    onEdit={() => setDialog({ kind: 'edit', entry })}
                    onRename={() => setDialog({ kind: 'rename', entry })}
                    onRedeploy={() => setDialog({ kind: 'redeploy', entry })}
                    onDelete={() => setDialog({ kind: 'delete', entry })}
                  />
                  {auditionId === entry.id && (
                    <AuditionPanel
                      t={t}
                      state={state}
                      entry={entry}
                      onClear={() => setAuditionId(null)}
                    />
                  )}
                </Fragment>
              ))}
            </div>
          )}
        </>
      )}

      <DialogHost
        t={t}
        state={state}
        dialog={dialog}
        onClose={closeDialog}
        onCreated={created}
        onToast={setToast}
      />

      {toast !== null && <Toast text={toast} onDone={() => setToast(null)} />}
    </section>
  )
}

/** 一条音色记录。 */
function VoiceCard(props: {
  readonly t: TranslateFn
  readonly entry: VoiceCatalogEntry
  readonly onAudition: () => void
  readonly onEdit: () => void
  readonly onRename: () => void
  readonly onRedeploy: () => void
  readonly onDelete: () => void
}): JSX.Element {
  const { t, entry } = props
  const cloud = entry.provider === 'aliyun'
  const builtin = entry.source === 'builtin'
  const meta: string[] = []
  if (cloud) {
    if (entry.id !== '') meta.push(t('assistant.voice.detail.id', { id: entry.id }))
    if (entry.model !== null) meta.push(t('assistant.voice.detail.model', { model: entry.model }))
    if (entry.prefix !== null) meta.push(t('assistant.voice.detail.prefix', { prefix: entry.prefix }))
    if (entry.createdAt !== null) meta.push(t('assistant.voice.detail.created', { time: formatTime(entry.createdAt) }))
  } else {
    if (entry.audio !== null) {
      meta.push(
        t('assistant.voice.detail.audio', {
          size: formatBytes(entry.audio.bytes),
          duration: formatDuration(entry.audio.durationMs),
          rate: String(entry.audio.sampleRate),
        }),
      )
    }
    if (entry.binding !== null) {
      meta.push(
        t('assistant.voice.detail.binding', {
          address: entry.binding.address,
          port: String(entry.binding.port),
        }),
      )
    }
    if (entry.createdAt !== null) meta.push(t('assistant.voice.detail.created', { time: formatTime(entry.createdAt) }))
    if (entry.lastUsedAt !== null) meta.push(t('assistant.voice.detail.used', { time: formatTime(entry.lastUsedAt) }))
  }

  return (
    <div className="assistant-voice-card" role="listitem">
      <span className="assistant-voice-card-glyph" aria-hidden="true">
        <VoiceGlyph shape={voiceShape(entry.id)} />
      </span>
      <div className="assistant-voice-card-main">
        <div className="assistant-voice-card-head">
          <span className="assistant-voice-card-name">{voiceName(entry)}</span>
          {builtin ? (
            <Tag tone="success">{t('assistant.voice.state.usable')}</Tag>
          ) : cloud ? (
            <Tag tone={statusTone(entry)}>{statusLabel(t, entry.status)}</Tag>
          ) : (
            <Tag tone={entry.usable ? 'success' : 'neutral'}>
              {t(entry.usable ? 'assistant.voice.state.usable' : 'assistant.voice.state.unusable')}
            </Tag>
          )}
          {entry.mode !== null && <Tag tone="quiet">{modeLabel(t, entry.mode)}</Tag>}
          <Tag tone="outline">{t(`assistant.voice.source.${entry.source}`)}</Tag>
        </div>
        {entry.description !== '' && <p className="assistant-voice-card-desc">{entry.description}</p>}
        <p className="assistant-voice-card-meta">{meta.join(' · ')}</p>
        {builtin && (
          <p className="assistant-voice-card-reason">
            <StateDot state="done" />
            <span>{t('assistant.voice.builtinLocked')}</span>
          </p>
        )}
        {!entry.usable && entry.reason !== null && (
          <p className="assistant-voice-card-reason">
            <StateDot state="warning" />
            <span>{reasonLabel(t, entry.reason)}</span>
          </p>
        )}
        {(entry.tags.length > 0 || (entry.languages ?? []).length > 0) && (
          <div className="assistant-voice-card-tags">
            {(entry.languages ?? []).slice(0, 3).map((item) => (
              <Tag key={item} tone="neutral">
                {t(languageLabelKey(item))}
              </Tag>
            ))}
            {(entry.languages ?? []).length > 3 && (
              <Tag tone="neutral">+{(entry.languages ?? []).length - 3}</Tag>
            )}
            {entry.tags.map((tag) => (
              <Tag key={tag} tone="quiet">
                {tag}
              </Tag>
            ))}
          </div>
        )}
      </div>
      <div className="assistant-voice-card-actions">
        <Button
          variant="outline"
          size="sm"
          icon={<IconPlayOutlineRegular size={14} />}
          onClick={props.onAudition}
          disabled={!entry.usable}
          title={entry.usable ? t('assistant.voice.audition.title') : reasonLabel(t, entry.reason ?? 'unknown-status')}
        >
          {t('assistant.voice.audition.title')}
        </Button>
        {builtin ? null : cloud ? (
          <>
            <Button variant="ghost" size="sm" icon={<IconEditOutlineRegular size={14} />} onClick={props.onRename}>
              {t('assistant.voice.manage.rename')}
            </Button>
            <Button variant="ghost" size="sm" icon={<IconRefreshOutlineRegular size={14} />} onClick={props.onRedeploy}>
              {t('assistant.voice.manage.redeploy')}
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" icon={<IconEditOutlineRegular size={14} />} onClick={props.onEdit}>
            {t('assistant.voice.manage.repair')}
          </Button>
        )}
        {builtin ? null : (
          <Button
            variant="ghost"
            size="sm"
            icon={<IconTrashOutlineRegular size={14} />}
            onClick={props.onDelete}
          >
            {t('assistant.voice.delete')}
          </Button>
        )}
      </div>
    </div>
  )
}

/** 试听区：一次短文本、一次性生成、可停止/重试，切走立刻释放音频。 */
function AuditionPanel(props: {
  readonly t: TranslateFn
  readonly state: VoicesState
  readonly entry: VoiceCatalogEntry | null
  readonly onClear: () => void
}): JSX.Element {
  const { t, state, entry } = props
  const [text, setText] = useState('')
  const [status, setStatus] = useState<'idle' | 'generating' | 'playing' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [elapsed, setElapsed] = useState<number | null>(null)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const urlRef = useRef<string | null>(null)
  const generation = useRef(0)
  const maxChars = state.catalog?.limits.maxTextChars ?? 500

  const releaseAudio = (): void => {
    const audio = audioRef.current
    if (audio !== null) {
      audio.pause()
      audio.currentTime = 0
    }
    if (urlRef.current !== null) {
      URL.revokeObjectURL(urlRef.current)
      urlRef.current = null
    }
    setAudioUrl(null)
  }

  const stop = (): void => {
    generation.current += 1
    releaseAudio()
    setStatus((current) => (current === 'error' ? current : 'idle'))
  }

  useEffect(() => {
    if (audioUrl === null) return
    const audio = audioRef.current
    if (audio === null) return
    void audio.play().catch(() => {
      // 浏览器阻止自动播放时保留播放器，让用户自己点播放。
    })
  }, [audioUrl])

  const canGenerate =
    entry !== null &&
    entry.usable &&
    text.trim() !== '' &&
    text.length <= maxChars &&
    status !== 'generating'

  const runAudition = (value: string): void => {
    if (entry === null || !entry.usable) return
    const trimmed = value.trim()
    if (trimmed === '') {
      setError(t('assistant.voice.audition.emptyText'))
      setStatus('error')
      return
    }
    if (trimmed.length > maxChars) {
      setError(t('assistant.voice.audition.tooLong', { max: String(maxChars) }))
      setStatus('error')
      return
    }
    stop()
    const seq = generation.current
    setError(null)
    setElapsed(null)
    setStatus('generating')
    void (async () => {
      try {
        const result = await state.onAudition({
          provider: entry.provider,
          voiceId: entry.id,
          text: trimmed,
          ...(entry.provider === 'aliyun' && entry.model !== null ? { model: entry.model } : {}),
        })
        if (seq !== generation.current) return
        const bytes = base64ToBytes(result.audioBase64)
        if (bytes === null) throw new Error(t('assistant.voice.audition.badAudio'))
        const copy = new Uint8Array(bytes.byteLength)
        copy.set(bytes)
        const url = URL.createObjectURL(new Blob([copy.buffer], { type: result.mimeType }))
        urlRef.current = url
        setAudioUrl(url)
        setElapsed(result.elapsedMs)
        setStatus('playing')
      } catch (cause: unknown) {
        if (seq !== generation.current) return
        const message = actionErrorText(cause, t)
        setError(/no privilege to this voice/i.test(message) ? t('assistant.voice.audition.noPrivilege') : message)
        setStatus('error')
      }
    })()
  }

  const generate = (): void => runAudition(text)

  useEffect(() => {
    stop()
    setError(null)
    setElapsed(null)
    if (entry === null) {
      setText('')
    } else {
      // 只预填该音色语言的例句，是否合成由用户点“生成”决定。
      setText(auditionSample(entry, t))
    }
    return () => {
      // 离开音色或卸载面板：作废在途请求、停播并释放 Blob URL。
      generation.current += 1
      const audio = audioRef.current
      if (audio !== null) audio.pause()
      if (urlRef.current !== null) {
        URL.revokeObjectURL(urlRef.current)
        urlRef.current = null
      }
    }
    // 只按音色切换预填例句；是否合成由用户点击“生成”决定。
  }, [entry?.id])

  let disabledReason: string | null = null
  if (entry === null) disabledReason = t('assistant.voice.audition.noVoice')
  else if (!entry.usable) disabledReason = reasonLabel(t, entry.reason ?? 'unknown-status')
  else if (entry.provider === 'aliyun' && (entry.model === null || entry.model === '')) {
    disabledReason = t('assistant.voice.audition.modelMissing')
  } else if (text.trim() === '') disabledReason = t('assistant.voice.audition.emptyText')
  else if (text.length > maxChars) disabledReason = t('assistant.voice.audition.tooLong', { max: String(maxChars) })

  return (
    <section className="assistant-audition" aria-labelledby="assistant-audition-title">
      <div className="assistant-audition-head">
        <div>
          <h3 className="assistant-audition-title" id="assistant-audition-title">
            {t('assistant.voice.audition.title')}
          </h3>
          <p className="assistant-audition-subtitle">
            {entry === null ? t('assistant.voice.audition.noVoice') : voiceName(entry)}
          </p>
        </div>
        {entry === null ? null : (
          <div className="assistant-audition-head-actions">
            <Button variant="ghost" size="sm" icon={<IconCloseOutlineRegular size={14} />} onClick={props.onClear}>
              {t('assistant.voice.close')}
            </Button>
          </div>
        )}
      </div>

      <label className="assistant-field">
        <span className="assistant-field-label">{t('assistant.voice.audition.textLabel')}</span>
        <textarea
          className="assistant-textarea"
          value={text}
          rows={3}
          maxLength={maxChars + 100}
          placeholder={t('assistant.voice.audition.placeholder')}
          disabled={entry === null || status === 'generating'}
          onChange={(event) => setText(event.target.value)}
        />
        <span className="assistant-field-hint">
          {t('assistant.voice.audition.counter', {
            count: String(text.length),
            max: String(maxChars),
          })}
        </span>
      </label>

      <div className="assistant-audition-actions">
        <Button
          variant="primary"
          size="sm"
          icon={<IconPlayOutlineRegular size={14} />}
          onClick={generate}
          disabled={!canGenerate}
          title={disabledReason ?? t('assistant.voice.audition.generate')}
        >
          {status === 'generating' ? t('assistant.voice.audition.generating') : t('assistant.voice.audition.generate')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          icon={<IconStopFillRegular size={14} />}
          onClick={stop}
          disabled={status !== 'playing' && status !== 'generating'}
        >
          {t('assistant.voice.audition.stop')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon={<IconRefreshOutlineRegular size={14} />}
          onClick={generate}
          disabled={!canGenerate}
        >
          {t('assistant.voice.audition.retry')}
        </Button>
        {status === 'generating' && (
          <span className="assistant-inline-state" role="status">
            <TextShimmer active>{t('assistant.voice.audition.generating')}</TextShimmer>
          </span>
        )}
        {elapsed !== null && (
          <span className="assistant-audition-status">
            <StateDot state="done" />
            {t('assistant.voice.audition.elapsed', { ms: String(elapsed) })}
          </span>
        )}
      </div>

      {audioUrl !== null && (
        <audio
          ref={audioRef}
          className="assistant-audition-audio"
          controls
          src={audioUrl}
          onEnded={() => setStatus('idle')}
        />
      )}

      {error !== null && (
        <p className="assistant-field-error" role="alert">
          {error}
        </p>
      )}
      {disabledReason !== null && status !== 'generating' && (
        <p className="assistant-field-hint">{disabledReason}</p>
      )}
    </section>
  )
}

/** 所有对话框的宿主：创建、修复、改名、重部署、删除。 */
function DialogHost(props: {
  readonly t: TranslateFn
  readonly state: VoicesState
  readonly dialog: Dialog
  readonly onClose: () => void
  readonly onCreated: () => void
  readonly onToast: (text: string) => void
}): JSX.Element | null {
  const { t, state, dialog, onClose } = props
  if (dialog.kind === 'none') return null
  if (dialog.kind === 'create') {
    return state.catalog?.provider === 'aliyun' ? (
      <AliyunCloneDialog t={t} state={state} onClose={onClose} onCreated={props.onCreated} />
    ) : (
      <LocalCreateDialog t={t} state={state} onClose={onClose} onCreated={props.onCreated} />
    )
  }
  if (dialog.kind === 'edit') {
    return (
      <LocalEditDialog
        t={t}
        state={state}
        entry={dialog.entry}
        onClose={onClose}
        onSaved={() => props.onToast(t('assistant.voice.manage.saved'))}
      />
    )
  }
  if (dialog.kind === 'rename') {
    return (
      <RenameDialog
        t={t}
        state={state}
        entry={dialog.entry}
        onClose={onClose}
        onToast={props.onToast}
      />
    )
  }
  if (dialog.kind === 'redeploy') {
    return (
      <RedeployDialog
        t={t}
        state={state}
        entry={dialog.entry}
        onClose={onClose}
        onToast={props.onToast}
      />
    )
  }
  return <DeleteDialog t={t} state={state} entry={dialog.entry} onClose={onClose} onToast={props.onToast} />
}

/** 本地新增：音频 + 元数据 + 模式 + 绑定当前服务。 */
function LocalCreateDialog(props: {
  readonly t: TranslateFn
  readonly state: VoicesState
  readonly onClose: () => void
  readonly onCreated: () => void
}): JSX.Element {
  const { t, state } = props
  const [name, setName] = useState('')
  const [promptText, setPromptText] = useState('')
  const [mode, setMode] = useState<VoiceSynthesisMode>('zero_shot')
  const [description, setDescription] = useState('')
  const [tags, setTags] = useState('')
  const [language, setLanguage] = useState('zh-CN')
  const [audio, setAudio] = useState<AudioUpload | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const maxAudio = state.catalog?.limits.maxAudioBytes ?? 10 * 1024 * 1024

  const pick = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    if (file === undefined) return
    try {
      setAudio(await readAudioFile(file, maxAudio, t))
      setError(null)
    } catch (cause: unknown) {
      setAudio(null)
      setError(actionErrorText(cause, t))
    }
  }

  const submit = (): void => {
    if (name.trim() === '') {
      setError(t('assistant.voice.form.error.nameRequired'))
      return
    }
    if (mode === 'zero_shot' && promptText.trim() === '') {
      setError(t('assistant.voice.form.error.promptRequired'))
      return
    }
    if (audio === null) {
      setError(t('assistant.voice.form.error.audioRequired'))
      return
    }
    setBusy(true)
    setError(null)
    void (async () => {
      try {
        await state.onCreateLocal({
          name: name.trim(),
          promptText: promptText.trim(),
          mode,
          description: description.trim(),
          tags: parseTags(tags),
          language: language.trim(),
          audio,
        })
        props.onCreated()
      } catch (cause: unknown) {
        setError(actionErrorText(cause, t))
      } finally {
        setBusy(false)
      }
    })()
  }

  return (
    <Modal
      open
      onClose={props.onClose}
      title={t('assistant.voice.manage.newLocal')}
      closeLabel={t('assistant.voice.close')}
      description={t('assistant.voice.form.localHint')}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose} disabled={busy}>
            {t('assistant.voice.cancel')}
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {busy ? t('assistant.voice.form.saving') : t('assistant.voice.form.create')}
          </Button>
        </>
      }
    >
      <div className="assistant-form-grid">
        <Field label={t('assistant.voice.form.name')}>
          <Input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label={t('assistant.voice.form.language')}>
          <Input value={language} maxLength={32} onChange={(event) => setLanguage(event.target.value)} />
        </Field>
        <Field label={t('assistant.voice.form.mode')} wide>
          <SegmentedControl<VoiceSynthesisMode>
            id="assistant-voice-mode"
            value={mode}
            options={[
              { value: 'zero_shot', label: modeLabel(t, 'zero_shot') },
              { value: 'cross_lingual', label: modeLabel(t, 'cross_lingual') },
            ]}
            onChange={setMode}
            label={t('assistant.voice.form.mode')}
          />
        </Field>
        <Field label={t('assistant.voice.form.prompt')} wide>
          <textarea
            className="assistant-textarea"
            rows={3}
            value={promptText}
            maxLength={2000}
            placeholder={t('assistant.voice.form.promptPlaceholder')}
            onChange={(event) => setPromptText(event.target.value)}
          />
          <span className="assistant-field-hint">{t('assistant.voice.form.promptHint')}</span>
        </Field>
        <Field label={t('assistant.voice.form.description')} wide>
          <Input
            value={description}
            maxLength={200}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
        <Field label={t('assistant.voice.form.tags')}>
          <Input value={tags} maxLength={200} onChange={(event) => setTags(event.target.value)} />
        </Field>
        <Field label={t('assistant.voice.form.audio')} wide>
          <input
            type="file"
            accept=".wav,audio/wav"
            className="assistant-file-input"
            onChange={(event) => {
              void pick(event)
            }}
          />
          <span className="assistant-field-hint">
            {audio === null
              ? t('assistant.voice.form.audioHint', { size: formatBytes(maxAudio) })
              : `${audio.fileName} · ${formatBytes(audio.bytes)}`}
          </span>
        </Field>
        <p className="assistant-field-hint">{t('assistant.voice.form.bindingHint')}</p>
      </div>
      {error !== null && (
        <p className="assistant-field-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

/** 本地修复：改名/改参考文本/改模式/重新绑定。 */
function LocalEditDialog(props: {
  readonly t: TranslateFn
  readonly state: VoicesState
  readonly entry: VoiceCatalogEntry
  readonly onClose: () => void
  readonly onSaved: () => void
}): JSX.Element {
  const { t, state, entry } = props
  const [name, setName] = useState(voiceName(entry))
  const [promptText, setPromptText] = useState(entry.promptText)
  const [mode, setMode] = useState<VoiceSynthesisMode>(entry.mode ?? 'zero_shot')
  const [description, setDescription] = useState(entry.description)
  const [tags, setTags] = useState(entry.tags.join(', '))
  const [language, setLanguage] = useState(entry.language)
  const [audio, setAudio] = useState<AudioUpload | null>(null)
  const [bindCurrent, setBindCurrent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const maxAudio = state.catalog?.limits.maxAudioBytes ?? 10 * 1024 * 1024

  const pick = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    if (file === undefined) return
    try {
      setAudio(await readAudioFile(file, maxAudio, t))
      setError(null)
    } catch (cause: unknown) {
      setAudio(null)
      setError(actionErrorText(cause, t))
    }
  }

  const submit = (): void => {
    if (name.trim() === '') {
      setError(t('assistant.voice.form.error.nameRequired'))
      return
    }
    if (mode === 'zero_shot' && promptText.trim() === '') {
      setError(t('assistant.voice.form.error.promptRequired'))
      return
    }
    setBusy(true)
    setError(null)
    void (async () => {
      try {
        await state.onUpdateLocal({
          id: entry.id,
          name: name.trim(),
          mode,
          description: description.trim(),
          tags: parseTags(tags),
          language: language.trim(),
          bindCurrent,
          promptText: promptText.trim(),
          ...(audio === null ? {} : { audio }),
        })
        props.onSaved()
      } catch (cause: unknown) {
        setError(actionErrorText(cause, t))
      } finally {
        setBusy(false)
      }
    })()
  }

  return (
    <Modal
      open
      onClose={props.onClose}
      title={t('assistant.voice.form.repairTitle')}
      closeLabel={t('assistant.voice.close')}
      description={t('assistant.voice.form.repairHint')}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose} disabled={busy}>
            {t('assistant.voice.cancel')}
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {busy ? t('assistant.voice.form.saving') : t('assistant.voice.form.save')}
          </Button>
        </>
      }
    >
      <div className="assistant-form-grid">
        <Field label={t('assistant.voice.form.name')}>
          <Input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label={t('assistant.voice.form.language')}>
          <Input value={language} maxLength={32} onChange={(event) => setLanguage(event.target.value)} />
        </Field>
        <Field label={t('assistant.voice.form.mode')} wide>
          <SegmentedControl<VoiceSynthesisMode>
            id="assistant-voice-edit-mode"
            value={mode}
            options={[
              { value: 'zero_shot', label: modeLabel(t, 'zero_shot') },
              { value: 'cross_lingual', label: modeLabel(t, 'cross_lingual') },
            ]}
            onChange={setMode}
            label={t('assistant.voice.form.mode')}
          />
        </Field>
        <Field label={t('assistant.voice.form.prompt')} wide>
          <textarea
            className="assistant-textarea"
            rows={3}
            value={promptText}
            maxLength={2000}
            placeholder={
              entry.usable ? t('assistant.voice.form.promptKeep') : t('assistant.voice.form.promptPlaceholder')
            }
            onChange={(event) => setPromptText(event.target.value)}
          />
          <span className="assistant-field-hint">{t('assistant.voice.form.promptHint')}</span>
        </Field>
        <Field label={t('assistant.voice.form.description')} wide>
          <Input
            value={description}
            maxLength={200}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
        <Field label={t('assistant.voice.form.tags')}>
          <Input value={tags} maxLength={200} onChange={(event) => setTags(event.target.value)} />
        </Field>
        <Field label={t('assistant.voice.form.audio')} wide>
          <input
            type="file"
            accept=".wav,audio/wav"
            className="assistant-file-input"
            onChange={(event) => {
              void pick(event)
            }}
          />
          <span className="assistant-field-hint">
            {audio !== null
              ? `${audio.fileName} · ${formatBytes(audio.bytes)}`
              : entry.audio === null
                ? t('assistant.voice.form.audioHint', { size: formatBytes(maxAudio) })
                : t('assistant.voice.form.audioReplaceHint', {
                    name: entry.audio.fileName,
                    size: formatBytes(entry.audio.bytes),
                  })}
          </span>
        </Field>
        <Field label={t('assistant.voice.form.binding')} wide>
          <Checkbox
            checked={bindCurrent}
            label={t('assistant.voice.form.rebind')}
            onChange={setBindCurrent}
          />
          <span className="assistant-field-hint">{t('assistant.voice.form.bindingHint')}</span>
        </Field>
      </div>
      {error !== null && (
        <p className="assistant-field-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

/** 音频时长（秒）；浏览器读不到元数据时返回 null，交给平台判断。 */
function probeAudioDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const audio = new Audio()
    let settled = false
    const finish = (value: number | null): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      audio.onloadedmetadata = null
      audio.onerror = null
      URL.revokeObjectURL(url)
      resolve(value)
    }
    const timer = window.setTimeout(() => finish(null), 4_000)
    audio.onloadedmetadata = () => {
      finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null)
    }
    audio.onerror = () => finish(null)
    audio.src = url
  })
}

/** 参考音频的拖拽/点击上传区：拖进来或点一下都能选文件。 */
function AudioDropzone(props: {
  readonly t: TranslateFn
  readonly file: AudioUpload | null
  readonly accept: string
  readonly hint: string
  readonly warning: string | null
  readonly disabled: boolean
  readonly onFile: (file: File) => void
  readonly onClear: () => void
}): JSX.Element {
  const { t, file } = props
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const open = (): void => inputRef.current?.click()
  const detail =
    file === null
      ? props.hint
      : `${file.fileName} · ${formatBytes(file.bytes)}${
          file.durationSec !== undefined && file.durationSec !== null
            ? ` · ${formatDuration(file.durationSec * 1_000)}`
            : ''
        }`

  return (
    <div className="assistant-dropzone-wrap">
      <input
        ref={inputRef}
        type="file"
        accept={props.accept}
        className="assistant-dropzone-input"
        disabled={props.disabled}
        onChange={(event) => {
          const next = event.target.files?.[0]
          if (next !== undefined) props.onFile(next)
          event.target.value = ''
        }}
      />
      <button
        type="button"
        className="assistant-dropzone"
        data-dragging={dragging ? 'true' : undefined}
        disabled={props.disabled}
        onClick={open}
        onDragEnter={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          const next = event.dataTransfer.files[0]
          if (next !== undefined) props.onFile(next)
        }}
      >
        <span className="assistant-dropzone-icon" aria-hidden="true">
          <IconUploadOutlineRegular size={22} />
        </span>
        <span className="assistant-dropzone-title">
          {dragging
            ? t('assistant.voice.form.cloneDropActive')
            : file === null
              ? t('assistant.voice.form.cloneDropTitle')
              : t('assistant.voice.form.cloneDropReplace')}
        </span>
        <span className="assistant-dropzone-hint">{detail}</span>
      </button>
      {file !== null && (
        <div className="assistant-dropzone-actions">
          <Button variant="outline" size="sm" onClick={open} disabled={props.disabled}>
            {t('assistant.voice.form.cloneDropChoose')}
          </Button>
          <Button variant="ghost" size="sm" onClick={props.onClear} disabled={props.disabled}>
            {t('assistant.voice.form.cloneDropRemove')}
          </Button>
        </div>
      )}
      {props.warning !== null && <span className="assistant-field-hint">{props.warning}</span>}
    </div>
  )
}

/**
 * 阿里云复刻的参考音频：WAV / MP3 / M4A，≤10MB。
 *
 * 时长按官方建议卡 5–60 秒（10–20 秒最佳）；读不到时长时只提示，不拦。
 */
async function readCloneAudio(file: File, maxBytes: number, t: TranslateFn): Promise<AudioUpload> {
  if (!/\.(wav|mp3|m4a)$/i.test(file.name)) {
    throw new Error(t('assistant.voice.form.cloneUnsupported'))
  }
  if (file.size === 0) throw new Error(t('assistant.voice.form.error.emptyAudio'))
  if (file.size > maxBytes) {
    throw new Error(t('assistant.voice.form.error.audioTooLarge', { size: formatBytes(maxBytes) }))
  }
  const mimeType = /\.wav$/i.test(file.name)
    ? 'audio/wav'
    : /\.mp3$/i.test(file.name)
      ? 'audio/mpeg'
      : 'audio/mp4'
  const durationSec = await probeAudioDuration(file)
  if (durationSec !== null && durationSec < 5) {
    throw new Error(
      t('assistant.voice.form.cloneDurationShort', { seconds: formatDuration(durationSec * 1_000) }),
    )
  }
  if (durationSec !== null && durationSec > 60) {
    throw new Error(
      t('assistant.voice.form.cloneDurationLong', { seconds: formatDuration(durationSec * 1_000) }),
    )
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  return { fileName: file.name, base64: bytesToBase64(bytes), bytes: file.size, mimeType, durationSec }
}

/**
 * 阿里云复刻：参考音频（文件或公网 URL）+ 前缀 + 目标模型。
 *
 * 目标模型只列官方支持复刻、且本插件能合成的 CosyVoice 系列；复刻音色与
 * 模型绑定，创建后在「音色管理」里等待部署完成即可。
 */
function AliyunCloneDialog(props: {
  readonly t: TranslateFn
  readonly state: VoicesState
  readonly onClose: () => void
  readonly onCreated: () => void
}): JSX.Element {
  const { t, state } = props
  const initialModel = isCloneModel(state.defaultModel) ? state.defaultModel : 'cosyvoice-v2'
  const [targetModel, setTargetModel] = useState<string>(initialModel)
  const [name, setName] = useState('')
  const [source, setSource] = useState<'file' | 'url'>('file')
  const [audio, setAudio] = useState<AudioUpload | null>(null)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const maxAudio = state.catalog?.limits.maxAudioBytes ?? 10 * 1024 * 1024
  const modelOptions: readonly FilterOption[] = ALIYUN_CLONE_MODELS.map((id) => ({ id, label: id }))
  const durationWarning =
    audio?.durationSec !== undefined &&
    audio.durationSec !== null &&
    (audio.durationSec < 10 || audio.durationSec > 20)

  const pick = async (file: File): Promise<void> => {
    try {
      const upload = await readCloneAudio(file, maxAudio, t)
      setAudio(upload)
      setError(null)
    } catch (cause: unknown) {
      setAudio(null)
      setError(actionErrorText(cause, t))
    }
  }

  const submit = (): void => {
    if (name.trim() === '') {
      setError(t('assistant.voice.form.error.nameRequired'))
      return
    }
    if (!isCloneModel(targetModel)) {
      setError(t('assistant.voice.form.cloneModelInvalid'))
      return
    }
    if (source === 'file') {
      if (audio === null) {
        setError(t('assistant.voice.form.error.audioRequired'))
        return
      }
    } else {
      const value = url.trim()
      if (value === '') {
        setError(t('assistant.voice.form.error.audioRequired'))
        return
      }
      let parsed: URL
      try {
        parsed = new URL(value)
      } catch {
        setError(t('assistant.voice.form.cloneUrlInvalid'))
        return
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setError(t('assistant.voice.form.cloneUrlInvalid'))
        return
      }
    }
    setBusy(true)
    setError(null)
    void (async () => {
      try {
        await state.onCreateCloud({
          name: name.trim(),
          targetModel,
          audio:
            source === 'file' && audio !== null
              ? { fileName: audio.fileName, base64: audio.base64, mimeType: audio.mimeType }
              : { fileName: '', base64: '' },
          ...(source === 'url' ? { url: url.trim() } : {}),
        })
        props.onCreated()
      } catch (cause: unknown) {
        const message = actionErrorText(cause, t)
        // 阿里云在参考音频里检测不到人声时只回 request asr failed，翻成人话。
        setError(/request asr failed|asr failed/i.test(message) ? t('assistant.voice.form.cloneAsrFailed') : message)
      } finally {
        setBusy(false)
      }
    })()
  }

  return (
    <Modal
      open
      onClose={props.onClose}
      className="assistant-clone-modal"
      title={t('assistant.voice.manage.cloneCloud')}
      closeLabel={t('assistant.voice.close')}
      description={t('assistant.voice.form.cloneHint')}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose} disabled={busy}>
            {t('assistant.voice.cancel')}
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {busy ? t('assistant.voice.form.submitting') : t('assistant.voice.form.clone')}
          </Button>
        </>
      }
    >
      <div className="assistant-form-grid">
        <Field label={t('assistant.voice.form.targetModel')} htmlFor="assistant-clone-model">
          <FilterableSelect
            t={t}
            id="assistant-clone-model"
            value={targetModel}
            placeholder="cosyvoice-v3.5-plus"
            options={modelOptions}
            empty={t('assistant.voice.form.cloneModelEmpty')}
            onSelect={(id) => {
              setTargetModel(id)
              setError(null)
            }}
          />
          <span className="assistant-field-hint">{t('assistant.voice.form.cloneModelHint')}</span>
        </Field>
        <Field label={t('assistant.voice.form.name')} htmlFor="assistant-clone-name">
          <Input
            id="assistant-clone-name"
            value={name}
            maxLength={80}
            placeholder={t('assistant.voice.form.cloneNamePlaceholder')}
            onChange={(event) => {
              setName(event.target.value)
              setError(null)
            }}
          />
          <span className="assistant-field-hint">{t('assistant.voice.form.cloneNameHint')}</span>
        </Field>
        <Field label={t('assistant.voice.form.audio')} wide>
          <SegmentedControl<'file' | 'url'>
            id="assistant-clone-source"
            label={t('assistant.voice.form.audio')}
            value={source}
            options={[
              { value: 'file', label: t('assistant.voice.form.cloneSourceFile') },
              { value: 'url', label: t('assistant.voice.form.cloneSourceUrl') },
            ]}
            onChange={(next) => {
              setSource(next)
              setError(null)
            }}
          />
          {source === 'file' ? (
            <AudioDropzone
              t={t}
              file={audio}
              accept=".wav,.mp3,.m4a,audio/wav,audio/mpeg,audio/mp4"
              hint={t('assistant.voice.form.cloneAudioHint', { size: formatBytes(maxAudio) })}
              warning={
                durationWarning && audio?.durationSec !== undefined && audio.durationSec !== null
                  ? t('assistant.voice.form.cloneDurationWarn', {
                      seconds: formatDuration(audio.durationSec * 1_000),
                    })
                  : null
              }
              disabled={busy}
              onFile={(file) => {
                void pick(file)
              }}
              onClear={() => setAudio(null)}
            />
          ) : (
            <>
              <Input
                value={url}
                placeholder="https://…/reference.mp3"
                onChange={(event) => setUrl(event.target.value)}
              />
              <span className="assistant-field-hint">{t('assistant.voice.form.cloneUrlHint')}</span>
            </>
          )}
        </Field>
      </div>
      {error !== null && (
        <p className="assistant-field-error" role="alert">
          {error}
        </p>
      )}
      <p className="assistant-field-hint">
        {t('assistant.voice.form.cloneBindingHint', { model: targetModel })}
      </p>
      <p className="assistant-field-hint">{t('assistant.voice.form.cloudHint')}</p>
    </Modal>
  )
}

/** 改名：平台没有接口，二次确认后由宿主如实返回。 */
function RenameDialog(props: {
  readonly t: TranslateFn
  readonly state: VoicesState
  readonly entry: VoiceCatalogEntry
  readonly onClose: () => void
  readonly onToast: (text: string) => void
}): JSX.Element {
  const { t, state, entry } = props
  const [name, setName] = useState(entry.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = (): void => {
    if (name.trim() === '') {
      setError(t('assistant.voice.form.error.nameRequired'))
      return
    }
    setBusy(true)
    setError(null)
    void (async () => {
      try {
        await state.onRenameCloud(entry.id, name.trim())
        props.onToast(t('assistant.voice.manage.renamed'))
        props.onClose()
      } catch (cause: unknown) {
        setError(actionErrorText(cause, t))
      } finally {
        setBusy(false)
      }
    })()
  }

  return (
    <Modal
      open
      onClose={props.onClose}
      title={t('assistant.voice.form.renameTitle')}
      closeLabel={t('assistant.voice.close')}
      description={t('assistant.voice.form.renameHint')}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose} disabled={busy}>
            {t('assistant.voice.cancel')}
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {busy ? t('assistant.voice.form.saving') : t('assistant.voice.confirm')}
          </Button>
        </>
      }
    >
      <Field label={t('assistant.voice.form.name')}>
        <Input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
      </Field>
      {error !== null && (
        <p className="assistant-field-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

/** 重新部署：平台没有接口，二次确认后如实提示。 */
function RedeployDialog(props: {
  readonly t: TranslateFn
  readonly state: VoicesState
  readonly entry: VoiceCatalogEntry
  readonly onClose: () => void
  readonly onToast: (text: string) => void
}): JSX.Element {
  const { t, state, entry } = props
  const [model, setModel] = useState(entry.model ?? state.defaultModel)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = (): void => {
    if (model.trim() === '') {
      setError(t('assistant.voice.form.error.modelRequired'))
      return
    }
    setBusy(true)
    setError(null)
    void (async () => {
      try {
        await state.onRedeployCloud(entry.id, model.trim())
        props.onToast(t('assistant.voice.manage.redeployed'))
        props.onClose()
      } catch (cause: unknown) {
        setError(actionErrorText(cause, t))
      } finally {
        setBusy(false)
      }
    })()
  }

  return (
    <Modal
      open
      onClose={props.onClose}
      title={t('assistant.voice.form.redeployTitle')}
      closeLabel={t('assistant.voice.close')}
      description={t('assistant.voice.form.redeployHint')}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose} disabled={busy}>
            {t('assistant.voice.cancel')}
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {busy ? t('assistant.voice.form.saving') : t('assistant.voice.confirm')}
          </Button>
        </>
      }
    >
      <Field label={t('assistant.voice.form.targetModel')}>
        <Input
          value={model}
          placeholder="cosyvoice-v2"
          onChange={(event) => setModel(event.target.value)}
        />
      </Field>
      {error !== null && (
        <p className="assistant-field-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

/** 删除：二次确认；失败显示平台原因，不留本地假删除。 */
function DeleteDialog(props: {
  readonly t: TranslateFn
  readonly state: VoicesState
  readonly entry: VoiceCatalogEntry
  readonly onClose: () => void
  readonly onToast: (text: string) => void
}): JSX.Element {
  const { t, state, entry } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = (): void => {
    setBusy(true)
    setError(null)
    void (async () => {
      try {
        if (entry.provider === 'aliyun') await state.onDeleteCloud(entry.id)
        else await state.onDeleteLocal(entry.id)
        props.onToast(t('assistant.voice.manage.deleted'))
        props.onClose()
      } catch (cause: unknown) {
        setError(actionErrorText(cause, t))
      } finally {
        setBusy(false)
      }
    })()
  }

  return (
    <Modal
      open
      onClose={props.onClose}
      title={t('assistant.voice.form.deleteTitle')}
      closeLabel={t('assistant.voice.close')}
      description={t('assistant.voice.form.deleteBody', { name: voiceName(entry) })}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose} disabled={busy}>
            {t('assistant.voice.cancel')}
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {busy ? t('assistant.voice.form.deleting') : t('assistant.voice.delete')}
          </Button>
        </>
      }
    >
      {error !== null && (
        <p className="assistant-field-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

/** 表单里的一个字段。给了 htmlFor 时用真正的 label，让输入框能被读屏正确识别。 */
function Field(props: {
  readonly label: string
  readonly wide?: boolean
  readonly htmlFor?: string
  readonly children: ReactNode
}): JSX.Element {
  return (
    <div className={`assistant-field${props.wide === true ? ' is-wide' : ''}`}>
      {props.htmlFor === undefined ? (
        <span className="assistant-field-label">{props.label}</span>
      ) : (
        <label className="assistant-field-label" htmlFor={props.htmlFor}>
          {props.label}
        </label>
      )}
      {props.children}
    </div>
  )
}
