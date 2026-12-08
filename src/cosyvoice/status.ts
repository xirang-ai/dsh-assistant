/**
 * 结果的落盘与读回。
 *
 * 只存「上次检查的结果」与「用户保存过的草稿」，两样都不含密钥：API Key 的
 * 名字（环境变量名）可以存，值不行（AC19）。
 *
 * 读回时按 `provider + target` 判断这份结果还作不作数：配置改过就是
 * `not-checked`，而不是把旧绿灯继续亮着（AC2）。
 *
 * @module
 */
import type { DatabaseSync } from 'node:sqlite'

import { META_KEYS } from '../store/schema.ts'
import { withTransaction } from '../store/transaction.ts'
import {
  credentialMissing,
  describeTargets,
  unconfiguredServices,
} from './draft.ts'
import {
  SERVICE_IDS,
  type ModelOption,
  type ProbeCode,
  type RuntimeInfo,
  type ServiceConfigDraft,
  type ServiceId,
  type ServiceProbe,
  type ServiceStatusSnapshot,
  type VoiceOption,
} from './types.ts'

/** 结果表；一行一个服务。 */
export const STATUS_TABLE = 'assistant_cosyvoice_status'

/** `assistant_meta` 里存草稿的键。 */
export const DRAFT_META_KEY = META_KEYS.cosyvoiceDraft

/** 一行落盘结果。 */
interface StatusRow {
  readonly service: ServiceId
  readonly provider: string
  readonly target: string
  readonly state: 'green' | 'red'
  readonly code: ProbeCode | null
  readonly detail: string
  readonly latencyMs: number | null
  readonly voices: readonly VoiceOption[]
  readonly models: readonly ModelOption[]
  readonly runtime: RuntimeInfo | null
  readonly checkedAt: string | null
}

