/**
 * 元数据库结构：DDL、中文列注释与迁移表。
 *
 * 规则（AGENTS.md R7/R8）：
 * - 每个表、每一列都带一行中文 `--` 注释，且必须写在 `CREATE TABLE` 语句
 *   内部——只有写在这里，注释才会被 `sqlite_master.sql` 保留下来；
 * - 同一份说明同时登记进 {@link SCHEMA_COMMENTS}，测试用 `PRAGMA table_info`
 *   与 `sqlite_master` 双向校验，避免「改了 DDL 忘了注释」；
 * - 迁移只追加，不改历史版本的 SQL；{@link TARGET_SCHEMA_VERSION} 随最后一个
 *   迁移一起增长。
 *
 * @module
 */
import type { DatabaseSync } from 'node:sqlite'

/** 元数据表名；启动时用它判断这个文件是不是本插件的库。 */
export const META_TABLE = 'assistant_meta'

/** `assistant_meta` 里用到的键。新增键必须同时写进 README 的「数据与文件」。 */
export const META_KEYS = Object.freeze({
  /** 上一次启动时插件的版本号。 */
  pluginVersion: 'plugin_version',
  /** {@link META_KEYS.pluginVersion} 最后一次写入时间。 */
  pluginVersionUpdatedAt: 'plugin_version_updated_at',
  /** 上一次插件版本升级的起点版本。 */
  lastUpgradeFrom: 'last_upgrade_from',
  /** 上一次插件版本升级的时间。 */
  lastUpgradeAt: 'last_upgrade_at',
  /** 面板里保存过的 Cosy Voice 草稿（JSON；只含环境变量名，不含密钥）。 */
  cosyvoiceDraft: 'cosyvoice_config',
  /** 阿里云复刻音色的本地展示名（JSON：voiceId → name）。 */
  voiceAliases: 'voice_aliases',
  /** 面板级界面偏好（JSON：如 `{ showBuiltin: boolean }`），重开面板时恢复。 */
  uiPreferences: 'ui_preferences',
  /** 初始角色列表是否已经播过种；用户删空后不再重复出现。 */
  personasSeeded: 'personas_seeded',
})

/** 一次结构迁移。 */
export interface Migration {
  /** 迁移后的 `PRAGMA user_version`。 */
  readonly version: number
  /** 一行人类可读的说明，写进启动日志。 */
  readonly description: string
  /** 在已开启的事务里执行。 */
  up(db: DatabaseSync): void
}

/** 一条列注释；`column` 为空串表示表级说明。 */
export interface SchemaComment {
  readonly table: string
  readonly column: string
  readonly description: string
}

/** v1 的建表语句；注释内联在语句里，删改都会破坏 `sqlite_master` 校验。 */
export const SCHEMA_STATEMENTS: readonly string[] = Object.freeze([
  `CREATE TABLE ${META_TABLE} (
  -- 元数据键：版本对账与少量插件级状态都放这里。
  key TEXT PRIMARY KEY,
  -- 元数据值；一律按文本存，数字与时间由读方解释。
  value TEXT NOT NULL,
  -- 最后一次写入时间（ISO 8601，UTC）。
  updated_at TEXT NOT NULL
) STRICT`,
])

/** v2 的结果表；一行一个服务，见 {@link SERVICE_IDS}。 */
export const COSYVOICE_STATUS_TABLE = 'assistant_cosyvoice_status'

/** v2 的建表语句；注释同样内联在语句里。 */
export const COSYVOICE_SCHEMA_STATEMENTS: readonly string[] = Object.freeze([
  `CREATE TABLE ${COSYVOICE_STATUS_TABLE} (
  -- 一个服务一行：synthesis / timbre / asr。
  service TEXT PRIMARY KEY,
  -- 产生这份结果的接入方式：aliyun 或 private。
  provider TEXT NOT NULL,
  -- 这一盏灯比的目标（网关+模型 / 主机+端口），用来判断配置改过没有。
  target TEXT NOT NULL,
  -- 灯的状态：green 或 red。
  state TEXT NOT NULL,
  -- 红灯的具体原因代码；绿灯为空。
  code TEXT,
  -- 一句人话的细节；已脱敏。
  detail TEXT NOT NULL,
  -- 本轮耗时（毫秒）；没测到为空。
  latency_ms INTEGER,
  -- 候选音色（JSON 数组）。
  voices TEXT NOT NULL,
  -- 候选模型（JSON 数组）。
  models TEXT NOT NULL,
  -- 解释器探测结果（JSON 对象）；私有部署为空。
  runtime TEXT,
  -- 本次检查时间（ISO 8601，UTC）；从未检查为空。
  checked_at TEXT
) STRICT`,
])

