/**
 * 音色目录的展示辅助：真实数据来自宿主，这里只负责把一条记录变成可读的
 * 名称、状态与一个纯装饰的波形图标。
 *
 * 不再保留内置占位音色：下拉与列表的数据源只能是 `VoiceCatalog.items`。
 *
 * @module
 */
import type { JSX } from 'react'

import type { TranslateFn } from './context.ts'
import type {
  VoiceCatalogEntry,
  VoiceDeploymentStatus,
  VoiceSynthesisMode,
  VoiceUnavailableReason,
} from '../voices/types.ts'

/** 四根竖线的相对高度。 */
export type VoiceShape = readonly [number, number, number, number]

/**
 * 从音色 id 派生一个稳定的装饰图形。
 * 同一个音色每次打开都长一样，换音色才换图形；它不表达任何真实声学特征。
 * @param id - 音色 id。
 */
export function voiceShape(id: string): VoiceShape {
  let hash = 2_166_136_261
  for (const char of id) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16_777_619)
  }
  const next = (): number => {
    hash = Math.imul(hash ^ (hash >>> 15), 2_246_822_519)
    hash ^= hash >>> 13
    return 0.28 + ((hash >>> 0) % 73) / 100
  }
  return [next(), next(), next(), next()]
}

/** 展示名：云端没有单独名称时用 id。 */
export function voiceName(entry: VoiceCatalogEntry): string {
  return entry.name.trim() === '' ? entry.id : entry.name
}

/** 一条音色的一句话副标题。 */
export function voiceSubtitle(t: TranslateFn, entry: VoiceCatalogEntry): string {
  if (entry.provider === 'aliyun') {
    const parts: string[] = []
    if (entry.model !== null && entry.model !== '') {
      parts.push(t('assistant.voice.detail.model', { model: entry.model }))
    }
    if (entry.status !== null) parts.push(statusLabel(t, entry.status))
    return parts.join(' · ')
  }
  if (entry.mode !== null) return modeLabel(t, entry.mode)
  return t('assistant.voice.source.local')
}

/** 合成模式文案。 */
export function modeLabel(t: TranslateFn, mode: VoiceSynthesisMode): string {
  return t(`assistant.voice.mode.${mode}`)
}

/** 云端部署状态文案；未知状态单独说明。 */
export function statusLabel(t: TranslateFn, status: VoiceDeploymentStatus): string {
  if (status === null) return t('assistant.voice.status.unknown')
  return t(`assistant.cosyvoice.voice.status.${status.toLowerCase()}`)
}

/** 不可用原因文案。 */
export function reasonLabel(t: TranslateFn, reason: VoiceUnavailableReason): string {
  return t(`assistant.voice.reason.${reason}`)
}

/** 字节数。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** 毫秒时长。 */
export function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`
}

/** 音色的装饰图形：四根高低不同的竖线，颜色跟随 `currentColor`。 */
export function VoiceGlyph(props: { readonly shape: VoiceShape }): JSX.Element {
  return (
    <span className="assistant-glyph" aria-hidden="true">
      {props.shape.map((height, index) => (
        <span
          key={index}
          className="assistant-glyph-bar"
          style={{ height: `${Math.round(height * 100)}%`, opacity: 0.45 + height * 0.55 }}
        />
      ))}
    </span>
  )
}
