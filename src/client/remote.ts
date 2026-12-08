/**
 * 面板与宿主之间的数据类型与信封拆包。
 *
 * 只放类型与挂载用的描述表引用；组件不直接开数据库、不 import 宿主实现。
 *
 * @module
 */
import type {
  HealthPayload,
  HealthResult,
  OverviewPayload,
  ProbeResult,
  ServiceConfigDraft,
  StatusReadResult,
} from '../remote/contract.ts'
import type {
  ChatReplyPayload,
  ChatReplyResult,
  LlmCatalog,
  Persona,
  PersonaInput,
  PersonaPatch,
  SpeechPayload,
  SpeechResult,
  UiPreferences,
} from '../remote/contract.ts'
import type { PermissionPatch, PermissionView } from '../permissions/types.ts'
import type {
  AssistantTurnCancel,
  AssistantTurnCancelResult,
  AssistantTurnHandle,
  AssistantTurnPoll,
  AssistantTurnSnapshot,
  AssistantTurnStart,
} from '../runtime/types.ts'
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

/** 挂载描述表所需的最小形状。 */
export interface RemoteContributionLike {
  readonly package: string
  readonly descriptors: readonly unknown[]
}

/** 网关把每次 Remote 调用折成这个信封；失败不会 reject。 */
export type RemoteEnvelope<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly code?: string; readonly message: string } }

/** 带错误码的失败，供面板统一翻译。 */
export interface RemoteFailure extends Error {
  readonly code?: string
}

/**
 * 解开信封；失败时抛出带 `code` 的错误。
 * @param envelope - 网关返回的信封。
 */
export function unwrapRemote<T>(envelope: RemoteEnvelope<T>): T {
  if (envelope.ok) return envelope.value
  const error = new Error(envelope.error.message) as RemoteFailure
  if (envelope.error.code !== undefined) {
    Object.defineProperty(error, 'code', { value: envelope.error.code })
  }
  throw error
}

/** `remote.assistant` 命名空间的方法集合。 */
export interface AssistantRemote {
  readonly 'overview.get': () => Promise<RemoteEnvelope<OverviewPayload>>
  readonly 'overview.health': (payload: HealthPayload) => Promise<RemoteEnvelope<HealthResult>>
  readonly 'status.read': () => Promise<RemoteEnvelope<StatusReadResult>>
  readonly 'config.test': (payload: ServiceConfigDraft) => Promise<RemoteEnvelope<ProbeResult>>
  readonly 'config.save': (payload: ServiceConfigDraft) => Promise<RemoteEnvelope<ProbeResult>>
  readonly 'voices.catalog': (payload: VoiceCatalogQuery) => Promise<RemoteEnvelope<VoiceCatalog>>
  readonly 'voices.local.create': (
    payload: LocalVoiceCreatePayload,
  ) => Promise<RemoteEnvelope<VoiceMutationResult>>
  readonly 'voices.local.update': (
    payload: LocalVoiceUpdatePayload,
  ) => Promise<RemoteEnvelope<VoiceMutationResult>>
  readonly 'voices.local.delete': (
    payload: LocalVoiceDeletePayload,
  ) => Promise<RemoteEnvelope<VoiceMutationResult>>
  readonly 'voices.cloud.create': (
    payload: CloudVoiceCreatePayload,
  ) => Promise<RemoteEnvelope<VoiceMutationResult>>
  readonly 'voices.cloud.delete': (
    payload: CloudVoiceDeletePayload,
  ) => Promise<RemoteEnvelope<VoiceMutationResult>>
  readonly 'voices.cloud.update': (
    payload: CloudVoiceUpdatePayload,
  ) => Promise<RemoteEnvelope<VoiceMutationResult>>
  readonly 'voices.cloud.redeploy': (
    payload: CloudVoiceRedeployPayload,
  ) => Promise<RemoteEnvelope<VoiceMutationResult>>
  readonly 'voice.audition': (payload: AuditionPayload) => Promise<RemoteEnvelope<AuditionResult>>
  readonly 'preferences.read': () => Promise<RemoteEnvelope<UiPreferences>>
  readonly 'preferences.save': (payload: {
    readonly showBuiltin?: boolean
    readonly personaId?: string | null
  }) => Promise<RemoteEnvelope<UiPreferences>>
  readonly 'personas.list': () => Promise<RemoteEnvelope<readonly Persona[]>>
  readonly 'personas.create': (payload: PersonaInput) => Promise<RemoteEnvelope<Persona>>
  readonly 'personas.update': (payload: PersonaPatch) => Promise<RemoteEnvelope<Persona>>
  readonly 'personas.delete': (payload: { readonly id: string }) => Promise<RemoteEnvelope<{ id: string }>>
  readonly 'models.list': () => Promise<RemoteEnvelope<LlmCatalog>>
  readonly 'permissions.read': () => Promise<RemoteEnvelope<PermissionView>>
  readonly 'permissions.save': (payload: PermissionPatch) => Promise<RemoteEnvelope<PermissionView>>
  readonly 'permissions.clearDenials': () => Promise<RemoteEnvelope<PermissionView>>
  readonly 'turn.start': (payload: AssistantTurnStart) => Promise<RemoteEnvelope<AssistantTurnHandle>>
  readonly 'turn.poll': (payload: AssistantTurnPoll) => Promise<RemoteEnvelope<AssistantTurnSnapshot>>
  readonly 'turn.cancel': (
    payload: AssistantTurnCancel,
  ) => Promise<RemoteEnvelope<AssistantTurnCancelResult>>
  readonly 'speech.recognize': (payload: SpeechPayload) => Promise<RemoteEnvelope<SpeechResult>>
  readonly 'chat.reply': (payload: ChatReplyPayload) => Promise<RemoteEnvelope<ChatReplyResult>>
}