/** v3 的本地音色库；私有部署没有音色 CRUD，这张表是唯一事实来源。 */
export const VOICES_TABLE = 'assistant_voices'

/** v3 的建表语句；音频文件本身落在插件数据目录的 `voices/` 下。 */
export const VOICE_SCHEMA_STATEMENTS: readonly string[] = Object.freeze([
  `CREATE TABLE ${VOICES_TABLE} (
  -- 本地音色 id（随机十六进制）；也是音频文件名。
  id TEXT PRIMARY KEY,
  -- 展示名称，例如「播报男声」。
  name TEXT NOT NULL,
  -- 合成模式：zero_shot 或 cross_lingual。
  mode TEXT NOT NULL,
  -- 参考文本；zero_shot 必填，cross_lingual 可以为空串。
  prompt_text TEXT NOT NULL,
  -- 一句描述，便于在列表里辨认。
  description TEXT NOT NULL,
  -- 标签（JSON 字符串数组）。
  tags TEXT NOT NULL,
  -- 语言标签，例如 zh-CN；未填为空串。
  language TEXT NOT NULL,
  -- 来源：upload（用户上传）或 builtin（服务端内置）。
  source TEXT NOT NULL,
  -- 绑定的私有服务主机。
  service_address TEXT NOT NULL,
  -- 绑定的私有服务端口。
  service_port INTEGER NOT NULL,
  -- 参考音频在 voices/ 下的文件名。
  audio_file TEXT NOT NULL,
  -- 用户上传时的原文件名，仅用于展示。
  audio_original_name TEXT NOT NULL,
  -- 参考音频格式，目前固定为 wav。
  audio_format TEXT NOT NULL,
  -- 参考音频字节数。
  audio_bytes INTEGER NOT NULL,
  -- 参考音频时长（毫秒）。
  audio_duration_ms INTEGER NOT NULL,
  -- 参考音频采样率（Hz）。
  audio_sample_rate INTEGER NOT NULL,
  -- 参考音频 SHA-256 校验和。
  audio_sha256 TEXT NOT NULL,
  -- 创建时间（ISO 8601，UTC）。
  created_at TEXT NOT NULL,
  -- 最近一次更新时间（ISO 8601，UTC）。
  updated_at TEXT NOT NULL,
  -- 最近一次成功试听时间（ISO 8601，UTC）；从未试听为空。
  last_used_at TEXT
) STRICT`,
])

/** v4 的角色设定表；一行一个可对话的角色。 */
export const PERSONAS_TABLE = 'assistant_personas'