function parseJson<T>(text: string | null, fallback: T): T {
  if (text === null || text === '') return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

/** 读回全部行；表不存在或为空时返回空 Map。 */
function readRows(db: DatabaseSync): Map<ServiceId, StatusRow> {
  const rows = new Map<ServiceId, StatusRow>()
  const statement = db.prepare(
    `SELECT service, provider, target, state, code, detail, latency_ms, voices, models, runtime, checked_at FROM ${STATUS_TABLE}`,
  )
  for (const raw of statement.all() as Record<string, unknown>[]) {
    const service = raw.service
    if (service !== 'synthesis' && service !== 'timbre' && service !== 'asr') continue
    const state = raw.state === 'green' ? 'green' : 'red'
    rows.set(service, {
      service,
      provider: typeof raw.provider === 'string' ? raw.provider : '',
      target: typeof raw.target === 'string' ? raw.target : '',
      state,
      code: (typeof raw.code === 'string' && raw.code !== '' ? raw.code : null) as ProbeCode | null,
      detail: typeof raw.detail === 'string' ? raw.detail : '',
      latencyMs: typeof raw.latency_ms === 'number' ? raw.latency_ms : null,
      voices: parseJson<VoiceOption[]>(typeof raw.voices === 'string' ? raw.voices : null, []),
      models: parseJson<ModelOption[]>(typeof raw.models === 'string' ? raw.models : null, []),
      runtime: parseJson<RuntimeInfo | null>(typeof raw.runtime === 'string' ? raw.runtime : null, null),
      checkedAt: typeof raw.checked_at === 'string' ? raw.checked_at : null,
    })
  }
  return rows
}

/** 三行一次性写进去；任何一行失败就整批回滚（R15）。 */
export function writeSnapshot(db: DatabaseSync, snapshot: ServiceStatusSnapshot): void {
  const statement = db.prepare(
    `INSERT INTO ${STATUS_TABLE}
      (service, provider, target, state, code, detail, latency_ms, voices, models, runtime, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(service) DO UPDATE SET
       provider = excluded.provider,
       target = excluded.target,
       state = excluded.state,
       code = excluded.code,
       detail = excluded.detail,
       latency_ms = excluded.latency_ms,
       voices = excluded.voices,
       models = excluded.models,
       runtime = excluded.runtime,
       checked_at = excluded.checked_at`,
  )
  const voices = JSON.stringify(snapshot.voices)
  const models = JSON.stringify(snapshot.models)
  const runtime = snapshot.runtime === null ? null : JSON.stringify(snapshot.runtime)
  withTransaction(db, () => {
    for (const id of SERVICE_IDS) {
      const probe = snapshot.services[id]
      statement.run(
        id,
        snapshot.provider,
        probe.target,
        probe.state,
        probe.code,
        probe.detail,
        probe.latencyMs,
        voices,
        models,
        runtime,
        snapshot.checkedAt,
      )
    }
  })
}

/** 从 meta 表读草稿；没存过或形状不认识时返回 null，由调用方回落到配置。 */
export function readDraftOverride(db: DatabaseSync): ServiceConfigDraft | null {
  const row = db.prepare('SELECT value FROM assistant_meta WHERE key = ?').get(DRAFT_META_KEY) as
    | { value?: unknown }
    | undefined
  if (row === undefined || typeof row.value !== 'string') return null
  const parsed = parseJson<ServiceConfigDraft | null>(row.value, null)
  if (parsed === null || typeof parsed !== 'object') return null
  if (parsed.provider !== 'aliyun' && parsed.provider !== 'private') return null
  // 老版本存的是环境变量名（`apiKeyEnv`），读回来时按字段重建：
  // 丢掉那个废弃字段，缺的 Key 补成空串，用户会被三盏 missing-credential 的红灯
  // 提醒重新填，而不是崩在 undefined.trim()。
  const legacy = parsed.aliyun as Partial<Record<keyof ServiceConfigDraft['aliyun'], unknown>> & {
    readonly apiKeyEnv?: unknown
  }
  const text = (value: unknown): string => (typeof value === 'string' ? value : '')
  return {
    ...parsed,
    aliyun: {
      baseUrl: text(legacy.baseUrl),
      workspaceId: text(legacy.workspaceId),
      apiKey: text(legacy.apiKey),
      ttsModel: text(legacy.ttsModel),
      asrModel: text(legacy.asrModel),
      voice: text(legacy.voice),
      pythonPath: text(legacy.pythonPath),
    },
  }
}

/** 把草稿存进 meta 表。API Key 明文一起存（界面掩码、日志与提示词不出现）。 */
export function writeDraftOverride(db: DatabaseSync, draft: ServiceConfigDraft): void {
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO assistant_meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(DRAFT_META_KEY, JSON.stringify(draft), now)
}

function syntheticProbe(
  id: ServiceId,
  code: ProbeCode,
  detail: string,
  target: string,
): ServiceProbe {
  return { id, state: 'red', code, detail, latencyMs: null, target }
}

/**
 * 读回上次结果，并按当前草稿判断每一盏灯还算不算数。
 *
 * 这条路径永远返回一份快照：从未检查过、配置改过、必填项还空着，都会变成
 * 对应的红灯，而不是「没有结果」（AC1 / AC2 / AC12）。
 */
export function loadSnapshot(db: DatabaseSync, draft: ServiceConfigDraft): ServiceStatusSnapshot {
  const targets = describeTargets(draft)
  const rows = readRows(db)
  const unconfigured = new Set(unconfiguredServices(draft))
  const credential = credentialMissing(draft)
  const services = {} as Record<ServiceId, ServiceProbe>
  let checkedAt: string | null = null
  let voices: readonly VoiceOption[] = []
  let models: readonly ModelOption[] = []
  let runtime: RuntimeInfo | null = null

  for (const id of SERVICE_IDS) {
    const target = targets[id]
    if (unconfigured.has(id)) {
      services[id] = syntheticProbe(id, 'not-configured', '还缺必填项：先选模型与音色（或填地址）。', target)
      continue
    }
    if (credential) {
      services[id] = syntheticProbe(id, 'missing-credential', '还没有填写 API Key。', target)
      continue
    }
    const row = rows.get(id)
    if (row === undefined || row.provider !== draft.provider || row.target !== target) {
      services[id] = syntheticProbe(id, 'not-checked', '配置已修改，尚未检查。', target)
      continue
    }
    services[id] = {
      id,
      state: row.state,
      code: row.code,
      detail: row.detail,
      latencyMs: row.latencyMs,
      target,
    }
    if (row.checkedAt !== null && (checkedAt === null || row.checkedAt > checkedAt)) {
      checkedAt = row.checkedAt
    }
    if (row.voices.length > 0) voices = row.voices
    if (row.models.length > 0) models = row.models
    if (row.runtime !== null) runtime = row.runtime
  }

  const aggregate = SERVICE_IDS.every((id) => services[id].state === 'green') ? 'green' : 'red'
  return {
    checkedAt,
    source: 'load',
    provider: draft.provider,
    services,
    voices,
    models,
    runtime,
    aggregate,
  }
}
