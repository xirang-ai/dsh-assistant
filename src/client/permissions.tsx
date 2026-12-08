/**
 * 权限管理分区：档位、九组能力开关与沙箱范围。
 *
 * 面板只提交「用户改了什么」，其余状态由宿主算好下发：档位决定生效工具，
 * 分组只在自定义档里可改。文案全部走字典（R26）。
 *
 * @module
 */
import {
  Button,
  SegmentedControl,
  StateDot,
  Switch,
  Tag,
  TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { JSX } from 'react'

import { PERMISSION_GROUPS, PERMISSION_GROUP_IDS } from '../permissions/catalog.ts'
import type {
  PermissionGroupId,
  PermissionSandbox,
  PermissionTier,
  PermissionView,
} from '../permissions/types.ts'
import type { TranslateFn } from './context.ts'

/** 设置页传入的三种形态。 */
export type PermissionsState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready'
      readonly view: PermissionView
      readonly saving: boolean
      readonly error: string | null
      readonly onSelectTier: (tier: PermissionTier) => void
      readonly onToggleGroup: (id: PermissionGroupId, next: boolean) => void
      readonly onSelectSandbox: (sandbox: PermissionSandbox) => void
      readonly onClearDenials: () => void
    }

/** 分组说明的字典键前缀。 */
function groupKey(id: PermissionGroupId): string {
  return `assistant.settings.permissions.group.${id}`
}

/** 把 ISO 时间换成本地可读格式；解析失败时原样显示，不吞掉信息。 */
function formatUpdated(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString()
}

/** 分组里展示的工具名；`mcp__*` 这类前缀转成人话。 */
function describeTools(tools: readonly string[]): string {
  return tools
    .map((tool) => (tool === 'mcp__*' ? 'mcp__*' : tool))
    .join(' · ')
}

