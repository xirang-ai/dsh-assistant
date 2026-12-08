/**
 * Remote 契约：面板与宿主之间唯一的数据通道。
 *
 * 方法按「资源.动作」命名，namespace 固定 `assistant`；参数与结果都必须是
 * 纯 JSON。契约同时被宿主注册（`TYPERT_MANIFEST`）与客户端挂载
 * （`REMOTE_CONTRIBUTION`）使用，避免两边各写一份描述。
 *
 * @module
 */
import type { InvocationDescriptor } from '@deepseek-ai/dsh-typert-protocol'

import type {
  ProbeResult,
  ServiceConfigDraft,
  ServiceStatusSnapshot,
  StatusReadResult,
} from '../cosyvoice/types.ts'
import type { LlmCatalog } from '../llm/service.ts'
import type { PermissionPatch, PermissionView } from '../permissions/types.ts'
import type {
  ChatReplyPayload,
  ChatReplyResult,
  Persona,
  PersonaInput,
  PersonaPatch,
} from '../personas/types.ts'
import type {
  AssistantTurnCancel,
  AssistantTurnCancelResult,
  AssistantTurnHandle,
  AssistantTurnPoll,
  AssistantTurnSnapshot,
  AssistantTurnStart,
} from '../runtime/types.ts'
import type { SpeechPayload, SpeechResult } from '../speech/service.ts'
import type { StartupReport } from '../store/db.ts'
import type { UiPreferences } from '../store/preferences.ts'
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

/** 包名，同时是 Remote descriptor id 的前缀。 */
export const PACKAGE_NAME = '@xirang-ai/dsh-assistant'
/** 宿主服务键。 */
export const SERVICE_KEY = 'assistantWorkbench'
/** 面板侧 Remote 命名空间。 */
export const NAMESPACE = 'assistant'

/** 一条 JSON 值编解码器；面板不传二进制。 */
const JSON_CODEC = {
  mode: 'strict',
  typeSymbol: `${PACKAGE_NAME}/types#JsonValue`,
  schema: { parse: (value: unknown) => value },
  create: () => ({ parse: (value: unknown) => value }),
} as const

/** 构造一个「一个 payload 参数」的 descriptor。 */
function unary(method: string, implementation: string, description: string): InvocationDescriptor {
  return {
    id: `${PACKAGE_NAME}#${method}`,
    service: SERVICE_KEY,
    namespace: NAMESPACE,
    method,
    implementation,
    invocation: { kind: 'direct' },
    parameters: [
      {
        name: 'payload',
        wire: 'payload',
        source: 'json',
        codec: JSON_CODEC,
        description,
      },
    ],
    result: JSON_CODEC,
  }
}

/** 无参数方法。 */
function nullary(method: string, implementation: string): InvocationDescriptor {
  return {
    id: `${PACKAGE_NAME}#${method}`,
    service: SERVICE_KEY,
    namespace: NAMESPACE,
    method,
    implementation,
    invocation: { kind: 'direct' },
    parameters: [],
    result: JSON_CODEC,
  }
}