/** v4 的建表语句；注释内联在语句里，删改都会破坏 `sqlite_master` 校验。 */
export const PERSONA_SCHEMA_STATEMENTS: readonly string[] = Object.freeze([
  `CREATE TABLE ${PERSONAS_TABLE} (
  -- 角色 id（随机十六进制）。
  id TEXT PRIMARY KEY,
  -- 角色昵称，首页下拉与列表都用它。
  name TEXT NOT NULL,
  -- 角色自称，例如「在下」「小夏」。
  self_name TEXT NOT NULL,
  -- 头像：空串表示用昵称首字，也接受 data:image/* 的数据 URL。
  avatar TEXT NOT NULL,
  -- 绑定的音色接入方式：aliyun 或 private。
  voice_provider TEXT NOT NULL,
  -- 绑定的音色 id（平台音色 id 或本地音色 id）；空串表示还没选。
  voice_id TEXT NOT NULL,
  -- 音色展示名快照，音色被删后仍能在列表里说明它原本是谁。
  voice_name TEXT NOT NULL,
  -- 阿里云合成模型；私有部署为空串。
  voice_model TEXT NOT NULL,
  -- 对话使用的 LLM provider；空串表示没选。
  llm_provider TEXT NOT NULL,
  -- 对话使用的 LLM model；空串表示没选。
  llm_model TEXT NOT NULL,
  -- 角色描述：这个角色是谁、处于什么场景。
  role TEXT NOT NULL,
  -- 性格描述。
  personality TEXT NOT NULL,
  -- 能力描述。
  capability TEXT NOT NULL,
  -- 说话风格：句长、语气、要不要用口头禅。
  speaking_style TEXT NOT NULL,
  -- 开场白；进入对话时作为第一条助手消息展示。
  greeting TEXT NOT NULL,
  -- 创建时间（ISO 8601，UTC）。
  created_at TEXT NOT NULL,
  -- 最近一次更新时间（ISO 8601，UTC）。
  updated_at TEXT NOT NULL
) STRICT`,
])

/** v5 的权限档案；固定只有一行，见 {@link PERMISSION_ROW_ID}。 */
export const PERMISSIONS_TABLE = 'assistant_permissions'

/**
 * 权限档案只有一行：助手自己的档位、自定义分组与沙箱选择。
 *
 * 分组开关整份存成 JSON 而不是每行一组：分组集合由代码定义，拆表反而让
 * 「新增一个分组」变成一次迁移。
 */
export const PERMISSION_ROW_ID = 'assistant'

/** v5 的建表语句；注释内联在语句里，删改都会破坏 `sqlite_master` 校验。 */
export const PERMISSION_SCHEMA_STATEMENTS: readonly string[] = Object.freeze([
  `CREATE TABLE ${PERMISSIONS_TABLE} (
  -- 固定为 assistant：这一页只管助手自己，不存实例级策略。
  id TEXT PRIMARY KEY,
  -- 档位：assistant（只读）、butler（整机）或 custom（自定义）。
  tier TEXT NOT NULL,
  -- 自定义分组开关（JSON 对象：分组 id → 布尔值）；切到预设档时原样保留。
  groups TEXT NOT NULL,
  -- 自定义档位使用的沙箱：workspace-write 或 danger-full-access。
  sandbox TEXT NOT NULL,
  -- 最近一次修改时间（ISO 8601，UTC）。
  updated_at TEXT NOT NULL
) STRICT`,
])

/** v6 的拦截记录：助手被权限档位挡下的工具调用，只留最近若干条。 */
export const PERMISSION_DENIALS_TABLE = 'assistant_permission_denials'

/**
 * 拦截记录只用于「刚才谁被挡了」的交代，不是审计流水。
 *
 * 因此不建索引、不做归档：写入时顺手裁到 {@link DENIAL_RETENTION} 条，读只读最近若干条。
 */
export const DENIAL_RETENTION = 200

/** v6 的建表语句；注释内联在语句里，删改都会破坏 `sqlite_master` 校验。 */
export const PERMISSION_DENIAL_SCHEMA_STATEMENTS: readonly string[] = Object.freeze([
  `CREATE TABLE ${PERMISSION_DENIALS_TABLE} (
  -- 自增序号：写入顺序即时间顺序，裁剪与「最近几条」都按它取。
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- 被拒绝的模型可见工具名。
  tool TEXT NOT NULL,
  -- 发起调用的助手会话 id；用于区分是哪一轮被挡。
  session_id TEXT NOT NULL,
  -- 拒绝时间（ISO 8601，UTC）。
  created_at TEXT NOT NULL
) STRICT`,
])

