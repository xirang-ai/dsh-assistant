/**
 * 设置页：左侧是四个分区，右侧是当前分区的内容。
 *
 * - Cosy Voice 是接入闭环（检查结果 / 服务配置 / AI 助手），状态由宿主算好后下发；
 * - 音色管理维护可用音色目录，状态由上层页面共享；
 * - 角色设定维护角色列表与编辑器，权限管理维护助手自己的档位与能力开关。
 *
 * @module
 */
import {
  Button,
  IconChevronLeftOutlineRegular,
  IconGaugeOutlineRegular,
  IconMicrophoneOutlineRegular,
  IconRefreshOutlineRegular,
  IconShieldOutlineRegular,
  IconUserOutlineRegular,
  StateDot,
  TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useRef, useState } from 'react'
import type { JSX, KeyboardEvent, ReactNode } from 'react'

import { sameDraft } from '../cosyvoice/draft.ts'
import type { ServiceConfigDraft, ServiceStatusSnapshot } from '../cosyvoice/types.ts'
import type { TranslateFn } from './context.ts'
import { CosyVoiceSection } from './cosyvoice.tsx'
import { PermissionsPanel } from './permissions.tsx'
import type { PermissionsState } from './permissions.tsx'
import { PersonasPanel } from './personas.tsx'
import type { PersonasState } from './personas.tsx'
import { VoicesPanel } from './voices-panel.tsx'
import type { VoicesState } from './voices-panel.tsx'

/** 设置分区。 */
export type SectionId = 'cosyvoice' | 'voices' | 'persona' | 'permissions'

/** Cosy Voice 分区的三种形态：读上一次结果 / 读失败 / 可以编辑。 */
export type CosyState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready'
      /** 用户正在编辑的草稿。 */
      readonly draft: ServiceConfigDraft
      /** 宿主存下的那一份；用来判断「有没有未保存的改动」。 */
      readonly savedDraft: ServiceConfigDraft
      readonly snapshot: ServiceStatusSnapshot
      readonly prompt: string
      readonly checking: boolean
      readonly error: string | null
      readonly canHandoff: boolean
      readonly handoffReason: string | null
      readonly onDraftChange: (next: ServiceConfigDraft) => void
      readonly onTest: () => void
      readonly onSave: () => void
      readonly onHandoff: () => void
    }

interface Section {
  readonly id: SectionId
  readonly labelKey: string
  readonly icon: JSX.Element
}

const SECTIONS: readonly Section[] = [
  { id: 'cosyvoice', labelKey: 'assistant.settings.cosyvoice.title', icon: <IconGaugeOutlineRegular size={16} /> },
  { id: 'voices', labelKey: 'assistant.settings.voices.title', icon: <IconMicrophoneOutlineRegular size={16} /> },
  { id: 'persona', labelKey: 'assistant.settings.persona.title', icon: <IconUserOutlineRegular size={16} /> },
  { id: 'permissions', labelKey: 'assistant.settings.permissions.title', icon: <IconShieldOutlineRegular size={16} /> },
]

export interface SettingsProps {
  readonly t: TranslateFn
  readonly section: SectionId
  readonly onSelectSection: (id: SectionId) => void
  readonly cosy: CosyState
  readonly voices: VoicesState
  readonly personas: PersonasState
  readonly permissions: PermissionsState
  readonly onRefresh: () => void
  readonly onBack: () => void
}

