/**
 * 设置页的 Cosy Voice 分区：结果 → 输入 → 求助。
 *
 * 这里只做三件事：把草稿编辑成宿主能校验的形状、把宿主算好的快照画出来、
 * 把提示词交接给标准模式 Agent。**不探测、不算聚合、不判断 Python**
 * （AC7 / AC21）：所有结论都来自 `snapshot`。
 *
 * @module
 */
import {
  Button,
  DisclosureRow,
  IconChevronDownOutlineRegular,
  Input,
  MenuSurface,
  Modal,
  SegmentedControl,
  StateDot,
  Tag,
  TextShimmer,
  Toast,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useRef, useState } from 'react'
import type { JSX, ReactNode } from 'react'

import {
  DEFAULT_PORT,
  describeTargets,
  normalizeBaseUrl,
  validateDraft,
  maskApiKey,
} from '../cosyvoice/draft.ts'
import {
  type AsrProtocol,
  type CosyProvider,
  type DraftField,
  type ModelOption,
  type ProbeCode,
  type RuntimeInfo,
  type ServiceConfigDraft,
  type ServiceId,
  type ServiceProbe,
  type ServiceStatusSnapshot,
} from '../cosyvoice/types.ts'
import type { TranslateFn } from './context.ts'

/** 三个分区标题的顺序：与详设的三段布局一致。 */
const SERVICE_ORDER: readonly ServiceId[] = ['synthesis', 'timbre', 'asr']

/** 组件 props；草稿与快照都由页面持有。 */
export interface CosyVoiceSectionProps {
  readonly t: TranslateFn
  readonly draft: ServiceConfigDraft
  readonly snapshot: ServiceStatusSnapshot
  readonly prompt: string
  /** 正在探测（AC11：只是界面状态，不阻塞别的事）。 */
  readonly checking: boolean
  /** 探针失败的原话（网络中断、宿主拒绝之类）；成功时为 null。 */
  readonly error: string | null
  /** 草稿与宿主存下的配置是否不同。 */
  readonly dirty: boolean
  /** 宿主是否具备「新建标准模式会话」的能力（AC18）。 */
  readonly canHandoff: boolean
  /** 不能交接的原因；能交接时为 null。 */
  readonly handoffReason: string | null
  readonly onDraftChange: (next: ServiceConfigDraft) => void
  readonly onTest: () => void
  readonly onSave: () => void
  readonly onHandoff: () => void
}

/** 展示一个探针代码：先取专用变体，再取通用文案。 */
function probeText(t: TranslateFn, probe: ServiceProbe): string {
  if (probe.code === null) return t('assistant.cosyvoice.probe.ok')
  const specific = `assistant.cosyvoice.probe.${probe.code}.${probe.id}`
  const generic = `assistant.cosyvoice.probe.${probe.code}`
  const text = t(specific)
  if (text !== specific) return text
  if (probe.code === 'unauthorized' && probe.id === 'timbre') {
    const voiceOnly = t('assistant.cosyvoice.probe.unauthorized.voiceOnly')
    if (voiceOnly !== 'assistant.cosyvoice.probe.unauthorized.voiceOnly') return voiceOnly
  }
  return t(generic)
}

/** 上一轮检查是不是针对当前表单（只比宿主给的目标，不自算结论）。 */
function isStale(draft: ServiceConfigDraft, snapshot: ServiceStatusSnapshot): boolean {
  if (draft.provider !== snapshot.provider) return true
  if (snapshot.checkedAt === null) return false
  const targets = describeTargets(draft)
  return SERVICE_ORDER.some((id) => snapshot.services[id].target !== targets[id])
}

/** 时间戳 → `HH:mm:ss`；不是今天再加 `MM-DD`。 */
function formatCheckedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number): string => String(value).padStart(2, '0')
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  const sameDay = new Date().toDateString() === date.toDateString()
  return sameDay ? time : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
}

/** 安装命令只按宿主平台选一条，避免把三种平台一起糊上去。 */
function installCommand(t: TranslateFn, platform: string): string {
  if (platform === 'win32') return t('assistant.cosyvoice.runtime.cmd.win')
  if (platform === 'linux') return t('assistant.cosyvoice.runtime.cmd.linux')
  return t('assistant.cosyvoice.runtime.cmd.mac')
}