/** 与 {@link SCHEMA_STATEMENTS} 一一对应的中文说明。 */
export const SCHEMA_COMMENTS: readonly SchemaComment[] = Object.freeze([
  { table: META_TABLE, column: '', description: '插件级键值元数据：版本对账与少量插件状态。' },
  { table: META_TABLE, column: 'key', description: '元数据键，见 META_KEYS。' },
  { table: META_TABLE, column: 'value', description: '元数据值，统一按文本保存。' },
  { table: META_TABLE, column: 'updated_at', description: '最后一次写入时间（ISO 8601，UTC）。' },
  { table: COSYVOICE_STATUS_TABLE, column: '', description: 'Cosy Voice 三盏灯的上一次检查结果，一行一个服务。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'service', description: '服务标识：synthesis / timbre / asr。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'provider', description: '产生这份结果的接入方式：aliyun 或 private。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'target', description: '这次比对的探测目标，用来判断配置是否改过。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'state', description: '灯的状态：green 或 red。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'code', description: '红灯的原因代码；绿灯为空。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'detail', description: '可展示的细节说明，已脱敏。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'latency_ms', description: '本轮耗时（毫秒）；未测到为空。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'voices', description: '候选音色列表（JSON 数组）。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'models', description: '候选模型列表（JSON 数组）。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'runtime', description: '解释器探测结果（JSON 对象）；私有部署为空。' },
  { table: COSYVOICE_STATUS_TABLE, column: 'checked_at', description: '本次检查时间（ISO 8601，UTC）。' },
  { table: VOICES_TABLE, column: '', description: '本地音色库：私有部署的音色唯一事实来源。' },
  { table: VOICES_TABLE, column: 'id', description: '本地音色 id，同时是音频文件名。' },
  { table: VOICES_TABLE, column: 'name', description: '音色展示名称。' },
  { table: VOICES_TABLE, column: 'mode', description: '合成模式：zero_shot 或 cross_lingual。' },
  { table: VOICES_TABLE, column: 'prompt_text', description: '参考文本；cross_lingual 可以为空。' },
  { table: VOICES_TABLE, column: 'description', description: '一句描述。' },
  { table: VOICES_TABLE, column: 'tags', description: '标签（JSON 字符串数组）。' },
  { table: VOICES_TABLE, column: 'language', description: '语言标签，例如 zh-CN。' },
  { table: VOICES_TABLE, column: 'source', description: '来源：upload 或 builtin。' },
  { table: VOICES_TABLE, column: 'service_address', description: '绑定的私有服务主机。' },
  { table: VOICES_TABLE, column: 'service_port', description: '绑定的私有服务端口。' },
  { table: VOICES_TABLE, column: 'audio_file', description: '参考音频在 voices/ 下的文件名。' },
  { table: VOICES_TABLE, column: 'audio_original_name', description: '用户上传时的原文件名，仅用于展示。' },
  { table: VOICES_TABLE, column: 'audio_format', description: '参考音频格式。' },
  { table: VOICES_TABLE, column: 'audio_bytes', description: '参考音频字节数。' },
  { table: VOICES_TABLE, column: 'audio_duration_ms', description: '参考音频时长（毫秒）。' },
  { table: VOICES_TABLE, column: 'audio_sample_rate', description: '参考音频采样率（Hz）。' },
  { table: VOICES_TABLE, column: 'audio_sha256', description: '参考音频 SHA-256 校验和。' },
  { table: VOICES_TABLE, column: 'created_at', description: '创建时间（ISO 8601，UTC）。' },
  { table: VOICES_TABLE, column: 'updated_at', description: '最近一次更新时间（ISO 8601，UTC）。' },
  { table: VOICES_TABLE, column: 'last_used_at', description: '最近一次成功试听时间（ISO 8601，UTC）。' },
  { table: PERSONAS_TABLE, column: '', description: '角色设定：对话人设、音色与 LLM 绑定。' },
  { table: PERSONAS_TABLE, column: 'id', description: '角色 id（随机十六进制）。' },
  { table: PERSONAS_TABLE, column: 'name', description: '角色昵称。' },
  { table: PERSONAS_TABLE, column: 'self_name', description: '角色自称。' },
  { table: PERSONAS_TABLE, column: 'avatar', description: '头像；空串用昵称首字，或 data:image/* 数据 URL。' },
  { table: PERSONAS_TABLE, column: 'voice_provider', description: '音色接入方式：aliyun 或 private。' },
  { table: PERSONAS_TABLE, column: 'voice_id', description: '绑定的音色 id；空串表示未选。' },
  { table: PERSONAS_TABLE, column: 'voice_name', description: '音色展示名快照。' },
  { table: PERSONAS_TABLE, column: 'voice_model', description: '阿里云合成模型；私有部署为空串。' },
  { table: PERSONAS_TABLE, column: 'llm_provider', description: '对话使用的 LLM provider。' },
  { table: PERSONAS_TABLE, column: 'llm_model', description: '对话使用的 LLM model。' },
  { table: PERSONAS_TABLE, column: 'role', description: '角色描述：身份与场景。' },
  { table: PERSONAS_TABLE, column: 'personality', description: '性格描述。' },
  { table: PERSONAS_TABLE, column: 'capability', description: '能力描述。' },
  { table: PERSONAS_TABLE, column: 'speaking_style', description: '说话风格。' },
  { table: PERSONAS_TABLE, column: 'greeting', description: '开场白。' },
  { table: PERSONAS_TABLE, column: 'created_at', description: '创建时间（ISO 8601，UTC）。' },
  { table: PERSONAS_TABLE, column: 'updated_at', description: '最近一次更新时间（ISO 8601，UTC）。' },
  { table: PERMISSIONS_TABLE, column: '', description: '助手自己的权限档案，固定只有一行。' },
  { table: PERMISSIONS_TABLE, column: 'id', description: '固定为 assistant；这一页不管实例级策略。' },
  { table: PERMISSIONS_TABLE, column: 'tier', description: '档位：assistant / butler / custom。' },
  { table: PERMISSIONS_TABLE, column: 'groups', description: '自定义分组开关（JSON 对象：分组 id → 布尔值）。' },
  { table: PERMISSIONS_TABLE, column: 'sandbox', description: '自定义档位的沙箱：workspace-write 或 danger-full-access。' },
  { table: PERMISSIONS_TABLE, column: 'updated_at', description: '最近一次修改时间（ISO 8601，UTC）。' },
  { table: PERMISSION_DENIALS_TABLE, column: '', description: '权限档位挡下的工具调用，只留最近若干条。' },
  { table: PERMISSION_DENIALS_TABLE, column: 'id', description: '自增序号，写入顺序即时间顺序。' },
  { table: PERMISSION_DENIALS_TABLE, column: 'tool', description: '被拒绝的模型可见工具名。' },
  { table: PERMISSION_DENIALS_TABLE, column: 'session_id', description: '发起调用的助手会话 id。' },
  { table: PERMISSION_DENIALS_TABLE, column: 'created_at', description: '拒绝时间（ISO 8601，UTC）。' },
])