/** 权限管理面板。 */
export function PermissionsPanel(props: {
  readonly t: TranslateFn
  readonly state: PermissionsState
}): JSX.Element {
  const { t, state } = props

  if (state.kind === 'loading') {
    return (
      <div className="assistant-inline-state" role="status">
        <StateDot state="ongoing" />
        <TextShimmer active>{t('assistant.panel.loading')}</TextShimmer>
      </div>
    )
  }

  if (state.kind === 'error') {
    return (
      <div className="assistant-notice" data-tone="danger" role="alert">
        <div className="assistant-notice-text">
          <p className="assistant-notice-title">{t('assistant.panel.errorTitle')}</p>
          <p className="assistant-notice-body">{state.message}</p>
        </div>
      </div>
    )
  }

  const { view } = state
  const { profile, resolution } = view
  const custom = profile.tier === 'custom'
  const presetGroups: readonly PermissionGroupId[] =
    profile.tier === 'butler' ? PERMISSION_GROUP_IDS : custom ? [] : ['filesRead', 'sessions', 'skills']
  const isOn = (id: PermissionGroupId): boolean =>
    custom ? profile.groups[id] : presetGroups.includes(id)
  const toolLabel =
    resolution.tools.length === 1 && resolution.tools[0] === '*'
      ? t('assistant.settings.permissions.effective.all')
      : t('assistant.settings.permissions.effective.count').replace(
          '{count}',
          String(resolution.tools.length),
        )

  return (
    <>
      <div className="assistant-permissions-block">
        <SegmentedControl<PermissionTier>
          id="assistant-permissions-tier"
          label={t('assistant.settings.permissions.tier.label')}
          value={profile.tier}
          disabled={state.saving}
          options={[
            { value: 'assistant', label: t('assistant.settings.permissions.tier.assistant') },
            { value: 'butler', label: t('assistant.settings.permissions.tier.butler') },
            { value: 'custom', label: t('assistant.settings.permissions.tier.custom') },
          ]}
          onChange={state.onSelectTier}
        />
        <p className="assistant-field-hint">
          {t(`assistant.settings.permissions.tier.${profile.tier}.hint`)}
        </p>
        <div className="assistant-permissions-summary">
          <span className="assistant-permissions-chip">
            <span className="assistant-permissions-chip-label">
              {t('assistant.settings.permissions.effective.sandbox')}
            </span>
            <Tag tone={resolution.sandbox === 'danger-full-access' ? 'danger' : 'quiet'}>
              {t(`assistant.settings.permissions.sandbox.${resolution.sandbox}`)}
            </Tag>
          </span>
          <span className="assistant-permissions-chip">
            <span className="assistant-permissions-chip-label">
              {t('assistant.settings.permissions.effective.tools')}
            </span>
            <Tag tone="quiet">{toolLabel}</Tag>
          </span>
        </div>
        <div className="assistant-notice" role="note">
          <div className="assistant-notice-text">
            <p className="assistant-notice-body">
              {t('assistant.settings.permissions.scopeNote')}
            </p>
          </div>
        </div>
        {profile.tier === 'assistant' && (
          <div className="assistant-notice" role="note">
            <div className="assistant-notice-text">
              <p className="assistant-notice-body">
                {t('assistant.settings.permissions.readLimit')}
              </p>
            </div>
          </div>
        )}
      </div>

      <div className="assistant-permissions-block">
        <div className="assistant-permissions-heading">
          <h3 className="assistant-permissions-title">
            {t('assistant.settings.permissions.groups.title')}
          </h3>
          <p className="assistant-permissions-description">
            {custom
              ? t('assistant.settings.permissions.groups.hint')
              : t('assistant.settings.permissions.groups.presetHint')}
          </p>
        </div>
        <ul className="assistant-permissions-list">
          {PERMISSION_GROUPS.map((group) => (
            <li className="assistant-permissions-row" key={group.id}>
              <div className="assistant-permissions-row-main">
                <Switch
                  checked={isOn(group.id)}
                  disabled={!custom || state.saving}
                  label={t(`${groupKey(group.id)}.label`)}
                  onChange={(next) => {
                    state.onToggleGroup(group.id, next)
                  }}
                />
                <div className="assistant-permissions-row-copy">
                  <span className="assistant-permissions-row-label">
                    {t(`${groupKey(group.id)}.label`)}
                  </span>
                  <span className="assistant-field-hint">{t(`${groupKey(group.id)}.hint`)}</span>
                </div>
              </div>
              <span className="assistant-permissions-tools" title={describeTools(group.tools)}>
                {describeTools(group.tools)}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="assistant-permissions-block">
        <div className="assistant-permissions-heading">
          <h3 className="assistant-permissions-title">
            {t('assistant.settings.permissions.sandbox.label')}
          </h3>
          <p className="assistant-permissions-description">
            {custom
              ? t('assistant.settings.permissions.sandbox.hint')
              : t('assistant.settings.permissions.sandbox.presetHint')}
          </p>
        </div>
        <SegmentedControl<PermissionSandbox>
          id="assistant-permissions-sandbox"
          label={t('assistant.settings.permissions.sandbox.label')}
          value={custom ? profile.sandbox : resolution.sandbox}
          disabled={!custom || state.saving}
          options={[
            {
              value: 'workspace-write',
              label: t('assistant.settings.permissions.sandbox.workspace-write'),
            },
            {
              value: 'danger-full-access',
              label: t('assistant.settings.permissions.sandbox.danger-full-access'),
            },
          ]}
          onChange={state.onSelectSandbox}
        />
      </div>

      <div className="assistant-permissions-block">
        <div className="assistant-permissions-heading">
          <h3 className="assistant-permissions-title">
            {t('assistant.settings.permissions.denials.title')}
          </h3>
          <p className="assistant-permissions-description">
            {t('assistant.settings.permissions.denials.hint')}
          </p>
        </div>
        {view.denials.length === 0 ? (
          <p className="assistant-field-hint">{t('assistant.settings.permissions.denials.empty')}</p>
        ) : (
          <>
            <ul className="assistant-permissions-list">
              {view.denials.map((denial) => (
                <li className="assistant-permissions-row" key={`${denial.at}-${denial.tool}`}>
                  <div className="assistant-permissions-row-main">
                    <div className="assistant-permissions-row-copy">
                      <span className="assistant-permissions-row-label">{denial.tool}</span>
                      <span className="assistant-field-hint">
                        {t('assistant.settings.permissions.denials.when').replace(
                          '{time}',
                          formatUpdated(denial.at),
                        )}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <div className="assistant-permissions-summary">
              <Button variant="ghost" onClick={state.onClearDenials} disabled={state.saving}>
                {t('assistant.settings.permissions.denials.clear')}
              </Button>
            </div>
          </>
        )}
      </div>

      {state.error === null ? null : (
        <div className="assistant-notice" data-tone="danger" role="alert">
          <div className="assistant-notice-text">
            <p className="assistant-notice-title">{t('assistant.panel.errorTitle')}</p>
            <p className="assistant-notice-body">{state.error}</p>
          </div>
        </div>
      )}

      <p className="assistant-permissions-updated">
        {view.updatedAt === ''
          ? t('assistant.settings.permissions.neverSaved')
          : t('assistant.settings.permissions.updated').replace('{time}', formatUpdated(view.updatedAt))}
        {state.saving ? ` · ${t('assistant.settings.permissions.saving')}` : ''}
      </p>
    </>
  )
}