/** 一行表单：标题、控件、提示、校验错误。 */
export function Field(props: {
  readonly id: string
  readonly label: string
  readonly hint?: string
  readonly error?: string
  readonly children: ReactNode
}): JSX.Element {
  return (
    <div className="assistant-field">
      <label className="assistant-field-label" htmlFor={props.id}>
        {props.label}
      </label>
      {props.children}
      {props.error !== undefined ? (
        <p className="assistant-field-error">{props.error}</p>
      ) : props.hint !== undefined ? (
        <p className="assistant-field-hint">{props.hint}</p>
      ) : null}
    </div>
  )
}

/** 一个可输入过滤的下拉项。 */
export interface FilterOption {
  readonly id: string
  readonly label: string
  /** 额外的搜索词（例如音色 id）；不显示。 */
  readonly keywords?: string
}

/**
 * 可输入过滤的下拉。
 *
 * 官方 primitives 里没有 Combobox/Select：`Input` 只有前置图标，`Menu` 只能当
 * 纯菜单用。这里用 Input（负责显示与过滤）+ 箭头按钮 + MenuSurface（负责材质
 * 与层级）拼一个，键盘支持 ↑/↓/Enter/Escape。
 *
 * 过滤时先显示匹配项；`allowCustom` 时最后多一行「使用输入值」，用于业务空间
 * 这类无法预先枚举的 ID。
 */
