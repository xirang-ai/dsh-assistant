/**
 * 首页：一条占满屏幕的波形、左上三盏状态灯、左下角色选择、底部按住说话。
 *
 * 状态灯只画颜色，含义与异常原因都放在悬停说明里；角色选中后，这里的每一句话
 * 都由该角色的人设与音色回应。
 *
 * @module
 */
import {
  Button,
  IconChevronDownOutlineRegular,
  IconRefreshOutlineRegular,
  IconSettingsOutlineRegular,
  IconUsersOutlineRegular,
  Menu,
  Modal,
  StateDot,
  TextShimmer,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'

import type { ServiceId, ServiceStatusSnapshot } from '../cosyvoice/types.ts'
import type { Persona } from '../personas/types.ts'
import type { TranslateFn } from './context.ts'
import { PersonaAvatar } from './personas.tsx'
import type { SessionPhase, TranscriptTurn } from './voice-session.ts'
import { Waveform } from './waveform.tsx'

export interface HomeProps {
  readonly t: TranslateFn
  readonly snapshot: ServiceStatusSnapshot | null
  readonly personas: readonly Persona[]
  readonly persona: Persona | null
  readonly personasLoading: boolean
  readonly personasError: string | null
  readonly turns: readonly TranscriptTurn[]
  readonly phase: SessionPhase
  /** 这一轮正在调用的工具名；为空表示没有在跑工具。 */
  readonly activity: string | null
  readonly idleRemainingMs: number | null
  readonly micLevel: number
  readonly canPauseSession: boolean
  readonly error: string | null
  readonly onOpenSettings: () => void
  readonly onManagePersonas: () => void
  readonly onRefreshPersonas: () => void
  readonly onSelectPersona: (id: string) => void
  readonly onStart: () => void
  readonly onEnd: () => void
  readonly onPauseHistory: () => void
  readonly onResumeHistory: () => void
}

/** 三盏灯的顺序：合成、音色、识别。 */
const SERVICE_ORDER: readonly ServiceId[] = ['synthesis', 'timbre', 'asr']

/** 灯的说明：只报服务名与连接结论。 */
function lightLabel(t: TranslateFn, snapshot: ServiceStatusSnapshot, id: ServiceId): string {
  const probe = snapshot.services[id]
  const name = t(`assistant.cosyvoice.status.${id}`)
  const status = probe.state === 'green' ? t('assistant.home.lightOk') : t('assistant.home.lightBad')
  return `${name}：${status}`
}

/** 左上角三盏灯：只有颜色，含义在悬停说明里。 */
function ServiceLights(props: {
  readonly t: TranslateFn
  readonly snapshot: ServiceStatusSnapshot | null
  readonly onOpen: () => void
}): JSX.Element {
  const { t, snapshot } = props
  if (snapshot === null) {
    return (
      <div className="assistant-lights" role="group" aria-label={t('assistant.home.lights')}>
        {SERVICE_ORDER.map((id) => (
          <Tooltip key={id} label={t('assistant.cosyvoice.home.loading')}>
            <span className="assistant-light is-idle">
              <StateDot state="idle" aria-hidden="true" />
            </span>
          </Tooltip>
        ))}
      </div>
    )
  }
  return (
    <div className="assistant-lights" role="group" aria-label={t('assistant.home.lights')}>
      {SERVICE_ORDER.map((id) => {
        const probe = snapshot.services[id]
        const label = lightLabel(t, snapshot, id)
        return (
          <Tooltip key={id} label={label}>
            <button
              type="button"
              className={`assistant-light is-${probe.state}`}
              aria-label={label}
              onClick={props.onOpen}
            >
              <StateDot state={probe.state === 'green' ? 'done' : 'error'} aria-hidden="true" />
            </button>
          </Tooltip>
        )
      })}
    </div>
  )
}

const REFRESH_ID = 'assistant-persona-action-refresh'
const MANAGE_ID = 'assistant-persona-action-manage'
const STATE_ID = 'assistant-persona-state'

/** 底部提示的一句话。 */
function hintText(
  t: TranslateFn,
  phase: SessionPhase,
  idleRemainingMs: number | null,
  hasPersona: boolean,
  hasVoice: boolean,
  activity: string | null,
): string {
  if (!hasPersona) return t('assistant.home.needPersona')
  if (!hasVoice) return t('assistant.home.needVoice')
  switch (phase) {
    case 'opening':
      return t('assistant.session.opening')
    case 'greeting':
      return t('assistant.session.greeting')
    case 'listening':
      return idleRemainingMs === null
        ? t('assistant.session.listening')
        : t('assistant.session.listeningIdle', {
            seconds: String(Math.max(1, Math.ceil(idleRemainingMs / 1_000))),
          })
    case 'capturing':
      return t('assistant.session.capturing')
    case 'transcribing':
      return t('assistant.session.transcribing')
    case 'thinking':
      return activity === null
        ? t('assistant.session.thinking')
        : t('assistant.session.usingTool').replace('{tool}', activity)
    case 'synthesizing':
      return t('assistant.session.synthesizing')
    case 'speaking':
      return t('assistant.session.speaking')
    case 'paused':
      return t('assistant.session.paused')
    case 'closing':
      return t('assistant.session.ending')
    default:
      return t('assistant.session.startHint')
  }
}

/** 下拉里的一行角色：头像列固定宽度，名字与描述各占一行。 */
function PersonaOption(props: {
  readonly persona: Persona
  readonly t: TranslateFn
}): JSX.Element {
  const { persona, t } = props
  const role = persona.role.trim() === '' ? t('assistant.persona.noRole') : persona.role
  return (
    <span className="assistant-persona-option">
      <PersonaAvatar persona={persona} />
      <span className="assistant-persona-option-copy">
        <span className="assistant-persona-option-name">{persona.name}</span>
        <span className="assistant-persona-option-role">{role}</span>
      </span>
    </span>
  )
}

/** 空态/加载/失败：占同一个头像位，避免整列参差。 */
function PersonaPlaceholder(props: {
  readonly title: JSX.Element | string
  readonly detail?: string
}): JSX.Element {
  return (
    <span className="assistant-persona-option">
      <span className="assistant-persona-option-badge" aria-hidden="true">
        <IconUsersOutlineRegular size={16} />
      </span>
      <span className="assistant-persona-option-copy">
        <span className="assistant-persona-option-name">{props.title}</span>
        {props.detail === undefined ? null : (
          <span className="assistant-persona-option-role">{props.detail}</span>
        )}
      </span>
    </span>
  )
}

/** 首页。 */
export function Home(props: HomeProps): JSX.Element {
  const { t, personas, persona, phase, turns, onOpenSettings, onManagePersonas } = props
  const [menuOpen, setMenuOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  /** 键盘监听只装一次，回调从最新 props 里取。 */
  const propsRef = useRef(props)
  propsRef.current = props

  const items: Array<{
    id: string
    label: JSX.Element
    disabled?: boolean
  }> = personas.map((entry) => ({
    id: entry.id,
    label: <PersonaOption persona={entry} t={t} />,
  }))

  if (props.personasLoading && personas.length === 0) {
    items.push({
      id: STATE_ID,
      disabled: true,
      label: (
        <PersonaPlaceholder
          title={<TextShimmer active>{t('assistant.persona.loading')}</TextShimmer>}
        />
      ),
    })
  } else if (props.personasError !== null) {
    items.push({
      id: STATE_ID,
      disabled: true,
      label: (
        <PersonaPlaceholder
          title={t('assistant.persona.unavailable')}
          detail={props.personasError}
        />
      ),
    })
  } else if (personas.length === 0) {
    items.push({
      id: STATE_ID,
      disabled: true,
      label: (
        <PersonaPlaceholder
          title={t('assistant.persona.none')}
          detail={t('assistant.persona.noneHint')}
        />
      ),
    })
  }

  const footer = [
    { id: REFRESH_ID, icon: <IconRefreshOutlineRegular size={14} />, label: t('assistant.persona.refresh') },
    { id: MANAGE_ID, icon: <IconSettingsOutlineRegular size={14} />, label: t('assistant.persona.manage') },
  ]

  const choose = (id: string): void => {
    if (id === REFRESH_ID) {
      props.onRefreshPersonas()
      setMenuOpen(false)
      return
    }
    if (id === MANAGE_ID) {
      setMenuOpen(false)
      onManagePersonas()
      return
    }
    if (personas.some((entry) => entry.id === id)) {
      props.onSelectPersona(id)
      setMenuOpen(false)
    }
  }

  // 换角色就关掉上一个角色的聊天记录。
  useEffect(() => {
    setHistoryOpen(false)
  }, [persona?.id])

  // 空格只在关闭态开始会话；会话活跃时吞掉事件，不打断、不暂停、不结束。
  useEffect(() => {
    const isTyping = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false
      const tag = target.tagName.toLowerCase()
      return tag === 'input' || tag === 'textarea' || target.isContentEditable
    }
    const down = (event: KeyboardEvent): void => {
      if (event.code !== 'Space' || event.repeat || menuOpen) return
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      event.preventDefault()
      if (propsRef.current.phase === 'closed') propsRef.current.onStart()
    }
    window.addEventListener('keydown', down)
    return () => {
      window.removeEventListener('keydown', down)
    }
  }, [menuOpen])

  // 结束会话后，聊天记录弹窗不能再留着。
  useEffect(() => {
    if (phase === 'closed' || phase === 'closing') setHistoryOpen(false)
  }, [phase])

  const hasVoice = persona !== null && persona.voiceId !== ''
  const active = phase !== 'closed'
  const busy = active && phase !== 'paused'

  return (
    <div className="assistant-home">
      <div className="assistant-home-aura" aria-hidden="true" />
      <Waveform label={t('assistant.home.waveLabel')} />

      <header className="assistant-home-bar">
        <div className="assistant-home-leading">
          <ServiceLights t={t} snapshot={props.snapshot} onOpen={onOpenSettings} />
        </div>
        <Button
          variant="ghost"
          className="assistant-settings-button"
          aria-label={t('assistant.home.settings')}
          icon={<IconSettingsOutlineRegular size={18} />}
          onClick={onOpenSettings}
        />
      </header>

      <div className="assistant-home-bottom">
        <div className="assistant-home-voice">
          <div className="assistant-home-persona">
            <Menu
            open={menuOpen}
            side="top"
            align="start"
            className="assistant-voice-anchor"
            listClassName="assistant-voice-menu"
            selectedId={persona?.id}
            items={items}
            footer={footer}
            onClose={() => setMenuOpen(false)}
            onSelect={choose}
            anchor={
              <button
                type="button"
                className="assistant-voice-trigger"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <span className="assistant-voice-glyph" aria-hidden="true">
                  {persona === null ? (
                    <IconUsersOutlineRegular size={20} />
                  ) : (
                    <PersonaAvatar persona={persona} />
                  )}
                </span>
                <span className="assistant-voice-copy">
                  <span className="assistant-voice-name">
                    {persona === null ? t('assistant.persona.none') : persona.name}
                  </span>
                  <span className="assistant-voice-tone">
                    {persona === null
                      ? t('assistant.persona.noneHint')
                      : persona.role.trim() === ''
                        ? t('assistant.persona.noRole')
                        : persona.role}
                  </span>
                </span>
                <IconChevronDownOutlineRegular size={16} className="assistant-voice-chevron" />
              </button>
            }
            />
          </div>
          <Tooltip label={t('assistant.home.history')}>
            <button
              type="button"
              className="assistant-history-button"
              aria-label={t('assistant.home.history')}
              disabled={persona === null || !props.canPauseSession}
              onClick={() => {
                setMenuOpen(false)
                if (phase !== 'paused') props.onPauseHistory()
                setHistoryOpen(true)
              }}
            >
              <svg
                className="assistant-history-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 5h16v10.5H9.5L4 20V5Z" />
                <path d="M8 9h8M8 12.5h5" />
              </svg>
            </button>
          </Tooltip>
        </div>

        <div className="assistant-talk">
          <button
            type="button"
            className={`assistant-talk-key${busy ? ' is-active' : ''}`}
            disabled={!hasVoice || phase === 'closing'}
            aria-label={active ? t('assistant.session.end') : t('assistant.session.start')}
            onClick={() => {
              if (active) {
                props.onEnd()
              } else {
                props.onStart()
              }
            }}
          >
            <span
              className="assistant-mic-ring"
              style={{
                opacity: 0.18 + props.micLevel * 0.82,
                transform: `scale(${1 + props.micLevel * 0.45})`,
              }}
              aria-hidden="true"
            />
            <span className="assistant-talk-dot" aria-hidden="true" />
            {active ? t('assistant.session.end') : t('assistant.session.start')}
          </button>
          <p className={`assistant-talk-hint${busy ? ' is-busy' : ''}`}>
            {hintText(t, phase, props.idleRemainingMs, persona !== null, hasVoice, props.activity)}
          </p>
          {props.error === null ? null : (
            <p className="assistant-talk-error" role="alert">
              {props.error}
            </p>
          )}
        </div>

        <Modal
          open={historyOpen && persona !== null}
          onClose={() => {
            setHistoryOpen(false)
            if (phase === 'paused') props.onResumeHistory()
          }}
          title={t('assistant.home.historyTitle', { name: persona?.name ?? '' })}
          closeLabel={t('assistant.panel.close')}
          className="assistant-history-modal"
          footer={
            <Button
              variant="outline"
              onClick={() => {
                setHistoryOpen(false)
                if (phase === 'paused') props.onResumeHistory()
              }}
            >
              {t('assistant.home.historyClose')}
            </Button>
          }
        >
          <div className="assistant-history-list">
            {turns.length === 0 ? (
              <p className="assistant-history-empty">
                {persona !== null && persona.greeting.trim() !== ''
                  ? persona.greeting
                  : t('assistant.home.historyEmpty')}
              </p>
            ) : (
              turns.map((turn) => (
                <div className={`assistant-bubble is-${turn.role}`} key={turn.id}>
                  <p className="assistant-bubble-text">{turn.text}</p>
                  {turn.interrupted === true ? (
                    <p className="assistant-bubble-note">
                      {t('assistant.session.interrupted')}
                    </p>
                  ) : turn.note === undefined ? null : (
                    <p className="assistant-bubble-note">{turn.note}</p>
                  )}
                </div>
              ))
            )}
          </div>
        </Modal>

        <span className="assistant-home-version">
          {t('assistant.version', { version: __ASSISTANT_VERSION__ })}
        </span>
      </div>
    </div>
  )
}
