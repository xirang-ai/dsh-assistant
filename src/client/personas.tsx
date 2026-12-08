/**
 * 角色设定：列表 + 新建/编辑表单。
 *
 * 列表数据来自宿主的 `assistant_personas`，没有前端 mock；首次启动由宿主播
 * 三条初始角色，之后这里的增删改都直接落库。表单把「怎么说话」（人设）与
 * 「用谁的声音说」（音色）绑在同一个角色上，首页选中角色即可对话。
 *
 * @module
 */
import {
  Button,
  IconPlusOutlineRegular,
  IconTrashOutlineRegular,
  Modal,
  TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, JSX } from 'react'

import type { LlmCatalog, Persona, PersonaInput } from '../remote/contract.ts'
import type { VoiceCatalog } from '../voices/types.ts'
import type { TranslateFn } from './context.ts'
import { Field, FilterableSelect } from './cosyvoice.tsx'

/** 列表与编辑器的数据契约。 */
export interface PersonasState {
  readonly items: readonly Persona[]
  readonly loading: boolean
  readonly error: string | null
  readonly catalog: VoiceCatalog | null
  readonly models: LlmCatalog | null
  /** 与音色管理里的「显示内置音色」开关保持一致。 */
  readonly showBuiltin: boolean
  readonly onRefresh: () => void
  readonly onRefreshModels: () => Promise<void>
  readonly onCreate: (input: PersonaInput) => Promise<void>
  readonly onUpdate: (persona: Persona) => Promise<void>
  readonly onDelete: (id: string) => Promise<void>
}

/** 空表单：新建角色时的起点。 */
function emptyDraft(provider: 'aliyun' | 'private'): PersonaInput {
  return {
    name: '',
    selfName: '',
    avatar: '',
    voiceProvider: provider,
    voiceId: '',
    voiceName: '',
    voiceModel: '',
    llmProvider: '',
    llmModel: '',
    role: '',
    personality: '',
    capability: '',
    speakingStyle: '',
    greeting: '',
  }
}