/** 描述表；加方法时只改这里。 */
export const DESCRIPTORS: readonly InvocationDescriptor[] = Object.freeze([
  nullary('overview.get', 'overviewGet'),
  unary('overview.health', 'overviewHealth', 'Report a health summary for one runtime probe'),
  nullary('status.read', 'statusRead'),
  unary(
    'config.test',
    'configTest',
    'Probe both Cosy Voice chains with a draft that has not been saved yet',
  ),
  unary('config.save', 'configSave', 'Persist the Cosy Voice draft and probe immediately'),
  unary('voices.catalog', 'voiceCatalog', 'List the real voices of the selected provider'),
  unary('voices.local.create', 'voiceLocalCreate', 'Store a local voice and its reference audio'),
  unary('voices.local.update', 'voiceLocalUpdate', 'Repair the metadata or service binding of a local voice'),
  unary('voices.local.delete', 'voiceLocalDelete', 'Delete a local voice and its reference audio'),
  unary('voices.cloud.create', 'voiceCloudCreate', 'Submit an Alibaba Cloud voice cloning job'),
  unary('voices.cloud.delete', 'voiceCloudDelete', 'Delete an Alibaba Cloud voice'),
  unary('voices.cloud.update', 'voiceCloudUpdate', "Rename a cloned voice's local display name"),
  unary('voices.cloud.redeploy', 'voiceCloudRedeploy', 'Redeploy an Alibaba Cloud voice when the platform supports it'),
  unary('voice.audition', 'voiceAudition', 'Synthesize a short sample with one usable voice'),
  nullary('preferences.read', 'preferencesRead'),
  unary('preferences.save', 'preferencesSave', 'Persist a panel-level UI preference'),
  nullary('personas.list', 'personaList'),
  unary('personas.create', 'personaCreate', 'Create a voice assistant persona'),
  unary('personas.update', 'personaUpdate', 'Patch one field or more of a persona'),
  unary('personas.delete', 'personaDelete', 'Delete a persona'),
  nullary('models.list', 'modelsList'),
  nullary('permissions.read', 'permissionsRead'),
  unary('permissions.save', 'permissionsSave', 'Update the assistant permission profile'),
  nullary('permissions.clearDenials', 'permissionsClearDenials'),
  unary('turn.start', 'turnStart', 'Start one assistant turn on the host agent loop'),
  unary('turn.poll', 'turnPoll', 'Read the current progress of one assistant turn'),
  unary('turn.cancel', 'turnCancel', 'Cancel one running assistant turn'),
  unary('speech.recognize', 'speechRecognize', 'Transcribe one recorded clip'),
  unary('chat.reply', 'chatReply', 'Generate a spoken-style reply for a persona'),
])

/** 客户端挂载用的 contribution。 */
export const REMOTE_CONTRIBUTION = Object.freeze({
  package: PACKAGE_NAME,
  descriptors: DESCRIPTORS,
})

/** 宿主注册用的 manifest。 */
export const TYPERT_MANIFEST = Object.freeze({
  package: PACKAGE_NAME,
  face: 'host' as const,
  schemas: [],
  model: { services: [], events: [], objects: [] },
  invocations: DESCRIPTORS,
})

/** 面板首页需要的全部内容。 */
export interface OverviewPayload {
  /** 当前构建的插件版本。 */
  readonly pluginVersion: string
  /** 启动对账结果。 */
  readonly startup: StartupReport
  /** 数据目录绝对路径（面板侧自行决定是否展示）。 */
  readonly dataDir: string
  /** 配置里的默认界面语言；空串表示跟随宿主。 */
  readonly defaultLocale: string
}

/** 健康探针请求。 */
export interface HealthPayload {
  /** 探针名称；未知识别为 `unknown`。 */
  readonly probe?: string
}

/** 健康探针结果。 */
export interface HealthResult {
  readonly ok: boolean
  readonly probe: string
  /** 失败原因；成功时为 null。 */
  readonly reason: string | null
}

/** `status.read` 的返回值：上一次结果 + 当前生效的草稿。 */
export type { ProbeResult, ServiceConfigDraft, ServiceStatusSnapshot, StatusReadResult }

/** 角色、对话、识别与模型目录的纯 JSON 契约。 */
export type {
  ChatReplyPayload,
  ChatReplyResult,
  LlmCatalog,
  Persona,
  PersonaInput,
  PersonaPatch,
  SpeechPayload,
  SpeechResult,
  UiPreferences,
}

/** 权限档案的纯 JSON 契约；实现见 `src/permissions`。 */
export type { PermissionPatch, PermissionView }

/** 一轮对话的纯 JSON 契约；实现见 `src/runtime`。 */
export type {
  AssistantTurnCancel,
  AssistantTurnCancelResult,
  AssistantTurnHandle,
  AssistantTurnPoll,
  AssistantTurnSnapshot,
  AssistantTurnStart,
}

/** 音色目录与试听的纯 JSON 契约；实现见 `src/voices`。 */
export type {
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
}