/** 迁移表；只追加，不修改已发布的条目。 */
export const MIGRATIONS: readonly Migration[] = Object.freeze([
  {
    version: 1,
    description: 'create assistant_meta',
    up(db: DatabaseSync): void {
      for (const statement of SCHEMA_STATEMENTS) db.exec(statement)
    },
  },
  {
    version: 2,
    description: 'create assistant_cosyvoice_status',
    up(db: DatabaseSync): void {
      for (const statement of COSYVOICE_SCHEMA_STATEMENTS) db.exec(statement)
    },
  },
  {
    version: 3,
    description: 'create assistant_voices',
    up(db: DatabaseSync): void {
      for (const statement of VOICE_SCHEMA_STATEMENTS) db.exec(statement)
    },
  },
  {
    version: 4,
    description: 'create assistant_personas',
    up(db: DatabaseSync): void {
      for (const statement of PERSONA_SCHEMA_STATEMENTS) db.exec(statement)
    },
  },
  {
    version: 5,
    description: 'create assistant_permissions',
    up(db: DatabaseSync): void {
      for (const statement of PERMISSION_SCHEMA_STATEMENTS) db.exec(statement)
    },
  },
  {
    version: 6,
    description: 'create assistant_permission_denials',
    up(db: DatabaseSync): void {
      for (const statement of PERMISSION_DENIAL_SCHEMA_STATEMENTS) db.exec(statement)
    },
  },
])

/** 本构建支持的最高结构版本。 */
export const TARGET_SCHEMA_VERSION = 6