/** 把上传的图片缩成 128px 的方形 JPEG，避免把几 MB 原图写进库。 */
function shrinkAvatar(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => {
      reject(new Error('assistant: avatar could not be read'))
    }
    reader.onload = () => {
      const image = new Image()
      image.onerror = () => {
        reject(new Error('assistant: avatar is not an image'))
      }
      image.onload = () => {
        const canvas = document.createElement('canvas')
        canvas.width = 128
        canvas.height = 128
        const context = canvas.getContext('2d')
        if (context === null) {
          reject(new Error('assistant: canvas 2d context is unavailable'))
          return
        }
        const side = Math.min(image.width, image.height)
        context.drawImage(
          image,
          (image.width - side) / 2,
          (image.height - side) / 2,
          side,
          side,
          0,
          0,
          128,
          128,
        )
        resolve(canvas.toDataURL('image/jpeg', 0.82))
      }
      image.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

/** 头像：有图显示图，没有图显示昵称首字。 */
export function PersonaAvatar(props: {
  readonly persona: Pick<Persona, 'avatar' | 'name'>
}): JSX.Element {
  const { avatar, name } = props.persona
  if (avatar !== '') {
    return <img className="assistant-persona-avatar" src={avatar} alt="" />
  }
  const initial = name.trim().slice(0, 1) || '?'
  return (
    <span className="assistant-persona-avatar is-initial" aria-hidden="true">
      {initial}
    </span>
  )
}

/** 角色分区。 */
export function PersonasPanel(props: {
  readonly t: TranslateFn
  readonly state: PersonasState
}): JSX.Element {
  const { t, state } = props
  const [editing, setEditing] = useState<Persona | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Persona | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 打开分区时重取一次模型目录：用户可能刚在 DSH 里登录或补了密钥，
  // 页面启动时那一次读取已经过期了。
  useEffect(() => {
    void state.onRefreshModels()
  }, [state.onRefreshModels])

  const openEditor = (target: Persona | 'new'): void => {
    void state.onRefreshModels()
    setError(null)
    setEditing(target)
  }

  const close = (): void => {
    if (busy) return
    setEditing(null)
    setError(null)
  }

  return (
    <section className="assistant-pane" aria-labelledby="assistant-pane-persona">
      <header className="assistant-pane-head">
        <div className="assistant-pane-heading">
          <h2 className="assistant-pane-title" id="assistant-pane-persona">
            {t('assistant.settings.persona.title')}
          </h2>
          <p className="assistant-pane-description">
            {t('assistant.settings.persona.description')}
          </p>
        </div>
        <div className="assistant-pane-action">
          <Button
            variant="primary"
            size="sm"
            icon={<IconPlusOutlineRegular size={14} />}
            onClick={() => {
              openEditor('new')
            }}
          >
            {t('assistant.persona.create')}
          </Button>
        </div>
      </header>

      {state.loading && state.items.length === 0 ? (
        <div className="assistant-inline-state" role="status">
          <TextShimmer active>{t('assistant.panel.loading')}</TextShimmer>
        </div>
      ) : null}

      {state.error !== null ? (
        <div className="assistant-notice" data-tone="danger" role="alert">
          <div className="assistant-notice-text">
            <p className="assistant-notice-title">{t('assistant.panel.errorTitle')}</p>
            <p className="assistant-notice-body">{state.error}</p>
          </div>
        </div>
      ) : null}

      {!state.loading && state.error === null && state.items.length === 0 ? (
        <div className="assistant-empty">
          <span className="assistant-empty-icon" aria-hidden="true">
            <IconPlusOutlineRegular size={22} />
          </span>
          <div className="assistant-empty-copy">
            <p className="assistant-empty-title">{t('assistant.persona.emptyTitle')}</p>
            <p className="assistant-empty-body">{t('assistant.persona.emptyBody')}</p>
          </div>
        </div>
      ) : null}

      <div className="assistant-persona-list">
        {state.items.map((persona) => (
          <article className="assistant-persona-card" key={persona.id}>
            <PersonaAvatar persona={persona} />
            <div className="assistant-persona-copy">
              <div className="assistant-persona-title">
                <strong>{persona.name}</strong>
                <span className="assistant-persona-self">
                  {t('assistant.persona.selfLabel', { name: persona.selfName })}
                </span>
              </div>
              <p className="assistant-persona-role">
                {persona.role.trim() === ''
                  ? t('assistant.persona.noRole')
                  : persona.role}
              </p>
              <div className="assistant-persona-meta">
                <span>
                  {t('assistant.persona.voiceMeta', {
                    voice: persona.voiceName === '' ? t('assistant.persona.voiceUnset') : persona.voiceName,
                  })}
                </span>
                <span>
                  {t('assistant.persona.modelMeta', {
                    model:
                      persona.llmModel === ''
                        ? t('assistant.persona.modelAuto')
                        : `${persona.llmProvider}/${persona.llmModel}`,
                  })}
                </span>
              </div>
            </div>
            <div className="assistant-persona-actions">
              <Button variant="outline" size="sm" onClick={() => openEditor(persona)}>
                {t('assistant.persona.edit')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon={<IconTrashOutlineRegular size={14} />}
                aria-label={t('assistant.persona.delete')}
                onClick={() => setDeleting(persona)}
              />
            </div>
          </article>
        ))}
      </div>

      {editing !== null ? (
        <PersonaEditor
          t={t}
          state={state}
          persona={editing === 'new' ? null : editing}
          busy={busy}
          error={error}
          onClose={close}
          onSave={async (input) => {
            setBusy(true)
            setError(null)
            try {
              if (editing === 'new') await state.onCreate(input)
              else await state.onUpdate({ ...editing, ...input })
              setEditing(null)
            } catch (caught: unknown) {
              setError(caught instanceof Error ? caught.message : String(caught))
            } finally {
              setBusy(false)
            }
          }}
        />
      ) : null}

      <Modal
        open={deleting !== null}
        title={t('assistant.persona.deleteTitle')}
        description={t('assistant.persona.deleteBody', { name: deleting?.name ?? '' })}
        closeLabel={t('assistant.panel.close')}
        onClose={() => {
          if (!busy) setDeleting(null)
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)} disabled={busy}>
              {t('assistant.panel.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                const target = deleting
                if (target === null) return
                setBusy(true)
                void state
                  .onDelete(target.id)
                  .then(() => {
                    setDeleting(null)
                  })
                  .catch((caught: unknown) => {
                    setError(caught instanceof Error ? caught.message : String(caught))
                  })
                  .finally(() => {
                    setBusy(false)
                  })
              }}
            >
              {t('assistant.persona.delete')}
            </Button>
          </>
        }
      >
        <p className="assistant-modal-note">{t('assistant.persona.deleteHint')}</p>
      </Modal>
    </section>
  )
}

/** 新建 / 编辑表单。 */
function PersonaEditor(props: {
  readonly t: TranslateFn
  readonly state: PersonasState
  readonly persona: Persona | null
  readonly busy: boolean
  readonly error: string | null
  readonly onClose: () => void
  readonly onSave: (input: PersonaInput) => Promise<void>
}): JSX.Element {
  const { t, state, persona, busy, error, onClose, onSave } = props
  const [draft, setDraft] = useState<PersonaInput>(() =>
    persona === null
      ? emptyDraft(state.catalog?.provider ?? 'aliyun')
      : {
          name: persona.name,
          selfName: persona.selfName,
          avatar: persona.avatar,
          voiceProvider: persona.voiceProvider,
          voiceId: persona.voiceId,
          voiceName: persona.voiceName,
          voiceModel: persona.voiceModel,
          llmProvider: persona.llmProvider,
          llmModel: persona.llmModel,
          role: persona.role,
          personality: persona.personality,
          capability: persona.capability,
          speakingStyle: persona.speakingStyle,
          greeting: persona.greeting,
        },
  )
  const [nameError, setNameError] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setNameError(false)
  }, [persona])

  const patch = (next: Partial<PersonaInput>): void => {
    setDraft((current) => ({ ...current, ...next }))
  }

  // 「显示内置音色」关闭时，这里也不再列内置音色；已经绑定内置音色的角色
  // 仍保留当前项，否则编辑已有角色会显示成一串裸 id。
  const voices = (state.catalog?.items ?? []).filter(
    (entry) =>
      entry.usable &&
      (state.showBuiltin || entry.source !== 'builtin' || entry.id === draft.voiceId),
  )
  const providers = state.models?.providers ?? []
  const selectedProvider = providers.find((provider) => provider.id === draft.llmProvider)
  const models = selectedProvider?.models ?? []
  const modelHint =
    state.models === null || state.models.available === false
      ? t('assistant.persona.llmUnavailable')
      : providers.length === 0
        ? t('assistant.persona.llmEmpty')
        : selectedProvider === undefined
          ? t('assistant.persona.llmModelHint')
          : selectedProvider.error !== null
            ? t('assistant.persona.llmModelsFailed', { message: selectedProvider.error })
            : selectedProvider.models.length === 0
              ? t('assistant.persona.llmNoModels')
              : t('assistant.persona.llmModelHint')

  const submit = (): void => {
    if (draft.name.trim() === '') {
      setNameError(true)
      return
    }
    void onSave({ ...draft, name: draft.name.trim(), selfName: draft.selfName.trim() })
  }

  return (
    <Modal
      open
      className="assistant-persona-modal"
      title={persona === null ? t('assistant.persona.createTitle') : t('assistant.persona.editTitle')}
      description={t('assistant.persona.editorHint')}
      closeLabel={t('assistant.panel.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('assistant.panel.cancel')}
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {busy ? t('assistant.persona.saving') : t('assistant.panel.save')}
          </Button>
        </>
      }
    >
      <div className="assistant-persona-editor">
        <div className="assistant-persona-identity">
          <PersonaAvatar persona={draft} />
          <div className="assistant-persona-identity-actions">
            <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={busy}>
              {t('assistant.persona.avatarPick')}
            </Button>
            {draft.avatar === '' ? null : (
              <Button variant="ghost" size="sm" onClick={() => patch({ avatar: '' })} disabled={busy}>
                {t('assistant.persona.avatarClear')}
              </Button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="assistant-persona-file"
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file === undefined) return
                void shrinkAvatar(file)
                  .then((avatar) => {
                    patch({ avatar })
                  })
                  .catch(() => {
                    patch({ avatar: '' })
                  })
              }}
            />
          </div>
        </div>

        <div className="assistant-form-grid">
          <Field
            id="assistant-persona-name"
            label={t('assistant.persona.nameLabel')}
            error={nameError ? t('assistant.persona.nameRequired') : undefined}
          >
            <input
              id="assistant-persona-name"
              className="assistant-text-input"
              value={draft.name}
              maxLength={40}
              placeholder={t('assistant.persona.namePlaceholder')}
              onChange={(event) => {
                patch({ name: event.target.value })
                if (nameError) setNameError(false)
              }}
            />
          </Field>

          <Field id="assistant-persona-self" label={t('assistant.persona.selfNameLabel')}>
            <input
              id="assistant-persona-self"
              className="assistant-text-input"
              value={draft.selfName}
              maxLength={20}
              placeholder={t('assistant.persona.selfNamePlaceholder')}
              onChange={(event) => patch({ selfName: event.target.value })}
            />
          </Field>

          <Field
            id="assistant-persona-voice"
            label={t('assistant.persona.voiceLabel')}
            hint={
              voices.length === 0 ? t('assistant.persona.voiceEmpty') : t('assistant.persona.voiceHint')
            }
          >
            <FilterableSelect
              t={t}
              id="assistant-persona-voice"
              value={draft.voiceId}
              placeholder={t('assistant.persona.voicePlaceholder')}
              empty={t('assistant.persona.voiceEmpty')}
              options={voices.map((entry) => ({
                id: entry.id,
                label: entry.name,
                keywords: `${entry.id} ${entry.model ?? ''}`,
              }))}
              onSelect={(id) => {
                const entry = voices.find((item) => item.id === id)
                patch({
                  voiceId: id,
                  voiceName: entry?.name ?? id,
                  voiceModel: entry?.model ?? '',
                  voiceProvider: state.catalog?.provider ?? 'aliyun',
                })
              }}
            />
          </Field>

          <Field
            id="assistant-persona-provider"
            label={t('assistant.persona.llmProviderLabel')}
            hint={
              state.models === null || state.models.available === false
                ? t('assistant.persona.llmUnavailable')
                : providers.length === 0
                  ? t('assistant.persona.llmEmpty')
                  : undefined
            }
          >
            <FilterableSelect
              t={t}
              id="assistant-persona-provider"
              value={draft.llmProvider}
              placeholder={t('assistant.persona.llmProviderPlaceholder')}
              empty={t('assistant.persona.llmEmpty')}
              options={providers.map((provider) => ({
                id: provider.id,
                label: provider.name,
                keywords: provider.id,
              }))}
              onSelect={(id) => {
                const provider = providers.find((item) => item.id === id)
                patch({ llmProvider: id, llmModel: provider?.models[0]?.id ?? '' })
              }}
            />
          </Field>

          <Field
            id="assistant-persona-model"
            label={t('assistant.persona.llmModelLabel')}
            hint={modelHint}
          >
            <FilterableSelect
              t={t}
              id="assistant-persona-model"
              value={draft.llmModel}
              placeholder={t('assistant.persona.llmModelPlaceholder')}
              empty={t('assistant.persona.llmNoModels')}
              allowCustom
              options={models.map((model) => ({
                id: model.id,
                label: model.name,
                keywords: `${model.id} ${model.description}`,
              }))}
              onSelect={(id) => patch({ llmModel: id })}
            />
          </Field>

          <Field id="assistant-persona-greeting" label={t('assistant.persona.greetingLabel')} hint={t('assistant.persona.greetingHint')}>
            <input
              id="assistant-persona-greeting"
              className="assistant-text-input"
              value={draft.greeting}
              maxLength={120}
              placeholder={t('assistant.persona.greetingPlaceholder')}
              onChange={(event) => patch({ greeting: event.target.value })}
            />
          </Field>

          <div className="assistant-field is-wide">
            <label className="assistant-field-label" htmlFor="assistant-persona-role">
              {t('assistant.persona.roleLabel')}
            </label>
            <textarea
              id="assistant-persona-role"
              className="assistant-textarea"
              value={draft.role}
              maxLength={2000}
              placeholder={t('assistant.persona.rolePlaceholder')}
              onChange={(event) => patch({ role: event.target.value })}
            />
            <p className="assistant-field-hint">{t('assistant.persona.roleHint')}</p>
          </div>

          <div className="assistant-field is-wide">
            <label className="assistant-field-label" htmlFor="assistant-persona-personality">
              {t('assistant.persona.personalityLabel')}
            </label>
            <textarea
              id="assistant-persona-personality"
              className="assistant-textarea"
              value={draft.personality}
              maxLength={2000}
              placeholder={t('assistant.persona.personalityPlaceholder')}
              onChange={(event) => patch({ personality: event.target.value })}
            />
          </div>

          <div className="assistant-field is-wide">
            <label className="assistant-field-label" htmlFor="assistant-persona-capability">
              {t('assistant.persona.capabilityLabel')}
            </label>
            <textarea
              id="assistant-persona-capability"
              className="assistant-textarea"
              value={draft.capability}
              maxLength={2000}
              placeholder={t('assistant.persona.capabilityPlaceholder')}
              onChange={(event) => patch({ capability: event.target.value })}
            />
          </div>

          <div className="assistant-field is-wide">
            <label className="assistant-field-label" htmlFor="assistant-persona-style">
              {t('assistant.persona.styleLabel')}
            </label>
            <textarea
              id="assistant-persona-style"
              className="assistant-textarea"
              value={draft.speakingStyle}
              maxLength={2000}
              placeholder={t('assistant.persona.stylePlaceholder')}
              onChange={(event) => patch({ speakingStyle: event.target.value })}
            />
            <p className="assistant-field-hint">{t('assistant.persona.styleHint')}</p>
          </div>
        </div>

        {error === null ? null : (
          <div className="assistant-notice" data-tone="danger" role="alert">
            <p className="assistant-notice-body">{error}</p>
          </div>
        )}
      </div>
    </Modal>
  )
}