export function FilterableSelect(props: {
  readonly t: TranslateFn
  readonly id: string
  readonly value: string
  readonly placeholder: string
  readonly options: readonly FilterOption[]
  readonly empty: string
  readonly allowCustom?: boolean
  readonly onSelect: (id: string) => void
  readonly onBlur?: () => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const rootRef = useRef<HTMLDivElement | null>(null)

  const selected = props.options.find((option) => option.id === props.value) ?? null
  const needle = query.trim().toLowerCase()
  const filtered =
    needle === ''
      ? props.options
      : props.options.filter((option) =>
          `${option.label} ${option.id} ${option.keywords ?? ''}`.toLowerCase().includes(needle),
        )
  const custom = (props.allowCustom ?? false) ? query.trim() : ''
  const canUseCustom =
    custom !== '' &&
    !props.options.some((option) => option.id === custom) &&
    !filtered.some((option) => option.id === custom)
  const rows: readonly (FilterOption & { readonly custom?: boolean })[] = canUseCustom
    ? [...filtered, { id: '__custom__', label: props.t('assistant.cosyvoice.option.useTyped', { value: custom }), custom: true }]
    : filtered

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (
        rootRef.current !== null &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false)
        setQuery('')
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open])

  useEffect(() => {
    setActive(0)
  }, [query, open])

  const openList = (): void => {
    setOpen(true)
    setQuery('')
  }
  const closeList = (): void => {
    setOpen(false)
    setQuery('')
  }
  const choose = (id: string): void => {
    props.onSelect(id === '__custom__' ? custom : id)
    closeList()
  }
  const commitActive = (): void => {
    if (rows.length === 0) return
    const row = rows[Math.min(active, rows.length - 1)]
    if (row !== undefined) choose(row.id)
  }

  return (
    <div className="assistant-combobox" ref={rootRef}>
      <div className={`assistant-combobox-control${open ? ' is-open' : ''}`}>
        <Input
          id={props.id}
          value={open ? query : (selected?.label ?? props.value)}
          placeholder={props.placeholder}
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${props.id}-listbox`}
          aria-autocomplete="list"
          onFocus={() => {
            if (!open) openList()
          }}
          onChange={(event) => {
            setQuery(event.target.value)
            setOpen(true)
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              if (!open) openList()
              else setActive((value) => Math.min(value + 1, Math.max(rows.length - 1, 0)))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setActive((value) => Math.max(value - 1, 0))
            } else if (event.key === 'Enter') {
              if (open) {
                event.preventDefault()
                commitActive()
              }
            } else if (event.key === 'Escape') {
              if (open) {
                event.preventDefault()
                closeList()
              }
            } else if (event.key === 'Tab') {
              closeList()
            }
          }}
          onBlur={() => {
            props.onBlur?.()
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          className="assistant-combobox-toggle"
          aria-label={props.t('assistant.cosyvoice.option.toggle')}
          aria-expanded={open}
          onClick={() => {
            if (open) closeList()
            else openList()
          }}
        >
          <IconChevronDownOutlineRegular />
        </Button>
      </div>
      {open && (
        <MenuSurface
          compact
          className="assistant-combobox-popover"
          id={`${props.id}-listbox`}
          role="listbox"
        >
          {rows.length === 0 ? (
            <p className="assistant-combobox-empty">{props.empty}</p>
          ) : (
            rows.map((row, index) => (
              <button
                key={row.id}
                type="button"
                role="option"
                aria-selected={!row.custom && row.id === props.value}
                className={`assistant-combobox-option${index === active ? ' is-active' : ''}`}
                onMouseDown={(event) => {
                  event.preventDefault()
                  choose(row.id)
                }}
                onMouseEnter={() => {
                  setActive(index)
                }}
              >
                <span className="assistant-combobox-option-label">{row.label}</span>
              </button>
            ))
          )}
        </MenuSurface>
      )}
    </div>
  )
}

/** 三盏灯。 */
function Lights(props: {
  readonly t: TranslateFn
  readonly snapshot: ServiceStatusSnapshot
  readonly checking: boolean
}): JSX.Element {
  return (
    <ul className="assistant-lights" aria-live="polite">
      {SERVICE_ORDER.map((id) => {
        const probe = props.snapshot.services[id]
        const green = probe.state === 'green'
        return (
          <li className="assistant-light" key={id}>
            <StateDot
              state={props.checking ? 'ongoing' : green ? 'done' : 'error'}
              aria-hidden="true"
            />
            <span className="assistant-light-name">{props.t(`assistant.cosyvoice.status.${id}`)}</span>
            <span className="assistant-light-state">
              {props.checking
                ? props.t('assistant.cosyvoice.status.checking')
                : props.t(
                    green
                      ? 'assistant.cosyvoice.status.green'
                      : 'assistant.cosyvoice.status.red',
                  )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** Python 环境一行；未检查时只提示「点测试」。 */
function RuntimeRow(props: {
  readonly t: TranslateFn
  readonly runtime: RuntimeInfo | null
  readonly onCopy: (command: string) => void
}): JSX.Element {
  const { t, runtime } = props
  if (runtime === null) {
    return (
      <div className="assistant-runtime" role="status">
        <StateDot state="idle" aria-hidden="true" />
        <span className="assistant-runtime-label">{t('assistant.cosyvoice.runtime.label')}</span>
        <span className="assistant-runtime-body">{t('assistant.cosyvoice.runtime.unchecked')}</span>
        <span className="assistant-runtime-hint">{t('assistant.cosyvoice.runtime.uncheckedHint')}</span>
      </div>
    )
  }
  if (runtime.ok) {
    return (
      <div className="assistant-runtime" role="status">
        <StateDot state="done" aria-hidden="true" />
        <span className="assistant-runtime-label">{t('assistant.cosyvoice.runtime.label')}</span>
        <span className="assistant-runtime-body">
          {t('assistant.cosyvoice.runtime.ready', {
            python: runtime.pythonVersion ?? '?',
            dashscope: runtime.dashscopeVersion ?? '?',
          })}
        </span>
      </div>
    )
  }
  const command = installCommand(t, runtime.platform)
  const installKey =
    runtime.code === 'missing-dashscope'
      ? 'assistant.cosyvoice.runtime.missing-dashscope'
      : `assistant.cosyvoice.runtime.${runtime.code}`
  return (
    <div className="assistant-runtime" data-tone="warn" role="status">
      <StateDot state="warning" aria-hidden="true" />
      <span className="assistant-runtime-label">{t('assistant.cosyvoice.runtime.label')}</span>
      <span className="assistant-runtime-body">{t(installKey)}</span>
      <p className="assistant-runtime-detail">{runtime.detail}</p>
      <p className="assistant-runtime-hint">
        {runtime.code === 'missing-dashscope'
          ? t('assistant.cosyvoice.runtime.dashscopeHint')
          : t('assistant.cosyvoice.runtime.installHint')}
      </p>
      {runtime.code === 'missing-dashscope' ? null : (
        <div className="assistant-command">
          <code className="assistant-mono">{command}</code>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              props.onCopy(command)
            }}
          >
            {t('assistant.cosyvoice.runtime.copyCommand')}
          </Button>
        </div>
      )}
    </div>
  )
}

/** 阿里云表单。 */
function AliyunForm(props: {
  readonly t: TranslateFn
  readonly draft: ServiceConfigDraft
  readonly snapshot: ServiceStatusSnapshot
  readonly checking: boolean
  readonly errors: Partial<Record<DraftField, string>>
  readonly touched: ReadonlySet<DraftField>
  readonly onTouch: (field: DraftField) => void
  readonly onToast: (message: string) => void
  readonly onPatch: (patch: Partial<ServiceConfigDraft['aliyun']>) => void
  /** 业务空间改变后立刻按新空间重拉模型。 */
  readonly onProbe: () => void
}): JSX.Element {
  const { t, draft, snapshot } = props
  const aliyun = draft.aliyun
  const [advanced, setAdvanced] = useState(false)
  const [revealKey, setRevealKey] = useState(false)
  const models = snapshot.models
  const asrModels = models.filter((model) => model.kind === 'asr')
  const intlGateway = /dashscope-intl/i.test(normalizeBaseUrl(aliyun.baseUrl))
  const showError = (field: DraftField): string | undefined =>
    props.touched.has(field) ? props.errors[field] : undefined
  const modelLabel = (model: ModelOption): string => model.id
  const detectedWorkspace = snapshot.workspace ?? null
  const workspaceOptions: readonly FilterOption[] = [
    { id: '', label: t('assistant.cosyvoice.aliyun.workspaceDefault') },
    ...(detectedWorkspace !== null && detectedWorkspace !== ''
      ? [
          {
            id: detectedWorkspace,
            label: t('assistant.cosyvoice.aliyun.workspaceDetected', { id: detectedWorkspace }),
          },
        ]
      : []),
    ...(aliyun.workspaceId !== '' && aliyun.workspaceId !== detectedWorkspace
      ? [{ id: aliyun.workspaceId, label: aliyun.workspaceId }]
      : []),
  ]
  const candidatesEmpty = (): string => {
    if (props.checking) return t('assistant.cosyvoice.option.loading')
    if (snapshot.runtime !== null && !snapshot.runtime.ok) {
      return t('assistant.cosyvoice.option.runtimeFirst')
    }
    return t('assistant.cosyvoice.option.empty')
  }
  return (
    <div className="assistant-form">
      <RuntimeRow
        t={t}
        runtime={snapshot.runtime}
        onCopy={(command) => {
          void copyText(
            command,
            t,
            'assistant.cosyvoice.runtime.copied',
            'assistant.cosyvoice.runtime.copyFailed',
            props.onToast,
          )
        }}
      />

      <Field
        id="cosy-asr-model"
        label={t('assistant.cosyvoice.aliyun.asrModel')}
        error={showError('asrModel')}
      >
        <FilterableSelect
          t={t}
          id="cosy-asr-model"
          value={aliyun.asrModel}
          placeholder={t('assistant.cosyvoice.aliyun.asrModelPlaceholder')}
          options={asrModels.map((model) => ({ id: model.id, label: modelLabel(model) }))}
          empty={candidatesEmpty()}
          allowCustom={asrModels.length === 0}
          onSelect={(id) => {
            props.onPatch({ asrModel: id })
            props.onTouch('asrModel')
          }}
          onBlur={() => {
            props.onTouch('asrModel')
          }}
        />
        {intlGateway && aliyun.asrModel.startsWith('paraformer-') ? (
          <p className="assistant-field-warn">
            <Tag tone="warning">{t('assistant.cosyvoice.aliyun.modelBeijingOnly')}</Tag>{' '}
            {t('assistant.cosyvoice.aliyun.modelBeijingOnlyHint')}
          </p>
        ) : null}
      </Field>

      <Field
        id="cosy-workspace"
        label={t('assistant.cosyvoice.aliyun.workspaceId')}
        hint={t('assistant.cosyvoice.aliyun.workspaceIdHint')}
        error={showError('workspaceId')}
      >
        <FilterableSelect
          t={t}
          id="cosy-workspace"
          value={aliyun.workspaceId}
          placeholder={t('assistant.cosyvoice.aliyun.workspaceIdPlaceholder')}
          options={workspaceOptions}
          empty={t('assistant.cosyvoice.option.noMatch')}
          allowCustom
          onSelect={(id) => {
            if (id === aliyun.workspaceId) return
            props.onPatch({ workspaceId: id })
            props.onTouch('workspaceId')
            props.onProbe()
          }}
          onBlur={() => {
            props.onTouch('workspaceId')
          }}
        />
      </Field>

      <Field
        id="cosy-api-key"
        label={t('assistant.cosyvoice.aliyun.apiKey')}
        error={showError('apiKey')}
        hint={
          aliyun.apiKey.trim() === ''
            ? t('assistant.cosyvoice.aliyun.apiKeyHint')
            : t('assistant.cosyvoice.aliyun.apiKeySaved', { mask: maskApiKey(aliyun.apiKey) })
        }
      >
        <div className="assistant-secret">
          <Input
            id="cosy-api-key"
            type={revealKey ? 'text' : 'password'}
            value={aliyun.apiKey}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('assistant.cosyvoice.aliyun.apiKeyPlaceholder')}
            onChange={(event) => {
              props.onPatch({ apiKey: event.target.value })
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={revealKey}
            onClick={() => {
              setRevealKey((value) => !value)
            }}
          >
            {t(revealKey ? 'assistant.cosyvoice.aliyun.apiKeyHide' : 'assistant.cosyvoice.aliyun.apiKeyShow')}
          </Button>
        </div>
      </Field>

      <DisclosureRow
        icon={<IconChevronDownOutlineRegular />}
        title={t('assistant.cosyvoice.aliyun.advanced')}
        open={advanced}
        expandable
        expandOnRowClick
        onToggle={() => {
          setAdvanced((value) => !value)
        }}
      >
        <Field
          id="cosy-base-url"
          label={t('assistant.cosyvoice.aliyun.baseUrl')}
          hint={t('assistant.cosyvoice.aliyun.baseUrlHint')}
          error={showError('baseUrl')}
        >
          <Input
            id="cosy-base-url"
            value={aliyun.baseUrl}
            placeholder={t('assistant.cosyvoice.aliyun.baseUrlPlaceholder')}
            onChange={(event) => {
              props.onPatch({ baseUrl: event.target.value })
            }}
            onBlur={() => {
              props.onTouch('baseUrl')
            }}
          />
        </Field>
        <Field
          id="cosy-python-path"
          label={t('assistant.cosyvoice.aliyun.pythonPath')}
          hint={t('assistant.cosyvoice.aliyun.pythonPathHint')}
          error={showError('pythonPath')}
        >
          <Input
            id="cosy-python-path"
            value={aliyun.pythonPath}
            placeholder={t('assistant.cosyvoice.aliyun.pythonPathPlaceholder')}
            onChange={(event) => {
              props.onPatch({ pythonPath: event.target.value })
            }}
            onBlur={() => {
              props.onTouch('pythonPath')
            }}
          />
        </Field>
        <p className="assistant-field-hint">{t('assistant.cosyvoice.aliyun.baseUrlWsHint')}</p>
      </DisclosureRow>
    </div>
  )
}

/** 私有部署表单。 */
function PrivateForm(props: {
  readonly t: TranslateFn
  readonly draft: ServiceConfigDraft
  readonly errors: Partial<Record<DraftField, string>>
  readonly touched: ReadonlySet<DraftField>
  readonly onTouch: (field: DraftField) => void
  readonly onPatch: (patch: Partial<ServiceConfigDraft['private']>) => void
}): JSX.Element {
  const { t, draft } = props
  const priv = draft.private
  const showError = (field: DraftField): string | undefined =>
    props.touched.has(field) ? props.errors[field] : undefined
  const parsePort = (raw: string): number => {
    const value = Number.parseInt(raw, 10)
    return Number.isFinite(value) ? value : DEFAULT_PORT
  }

  return (
    <div className="assistant-form">
      <div className="assistant-target">
        <p className="assistant-block-title">{t('assistant.cosyvoice.private.cosyTitle')}</p>
        <div className="assistant-field-row">
          <Field
            id="cosy-private-address"
            label={t('assistant.cosyvoice.form.address')}
            error={showError('cosyAddress')}
          >
            <Input
              id="cosy-private-address"
              value={priv.cosyVoice.address}
              placeholder={t('assistant.cosyvoice.form.addressPlaceholder')}
              onChange={(event) => {
                props.onPatch({
                  cosyVoice: { ...priv.cosyVoice, address: event.target.value },
                })
              }}
              onBlur={() => {
                props.onTouch('cosyAddress')
              }}
            />
          </Field>
          <Field
            id="cosy-private-port"
            label={t('assistant.cosyvoice.form.port')}
            error={showError('cosyPort')}
          >
            <Input
              id="cosy-private-port"
              value={String(priv.cosyVoice.port)}
              inputMode="numeric"
              onChange={(event) => {
                props.onPatch({
                  cosyVoice: { ...priv.cosyVoice, port: parsePort(event.target.value) },
                })
              }}
              onBlur={() => {
                props.onTouch('cosyPort')
              }}
            />
          </Field>
        </div>
        <p className="assistant-field-hint">{t('assistant.cosyvoice.private.modelHint')}</p>
      </div>

      <div className="assistant-target">
        <p className="assistant-block-title">{t('assistant.cosyvoice.private.asrTitle')}</p>
        <Field id="cosy-private-protocol" label={t('assistant.cosyvoice.form.protocol')}>
          <SegmentedControl
            id="cosy-private-protocol"
            label={t('assistant.cosyvoice.form.protocol')}
            value={priv.asr.protocol}
            options={[
              { value: 'http', label: t('assistant.cosyvoice.form.protocolHttp') },
              { value: 'ws', label: t('assistant.cosyvoice.form.protocolWs') },
            ]}
            onChange={(next: AsrProtocol) => {
              props.onPatch({ asr: { ...priv.asr, protocol: next } })
            }}
          />
        </Field>
        <div className="assistant-field-row">
          <Field
            id="cosy-private-asr-address"
            label={t('assistant.cosyvoice.form.address')}
            error={showError('asrAddress')}
          >
            <Input
              id="cosy-private-asr-address"
              value={priv.asr.address}
              placeholder={t('assistant.cosyvoice.form.addressPlaceholder')}
              onChange={(event) => {
                props.onPatch({ asr: { ...priv.asr, address: event.target.value } })
              }}
              onBlur={() => {
                props.onTouch('asrAddress')
              }}
            />
          </Field>
          <Field
            id="cosy-private-asr-port"
            label={t('assistant.cosyvoice.form.port')}
            error={showError('asrPort')}
          >
            <Input
              id="cosy-private-asr-port"
              value={String(priv.asr.port)}
              inputMode="numeric"
              onChange={(event) => {
                props.onPatch({ asr: { ...priv.asr, port: parsePort(event.target.value) } })
              }}
              onBlur={() => {
                props.onTouch('asrPort')
              }}
            />
          </Field>
        </div>
        <p className="assistant-field-hint">{t('assistant.cosyvoice.form.protocolHint')}</p>
      </div>

      <Field
        id="cosy-private-voice"
        label={t('assistant.cosyvoice.private.voice')}
        hint={t('assistant.cosyvoice.private.voiceHint')}
      >
        <Input
          id="cosy-private-voice"
          value={priv.voice}
          placeholder={t('assistant.cosyvoice.private.voicePlaceholder')}
          onChange={(event) => {
            props.onPatch({ voice: event.target.value })
          }}
        />
      </Field>
    </div>
  )
}

/** 复制文本并把结果如实说清楚（失败不能被静默吞掉）。 */
async function copyText(
  text: string,
  t: TranslateFn,
  okKey: string,
  failKey: string,
  report: (message: string) => void,
): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    report(t(okKey))
  } catch {
    report(t(failKey))
  }
}

/** Cosy Voice 分区主体。 */
export function CosyVoiceSection(props: CosyVoiceSectionProps): JSX.Element {
  const { t, draft, snapshot } = props
  const [touched, setTouched] = useState<ReadonlySet<DraftField>>(new Set())
  const [submitted, setSubmitted] = useState(false)
  const [toast, setToast] = useState<{ readonly key: number; readonly text: string } | null>(null)
  const [preview, setPreview] = useState(false)
  const [confirmSwitch, setConfirmSwitch] = useState<CosyProvider | null>(null)

  const validation = validateDraft(draft)
  const errors: Partial<Record<DraftField, string>> = {}
  for (const [field, key] of Object.entries(validation.errors) as [DraftField, string][]) {
    errors[field] = t(key)
  }
  const stale = isStale(draft, snapshot)
  const disabled = props.checking || (submitted && !validation.ok)
  const reds = SERVICE_ORDER.filter((id) => snapshot.services[id].state === 'red')

  const touch = (field: DraftField): void => {
    setTouched((current) => {
      if (current.has(field)) return current
      const next = new Set(current)
      next.add(field)
      return next
    })
  }
  const showResult = (message: string): void => {
    setToast({ key: Date.now(), text: message })
  }

  const switchProvider = (next: CosyProvider): void => {
    props.onDraftChange({ ...draft, provider: next })
  }

  const statusHint =
    draft.provider === 'aliyun'
      ? t('assistant.cosyvoice.status.aggregateHint')
      : t('assistant.cosyvoice.status.aggregateHintPrivate')

  return (
    <div
      className="assistant-cosy"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.shiftKey) {
          const target = event.target as HTMLElement
          if (target.tagName === 'TEXTAREA') return
          if (!validation.ok) {
            setSubmitted(true)
            return
          }
          event.preventDefault()
          props.onTest()
        }
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          if (validation.ok) props.onSave()
          else setSubmitted(true)
        }
      }}
    >
      <section className="assistant-pane-section" aria-labelledby="cosy-status-title">
        <div className="assistant-section-head">
          <h3 className="assistant-block-title" id="cosy-status-title">
            {t('assistant.cosyvoice.status.title')}
          </h3>
          {props.checking ? (
            <TextShimmer active className="assistant-checked-at">
              {t('assistant.cosyvoice.status.checking')}
            </TextShimmer>
          ) : (
            <span className="assistant-checked-at">
              {snapshot.checkedAt === null
                ? t('assistant.cosyvoice.status.neverChecked')
                : t('assistant.cosyvoice.status.checkedAt', {
                    time: formatCheckedAt(snapshot.checkedAt),
                  })}
            </span>
          )}
        </div>
        <Lights t={t} snapshot={snapshot} checking={props.checking} />
        {reds.length === 0 ? null : (
          <ul className="assistant-failures">
            {reds.map((id) => (
              <li key={id}>
                <span className="assistant-failure-name">{t(`assistant.cosyvoice.status.${id}`)}</span>
                <span className="assistant-failure-code">
                  {probeText(t, snapshot.services[id])}
                </span>
                <span className="assistant-failure-detail">{snapshot.services[id].detail}</span>
              </li>
            ))}
          </ul>
        )}
        {stale ? <p className="assistant-notice-inline">{t('assistant.cosyvoice.status.stale')}</p> : null}
        {props.dirty ? (
          <p className="assistant-notice-inline">{t('assistant.cosyvoice.notice.unsavedResult')}</p>
        ) : null}
        {props.error === null ? null : (
          <div className="assistant-notice" data-tone="danger">
            <p className="assistant-notice-title">{t('assistant.cosyvoice.notice.failed')}</p>
            <p className="assistant-notice-body">{props.error}</p>
          </div>
        )}
        <p className="assistant-field-hint">{statusHint}</p>
      </section>

      <section className="assistant-pane-section" aria-labelledby="cosy-input-title">
        <div className="assistant-section-head">
          <h3 className="assistant-block-title" id="cosy-input-title">
            {t('assistant.cosyvoice.input.title')}
          </h3>
        </div>
        <div className="assistant-provider">
          <SegmentedControl
            id="cosy-provider"
            label={t('assistant.cosyvoice.provider.label')}
            value={draft.provider}
            options={[
              { value: 'aliyun', label: t('assistant.cosyvoice.provider.aliyun') },
              { value: 'private', label: t('assistant.cosyvoice.provider.private') },
            ]}
            onChange={(next: CosyProvider) => {
              if (next === draft.provider) return
              if (props.dirty) {
                setConfirmSwitch(next)
                return
              }
              switchProvider(next)
            }}
          />
          <p className="assistant-field-hint">{t('assistant.cosyvoice.provider.hint')}</p>
        </div>

        {draft.provider === 'aliyun' ? (
          <AliyunForm
            t={t}
            draft={draft}
            snapshot={snapshot}
            checking={props.checking}
            errors={errors}
            touched={submitted ? new Set(Object.keys(errors) as DraftField[]) : touched}
            onTouch={touch}
            onToast={showResult}
            onPatch={(patch) => {
              props.onDraftChange({ ...draft, aliyun: { ...draft.aliyun, ...patch } })
            }}
            onProbe={props.onTest}
          />
        ) : (
          <PrivateForm
            t={t}
            draft={draft}
            errors={errors}
            touched={submitted ? new Set(Object.keys(errors) as DraftField[]) : touched}
            onTouch={touch}
            onPatch={(patch) => {
              props.onDraftChange({ ...draft, private: { ...draft.private, ...patch } })
            }}
          />
        )}

        <div className="assistant-actions">
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() => {
              setSubmitted(true)
              if (!validation.ok) return
              props.onTest()
            }}
          >
            {props.checking ? t('assistant.cosyvoice.action.checking') : t('assistant.cosyvoice.action.test')}
          </Button>
          <Button
            variant="primary"
            disabled={disabled}
            onClick={() => {
              setSubmitted(true)
              if (!validation.ok) return
              props.onSave()
            }}
          >
            {props.checking ? t('assistant.cosyvoice.action.saving') : t('assistant.cosyvoice.action.save')}
          </Button>
        </div>
      </section>

      <section className="assistant-pane-section" aria-labelledby="cosy-assistant-title">
        <div className="assistant-section-head">
          <h3 className="assistant-block-title" id="cosy-assistant-title">
            {t('assistant.cosyvoice.assistant.title')}
          </h3>
          {reds.length > 0 ? <Tag tone="warning">{t('assistant.cosyvoice.assistant.hasRed')}</Tag> : null}
        </div>
        <p className="assistant-copy">{assistantDescription(t, draft, snapshot)}</p>
        <div className="assistant-actions">
          {props.canHandoff ? (
            <Button variant="primary" onClick={props.onHandoff}>
              {t('assistant.cosyvoice.assistant.cta')}
            </Button>
          ) : (
            <Tooltip label={props.handoffReason ?? t('assistant.cosyvoice.assistant.unavailable')}>
              {/* 禁用的按钮不派发鼠标事件，套一层 span 才能悬停出原因。 */}
              <span className="assistant-cta-guard">
                <Button variant="primary" disabled>
                  {t('assistant.cosyvoice.assistant.cta')}
                </Button>
              </span>
            </Tooltip>
          )}
          <Button variant="ghost" onClick={() => { setPreview(true) }}>
            {t('assistant.cosyvoice.assistant.copyOnly')}
          </Button>
        </div>
        <p className="assistant-field-hint">{t('assistant.cosyvoice.assistant.handoffHint')}</p>
      </section>

      <Modal
        open={preview}
        onClose={() => { setPreview(false) }}
        title={t('assistant.cosyvoice.assistant.modalTitle')}
        closeLabel={t('assistant.cosyvoice.assistant.close')}
        footer={
          <Button
            variant="primary"
            onClick={() => {
              void copyText(
                props.prompt,
                t,
                'assistant.cosyvoice.assistant.copied',
                'assistant.cosyvoice.assistant.copyFailed',
                showResult,
              )
            }}
          >
            {t('assistant.cosyvoice.assistant.copy')}
          </Button>
        }
      >
        <pre className="assistant-prompt-preview">{props.prompt}</pre>
      </Modal>

      <Modal
        open={confirmSwitch !== null}
        onClose={() => { setConfirmSwitch(null) }}
        title={t('assistant.cosyvoice.provider.switchTitle')}
        closeLabel={t('assistant.cosyvoice.assistant.close')}
        tone="warning"
        footer={
          <>
            <Button variant="ghost" onClick={() => { setConfirmSwitch(null) }}>
              {t('assistant.cosyvoice.provider.switchCancel')}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const next = confirmSwitch
                setConfirmSwitch(null)
                if (next !== null) switchProvider(next)
              }}
            >
              {t('assistant.cosyvoice.provider.switchConfirm')}
            </Button>
          </>
        }
      >
        <p>{t('assistant.cosyvoice.provider.switchBody')}</p>
      </Modal>

      {toast === null ? null : (
        <Toast
          key={toast.key}
          text={toast.text}
          onDone={() => { setToast(null) }}
        />
      )}
    </div>
  )
}

/** 求助说明按「哪一盏灯红了」选一句，避免永远同一段话。 */
function assistantDescription(
  t: TranslateFn,
  draft: ServiceConfigDraft,
  snapshot: ServiceStatusSnapshot,
): string {
  if (draft.provider === 'private') return t('assistant.cosyvoice.assistant.description.private')
  const codes = new Set<ProbeCode>()
  for (const id of SERVICE_ORDER) {
    const code = snapshot.services[id].code
    if (code !== null) codes.add(code)
  }
  if (codes.has('missing-runtime')) return t('assistant.cosyvoice.assistant.description.aliyunRuntime')
  if (codes.has('missing-credential')) return t('assistant.cosyvoice.assistant.description.aliyunCredential')
  if (codes.has('region-unsupported')) return t('assistant.cosyvoice.assistant.description.aliyunRegion')
  if (snapshot.services.timbre.code === 'unauthorized') {
    return t('assistant.cosyvoice.assistant.description.aliyunVoicePermission')
  }
  if (codes.has('not-configured')) return t('assistant.cosyvoice.assistant.description.aliyunUnconfigured')
  return t('assistant.cosyvoice.assistant.description.aliyun')
}
