/**
 * Remote 实现：面板能做的事。
 *
 * 服务本身不碰 UI：所有失败都折成可序列化的结果或带错误码的
 * {@link AssistantError}，文案由客户端按错误码本地化。
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import type { Config } from '../config.ts'
import type { CosyVoiceProbes } from '../cosyvoice/probe.ts'
import type { ProbeResult, ServiceConfigDraft, StatusReadResult } from '../cosyvoice/types.ts'
import { AssistantError } from '../errors.ts'
import type { ChatService, LlmCatalog } from '../llm/service.ts'
import type { DenialStore } from '../permissions/audit.ts'
import { resolvePermission } from '../permissions/catalog.ts'
import type { PermissionStore } from '../permissions/store.ts'
import type {
  PermissionDenial,
  PermissionPatch,
  PermissionProfile,
  PermissionView,
} from '../permissions/types.ts'
import type { PersonaService } from '../personas/service.ts'
import type {
  ChatReplyPayload,
  ChatReplyResult,
  Persona,
  PersonaInput,
  PersonaPatch,
} from '../personas/types.ts'
import type { SpeechPayload, SpeechResult, SpeechService } from '../speech/service.ts'
import type { AssistantDatabase } from '../store/db.ts'
import type { PreferenceStore, UiPreferences } from '../store/preferences.ts'
import type { AssistantRuntime } from '../runtime/assistant.ts'
import type {
  AssistantTurnCancel,
  AssistantTurnCancelResult,
  AssistantTurnHandle,
  AssistantTurnPoll,
  AssistantTurnSnapshot,
  AssistantTurnStart,
} from '../runtime/types.ts'
import type { VoiceService } from '../voices/service.ts'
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
  VoiceCatalogQuery,
  VoiceMutationResult,
} from '../voices/types.ts'
import {
  NAMESPACE,
  SERVICE_KEY,
  type HealthPayload,
  type HealthResult,
  type OverviewPayload,
} from './contract.ts'

/** 支持的探针；未知名字原样回 `unknown`，便于面板提示配置错误。 */
const PROBES = new Set(['database', 'filesystem'])

/**
 * 面板数据通道。
 *
 * 字段用普通属性而不是 `#` 私有字段：Cordis 调用方法时会把 service 包一层
 * `Object.create(this)`，私有字段不会随原型链继承。
 */
export class AssistantWorkbenchService extends TypertRemoteService {
  private readonly databaseRef: AssistantDatabase
  private readonly configRef: Config
  private readonly probesRef: CosyVoiceProbes
  private readonly voicesRef: VoiceService
  private readonly personasRef: PersonaService
  private readonly preferencesRef: PreferenceStore
  private readonly chatRef: ChatService
  private readonly speechRef: SpeechService
  private readonly permissionsRef: PermissionStore
  private readonly denialsRef: DenialStore
  private readonly runtimeRef: AssistantRuntime

  constructor(
    ctx: Context,
    database: AssistantDatabase,
    config: Config,
    probes: CosyVoiceProbes,
    voices: VoiceService,
    personas: PersonaService,
    preferences: PreferenceStore,
    chat: ChatService,
    speech: SpeechService,
    permissions: PermissionStore,
    denials: DenialStore,
    runtime: AssistantRuntime,
  ) {
    super(ctx, SERVICE_KEY, { namespace: NAMESPACE })
    this.databaseRef = database
    this.configRef = config
    this.probesRef = probes
    this.voicesRef = voices
    this.personasRef = personas
    this.preferencesRef = preferences
    this.chatRef = chat
    this.speechRef = speech
    this.permissionsRef = permissions
    this.denialsRef = denials
    this.runtimeRef = runtime
  }

  /** 首页快照；面板每次进入都重新拉。 */
  overviewGet(): OverviewPayload {
    return {
      pluginVersion: this.databaseRef.report.pluginVersion,
      startup: this.databaseRef.report,
      dataDir: this.databaseRef.dataDir,
      defaultLocale: this.configRef.defaultLocale,
    }
  }