/** 设置页。 */
export function Settings(props: SettingsProps): JSX.Element {
  const { t, onRefresh, onBack } = props
  const { section: active, onSelectSection: setActive, cosy, voices } = props
  const [orientation, setOrientation] = useState<'vertical' | 'horizontal'>('vertical')
  const tabRefs = useRef<Partial<Record<SectionId, HTMLButtonElement | null>>>({})
  const settingsRef = useRef<HTMLDivElement | null>(null)
  const tabsRef = useRef<HTMLDivElement | null>(null)

  // 窄面板会把 rail 从左侧列表变成顶部横排；ARIA 的 orientation 要跟着版式走。
  // 读取实际 flex-direction，避免和 CSS 断点各写一份数字。
  useEffect(() => {
    const settings = settingsRef.current
    const tabs = tabsRef.current
    if (settings === null || tabs === null) return undefined
    const sync = (): void => {
      const next = getComputedStyle(tabs).flexDirection === 'row' ? 'horizontal' : 'vertical'
      setOrientation((current) => (current === next ? current : next))
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(settings)
    return () => {
      observer.disconnect()
    }
  }, [])

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = SECTIONS.findIndex((section) => section.id === active)
    let next = index
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      next = (index + 1) % SECTIONS.length
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      next = (index - 1 + SECTIONS.length) % SECTIONS.length
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = SECTIONS.length - 1
    } else {
      return
    }
    const target = SECTIONS[next]
    if (target === undefined) return
    event.preventDefault()
    setActive(target.id)
    tabRefs.current[target.id]?.focus()
  }

  return (
    <div className="assistant-settings" ref={settingsRef}>
      <aside className="assistant-settings-rail">
        <Button
          variant="ghost"
          size="sm"
          className="assistant-back-button"
          icon={<IconChevronLeftOutlineRegular size={16} />}
          onClick={onBack}
        >
          {t('assistant.settings.back')}
        </Button>

        <div className="assistant-settings-heading">
          <h1 className="assistant-settings-title">{t('assistant.settings.title')}</h1>
          <p className="assistant-settings-subtitle">{t('assistant.settings.subtitle')}</p>
        </div>

        <div
          ref={tabsRef}
          className="assistant-settings-tabs"
          role="tablist"
          aria-label={t('assistant.settings.nav')}
          aria-orientation={orientation}
          onKeyDown={onTabKeyDown}
        >
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              ref={(node) => {
                tabRefs.current[item.id] = node
              }}
              type="button"
              role="tab"
              id={`assistant-tab-${item.id}`}
              aria-selected={item.id === active}
              aria-controls="assistant-tabpanel"
              tabIndex={item.id === active ? 0 : -1}
              className={`assistant-settings-tab${item.id === active ? ' is-active' : ''}`}
              onClick={() => setActive(item.id)}
            >
              <span className="assistant-settings-tab-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span className="assistant-settings-tab-label">{t(item.labelKey)}</span>
            </button>
          ))}
        </div>
      </aside>

      <main
        className="assistant-settings-content"
        id="assistant-tabpanel"
        role="tabpanel"
        aria-labelledby={`assistant-tab-${active}`}
      >
        {active === 'cosyvoice' && <CosyVoicePane t={t} cosy={cosy} onRefresh={onRefresh} />}
        {active === 'voices' && <VoicesPanel t={t} state={voices} />}
        {active === 'persona' && <PersonasPanel t={t} state={props.personas} />}
        {active === 'permissions' && (
          <section className="assistant-pane" aria-labelledby="assistant-pane-permissions">
            <PaneHead
              id="assistant-pane-permissions"
              title={t('assistant.settings.permissions.title')}
              description={t('assistant.settings.permissions.description')}
            />
            <PermissionsPanel t={t} state={props.permissions} />
          </section>
        )}
      </main>
    </div>
  )
}

/** 每个分区顶部的标题与一句说明。 */
function PaneHead(props: {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly action?: ReactNode
}): JSX.Element {
  return (
    <header className="assistant-pane-head">
      <div className="assistant-pane-heading">
        <h2 className="assistant-pane-title" id={props.id}>
          {props.title}
        </h2>
        <p className="assistant-pane-description">{props.description}</p>
      </div>
      {props.action === undefined ? null : <div className="assistant-pane-action">{props.action}</div>}
    </header>
  )
}

/** Cosy Voice 分区：三盏灯、双链路配置与 AI 助手交接。 */
function CosyVoicePane(props: {
  readonly t: TranslateFn
  readonly cosy: CosyState
  readonly onRefresh: () => void
}): JSX.Element {
  const { t, cosy, onRefresh } = props

  return (
    <section className="assistant-pane" aria-labelledby="assistant-pane-cosyvoice">
      <PaneHead
        id="assistant-pane-cosyvoice"
        title={t('assistant.settings.cosyvoice.title')}
        description={t('assistant.settings.cosyvoice.description')}
        action={
          <Button
            variant="outline"
            size="sm"
            icon={<IconRefreshOutlineRegular size={14} />}
            onClick={onRefresh}
            disabled={cosy.kind === 'loading'}
          >
            {t('assistant.panel.refresh')}
          </Button>
        }
      />

      {cosy.kind === 'loading' && (
        <div className="assistant-inline-state" role="status">
          <StateDot state="ongoing" />
          <TextShimmer active>{t('assistant.panel.loading')}</TextShimmer>
        </div>
      )}

      {cosy.kind === 'error' && (
        <div className="assistant-notice" data-tone="danger" role="alert">
          <div className="assistant-notice-text">
            <p className="assistant-notice-title">{t('assistant.panel.errorTitle')}</p>
            <p className="assistant-notice-body">{cosy.message}</p>
          </div>
        </div>
      )}

      {cosy.kind === 'ready' && (
        <CosyVoiceSection
          t={t}
          draft={cosy.draft}
          snapshot={cosy.snapshot}
          prompt={cosy.prompt}
          checking={cosy.checking}
          error={cosy.error}
          dirty={!sameDraft(cosy.draft, cosy.savedDraft)}
          canHandoff={cosy.canHandoff}
          handoffReason={cosy.handoffReason}
          onDraftChange={cosy.onDraftChange}
          onTest={cosy.onTest}
          onSave={cosy.onSave}
          onHandoff={cosy.onHandoff}
        />
      )}
    </section>
  )
}