  /** 一个探针对应一条可解释的结论，失败不抛错。 */
  overviewHealth(payload: HealthPayload): HealthResult {
    const probe = typeof payload?.probe === 'string' && payload.probe !== '' ? payload.probe : 'database'
    if (!PROBES.has(probe)) {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', `assistant: unknown probe "${probe}"`, {
        probe,
      })
    }
    if (probe === 'database') {
      const writable = this.databaseRef.report.writable
      return {
        ok: writable,
        probe,
        reason: writable ? null : 'schema is newer than this build supports',
      }
    }
    return { ok: true, probe, reason: null }
  }

  /** 上一次检查结果 + 当前生效的草稿；不触发任何探测（AC12）。 */
  statusRead(): StatusReadResult {
    const draft = this.probesRef.draft()
    const snapshot = this.probesRef.snapshot()
    return { snapshot, draft, session: this.configRef.session, prompt: this.probesRef.prompt(draft, snapshot) }
  }

  /** 用草稿测一次；不写配置，但会刷新结果（AC8）。 */
  async configTest(payload: ServiceConfigDraft): Promise<ProbeResult> {
    return this.probesRef.test(requireDraft(payload))
  }

  /** 存草稿再测一次（AC9）。 */
  async configSave(payload: ServiceConfigDraft): Promise<ProbeResult> {
    return this.probesRef.save(requireDraft(payload))
  }

  /** 当前 provider 的真实音色目录；首页下拉与管理页共用。 */
  async voiceCatalog(payload: VoiceCatalogQuery): Promise<VoiceCatalog> {
    const query = requireVoicePayload(payload)
    if (query.provider !== 'aliyun' && query.provider !== 'private') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: unknown voice provider')
    }
    return this.voicesRef.catalog(query)
  }

  /** 新增本地音色。 */
  async voiceLocalCreate(payload: LocalVoiceCreatePayload): Promise<VoiceMutationResult> {
    return this.voicesRef.createLocal(requireVoicePayload(payload))
  }

  /** 修改本地音色，或在服务变更后重新绑定。 */
  async voiceLocalUpdate(payload: LocalVoiceUpdatePayload): Promise<VoiceMutationResult> {
    return this.voicesRef.updateLocal(requireVoicePayload(payload))
  }

  /** 删除本地音色并清理音频。 */
  async voiceLocalDelete(payload: LocalVoiceDeletePayload): Promise<VoiceMutationResult> {
    return this.voicesRef.deleteLocal(requireVoicePayload(payload))
  }

  /** 提交阿里云复刻。 */
  async voiceCloudCreate(payload: CloudVoiceCreatePayload): Promise<VoiceMutationResult> {
    return this.voicesRef.createCloud(requireVoicePayload(payload))
  }

  /** 删除云端音色。 */
  async voiceCloudDelete(payload: CloudVoiceDeletePayload): Promise<VoiceMutationResult> {
    return this.voicesRef.deleteCloud(requireVoicePayload(payload))
  }

  /** 改名写插件本地的展示名，平台音色 ID 不变。 */
  async voiceCloudUpdate(payload: CloudVoiceUpdatePayload): Promise<VoiceMutationResult> {
    return this.voicesRef.updateCloud(requireVoicePayload(payload))
  }

  /** 平台没有重新部署接口时如实拒绝。 */
  async voiceCloudRedeploy(payload: CloudVoiceRedeployPayload): Promise<VoiceMutationResult> {
    return this.voicesRef.redeployCloud(requireVoicePayload(payload))
  }

  /** 按当前 provider 合成一段短文本。 */
  async voiceAudition(payload: AuditionPayload): Promise<AuditionResult> {
    return this.voicesRef.audition(requireVoicePayload(payload))
  }

  /** 面板偏好；缺省或损坏时回默认值。 */
  preferencesRead(): UiPreferences {
    return this.preferencesRef.read()
  }

  /** 保存面板偏好；只接受已知字段。 */
  preferencesSave(payload: {
    readonly showBuiltin?: unknown
    readonly personaId?: unknown
  }): UiPreferences {
    return this.preferencesRef.save(requireObject(payload, 'preferences'))
  }

  /** 全部角色；首次调用会播初始列表。 */
  personaList(): Persona[] {
    return this.personasRef.list()
  }

  /** 新建角色。 */
  personaCreate(payload: PersonaInput): Persona {
    return this.personasRef.create(requireObject(payload, 'persona') as PersonaInput)
  }

  /** 局部更新角色。 */
  personaUpdate(payload: PersonaPatch): Persona {
    const patch = requireObject(payload, 'persona') as PersonaPatch
    if (typeof patch.id !== 'string' || patch.id === '') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: persona id is required')
    }
    return this.personasRef.update(patch)
  }

  /** 删除角色。 */
  personaDelete(payload: { readonly id?: unknown }): { id: string } {
    const value = requireObject(payload, 'persona')
    if (typeof value.id !== 'string' || value.id === '') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: persona id is required')
    }
    return this.personasRef.remove(value.id)
  }

  /** 宿主已接入的 LLM provider 与模型。 */
  async modelsList(): Promise<LlmCatalog> {
    return this.chatRef.catalog()
  }

  /** 助手自己的权限档案与生效结果。 */
  permissionsRead(): PermissionView {
    return viewOf(this.permissionsRef.read(), this.denialsRef.recent())
  }

  /** 更新权限档案；只接受已知档位、分组与沙箱。 */
  permissionsSave(payload: PermissionPatch): PermissionView {
    const value = requireObject(payload, 'permissions') as PermissionPatch
    return viewOf(this.permissionsRef.save(value), this.denialsRef.recent())
  }

  /** 清空拦截记录；返回清空后的视图。 */
  permissionsClearDenials(): PermissionView {
    this.denialsRef.clear()
    return viewOf(this.permissionsRef.read(), this.denialsRef.recent())
  }

  /** 把一段录音转成文字。 */
  async speechRecognize(payload: SpeechPayload): Promise<SpeechResult> {
    return this.speechRef.recognize(requireObject(payload, 'speech') as SpeechPayload)
  }

  /** 开始一轮对话：立刻返回凭据，进度靠轮询。 */
  async turnStart(payload: AssistantTurnStart): Promise<AssistantTurnHandle> {
    const value = requireObject(payload, 'turn') as AssistantTurnStart
    if (typeof value.personaId !== 'string' || value.personaId === '') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: persona id is required')
    }
    if (typeof value.text !== 'string') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: turn text must be a string')
    }
    if (value.conversationId !== undefined && typeof value.conversationId !== 'string') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: conversation id must be a string')
    }
    return this.runtimeRef.start(value)
  }

  /** 读取一轮的进度。 */
  turnPoll(payload: AssistantTurnPoll): AssistantTurnSnapshot {
    const value = requireObject(payload, 'turn') as AssistantTurnPoll
    if (typeof value.turnId !== 'string' || value.turnId === '') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: turn id is required')
    }
    return this.runtimeRef.poll(value)
  }

  /** 中断一轮。 */
  turnCancel(payload: AssistantTurnCancel): AssistantTurnCancelResult {
    const value = requireObject(payload, 'turn') as AssistantTurnCancel
    if (typeof value.turnId !== 'string' || value.turnId === '') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: turn id is required')
    }
    return this.runtimeRef.cancel(value)
  }

  /** 用角色人设生成一段回复。 */
  async chatReply(payload: ChatReplyPayload): Promise<ChatReplyResult> {
    const value = requireObject(payload, 'chat') as ChatReplyPayload
    if (typeof value.personaId !== 'string' || value.personaId === '') {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: persona id is required')
    }
    if (!Array.isArray(value.history)) {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: chat history must be an array')
    }
    return this.chatRef.reply(value.personaId, value.history)
  }
}

/** 通用的对象载荷校验。 */
function requireObject<T extends object>(payload: T, name: string): T {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', `assistant: ${name} payload must be an object`)
  }
  return payload
}

/** 音色方法的载荷必须是对象。 */
function requireVoicePayload<T extends object>(payload: T): T {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: voice payload must be an object')
  }
  return payload
}

/** 面板传来的草稿必须是对象；字段级校验交给 `validateDraft`。 */
function requireDraft(payload: ServiceConfigDraft): ServiceConfigDraft {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: cosy voice draft must be an object')
  }
  if (payload.provider !== 'aliyun' && payload.provider !== 'private') {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: unknown cosy voice provider')
  }
  return payload
}

/**
 * 档案 → 面板视图。`resolution` 每次现算，面板不需要自己推档位。
 */
function viewOf(
  record: { readonly profile: PermissionProfile; readonly updatedAt: string },
  denials: readonly PermissionDenial[],
): PermissionView {
  return {
    profile: record.profile,
    resolution: resolvePermission(record.profile),
    updatedAt: record.updatedAt,
    denials,
  }
}
