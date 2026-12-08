/**
 * 角色设定的读写与提示词拼装。
 *
 * 首次打开面板时播一次初始角色（`personas_seeded` 记账），之后完全由用户
 * 维护：增删改都直接落库，不存在「前端 mock 列表」。
 *
 * @module
 */
import { randomBytes } from 'node:crypto'

import type { Config } from '../config.ts'
import { AssistantError, describeError } from '../errors.ts'
import { END_SENTINEL } from '../shared/end-sentinel.ts'
import type { AssistantDatabase } from '../store/db.ts'
import { META_KEYS } from '../store/schema.ts'
import { withTransaction } from '../store/transaction.ts'
import type { Persona, PersonaInput, PersonaPatch } from './types.ts'

type Row = Record<string, unknown>

const MAX_NAME = 40
const MAX_SHORT = 20
const MAX_TEXT = 2_000
const MAX_AVATAR = 400_000
const MAX_ID = 160

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function toPersona(row: Row): Persona {
  return {
    id: text(row['id']),
    name: text(row['name']),
    selfName: text(row['self_name']),
    avatar: text(row['avatar']),
    voiceProvider: row['voice_provider'] === 'private' ? 'private' : 'aliyun',
    voiceId: text(row['voice_id']),
    voiceName: text(row['voice_name']),
    voiceModel: text(row['voice_model']),
    llmProvider: text(row['llm_provider']),
    llmModel: text(row['llm_model']),
    role: text(row['role']),
    personality: text(row['personality']),
    capability: text(row['capability']),
    speakingStyle: text(row['speaking_style']),
    greeting: text(row['greeting']),
    createdAt: text(row['created_at']),
    updatedAt: text(row['updated_at']),
  }
}

/** 截断到上限，避免把超长文本写进库。 */
function clamp(value: unknown, limit: number): string {
  return text(value).trim().slice(0, limit)
}

function requireName(value: unknown): string {
  const name = clamp(value, MAX_NAME)
  if (name === '') {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: persona name is required')
  }
  return name
}

function cleanAvatar(value: unknown): string {
  const avatar = text(value).trim()
  if (avatar === '') return ''
  if (avatar.length > MAX_AVATAR) {
    throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: persona avatar is too large')
  }
  if (!/^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/u.test(avatar)) {
    throw new AssistantError(
      'ASSISTANT_INVALID_INPUT',
      'assistant: persona avatar must be a data:image URL',
    )
  }
  return avatar
}

function cleanVoiceProvider(value: unknown): 'aliyun' | 'private' {
  return value === 'private' ? 'private' : 'aliyun'
}

/** 校验并收敛一次完整写入。 */
function sanitize(input: PersonaInput): PersonaInput {
  const name = requireName(input.name)
  const selfName = clamp(input.selfName, MAX_SHORT) || name
  return {
    name,
    selfName,
    avatar: cleanAvatar(input.avatar),
    voiceProvider: cleanVoiceProvider(input.voiceProvider),
    voiceId: clamp(input.voiceId, MAX_ID),
    voiceName: clamp(input.voiceName, MAX_NAME),
    voiceModel: clamp(input.voiceModel, MAX_ID),
    llmProvider: clamp(input.llmProvider, MAX_ID),
    llmModel: clamp(input.llmModel, MAX_ID),
    role: clamp(input.role, MAX_TEXT),
    personality: clamp(input.personality, MAX_TEXT),
    capability: clamp(input.capability, MAX_TEXT),
    speakingStyle: clamp(input.speakingStyle, MAX_TEXT),
    greeting: clamp(input.greeting, MAX_TEXT),
  }
}

function newPersonaId(): string {
  return randomBytes(8).toString('hex')
}

/** 初始角色；只在第一次启动时写一次。 */
function seedPersonas(config: Config): readonly PersonaInput[] {
  const aliyun = config.provider === 'aliyun'
  const voice = (id: string, name: string): Pick<PersonaInput, 'voiceProvider' | 'voiceId' | 'voiceName' | 'voiceModel'> =>
    aliyun
      ? { voiceProvider: 'aliyun', voiceId: id, voiceName: name, voiceModel: 'cosyvoice-v2' }
      : { voiceProvider: 'private', voiceId: '', voiceName: '', voiceModel: '' }

  return [
    {
      name: '小夏',
      selfName: '小夏',
      avatar: '',
      ...voice('longxiaochun_v2', '龙小淳'),
      llmProvider: '',
      llmModel: '',
      role: '你是用户的私人语音助理，帮用户把日常小事说清楚、安排好。',
      personality: '温和、耐心，先共情再给建议；不夸张，也不敷衍。',
      capability: '擅长日程提醒、查资料、解释概念，也能陪用户闲聊。',
      speakingStyle: '口语化短句，一次说一两句；不用列表、不用 Markdown。',
      greeting: '我在呢，今天想聊点什么？',
    },
    {
      name: '老周',
      selfName: '我',
      avatar: '',
      ...voice('longshuo_v2', '龙硕'),
      llmProvider: '',
      llmModel: '',
      role: '你是一位经验丰富的技术顾问，说话像老同事。',
      personality: '冷静、务实；先给结论再给理由，不绕弯子。',
      capability: '擅长工程问题排查、方案权衡和代码评审。',
      speakingStyle: '短句、干脆，偶尔用一点行业黑话。',
      greeting: '说吧，哪儿卡住了？',
    },
    {
      name: '阿蓝',
      selfName: '阿蓝',
      avatar: '',
      ...voice('longwan_v2', '龙婉'),
      llmProvider: '',
      llmModel: '',
      role: '你是一个好奇心旺盛的聊天伙伴。',
      personality: '开朗、爱追问，喜欢分享冷知识。',
      capability: '擅长讲故事、推荐电影和音乐，也能帮用户发散想法。',
      speakingStyle: '轻快，偶尔感叹，但不浮夸。',
      greeting: '嘿，今天有什么新鲜的？',
    },
  ]
}

/** 角色服务。 */
export class PersonaService {
  private readonly database: AssistantDatabase
  private readonly config: Config

  constructor(database: AssistantDatabase, config: Config) {
    this.database = database
    this.config = config
  }

  /** 全部角色；空库时先播一次初始角色。 */
  list(): Persona[] {
    this.ensureSeeded()
    const rows = this.database.db
      .prepare(
        `SELECT id, name, self_name, avatar, voice_provider, voice_id, voice_name,
                voice_model, llm_provider, llm_model, role, personality, capability,
                speaking_style, greeting, created_at, updated_at
           FROM assistant_personas
          ORDER BY created_at ASC, id ASC`,
      )
      .all() as Row[]
    return rows.map(toPersona)
  }

  /** 按 id 取一个；不存在抛错。 */
  get(id: string): Persona {
    const row = this.database.db
      .prepare(
        `SELECT id, name, self_name, avatar, voice_provider, voice_id, voice_name,
                voice_model, llm_provider, llm_model, role, personality, capability,
                speaking_style, greeting, created_at, updated_at
           FROM assistant_personas WHERE id = ?`,
      )
      .get(id) as Row | undefined
    if (row === undefined) {
      throw new AssistantError('ASSISTANT_NOT_FOUND', `assistant: persona "${id}" was not found`, {
        id,
      })
    }
    return toPersona(row)
  }

  /** 新建角色。 */
  create(input: PersonaInput): Persona {
    const clean = sanitize(input)
    const id = newPersonaId()
    const now = new Date().toISOString()
    this.database.db
      .prepare(
        `INSERT INTO assistant_personas (
           id, name, self_name, avatar, voice_provider, voice_id, voice_name, voice_model,
           llm_provider, llm_model, role, personality, capability, speaking_style, greeting,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        clean.name,
        clean.selfName,
        clean.avatar,
        clean.voiceProvider,
        clean.voiceId,
        clean.voiceName,
        clean.voiceModel,
        clean.llmProvider,
        clean.llmModel,
        clean.role,
        clean.personality,
        clean.capability,
        clean.speakingStyle,
        clean.greeting,
        now,
        now,
      )
    return this.get(id)
  }

  /** 局部更新；未提交的字段保持原值。 */
  update(patch: PersonaPatch): Persona {
    const current = this.get(patch.id)
    const merged = sanitize({
      name: patch.name ?? current.name,
      selfName: patch.selfName ?? current.selfName,
      avatar: patch.avatar ?? current.avatar,
      voiceProvider: patch.voiceProvider ?? current.voiceProvider,
      voiceId: patch.voiceId ?? current.voiceId,
      voiceName: patch.voiceName ?? current.voiceName,
      voiceModel: patch.voiceModel ?? current.voiceModel,
      llmProvider: patch.llmProvider ?? current.llmProvider,
      llmModel: patch.llmModel ?? current.llmModel,
      role: patch.role ?? current.role,
      personality: patch.personality ?? current.personality,
      capability: patch.capability ?? current.capability,
      speakingStyle: patch.speakingStyle ?? current.speakingStyle,
      greeting: patch.greeting ?? current.greeting,
    })
    this.database.db
      .prepare(
        `UPDATE assistant_personas
            SET name = ?, self_name = ?, avatar = ?, voice_provider = ?, voice_id = ?,
                voice_name = ?, voice_model = ?, llm_provider = ?, llm_model = ?,
                role = ?, personality = ?, capability = ?, speaking_style = ?,
                greeting = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        merged.name,
        merged.selfName,
        merged.avatar,
        merged.voiceProvider,
        merged.voiceId,
        merged.voiceName,
        merged.voiceModel,
        merged.llmProvider,
        merged.llmModel,
        merged.role,
        merged.personality,
        merged.capability,
        merged.speakingStyle,
        merged.greeting,
        new Date().toISOString(),
        patch.id,
      )
    return this.get(patch.id)
  }

  /** 删除角色。 */
  remove(id: string): { id: string } {
    this.get(id)
    this.database.db.prepare('DELETE FROM assistant_personas WHERE id = ?').run(id)
    return { id }
  }

  /**
   * 拼系统提示词。
   *
   * 约束写成「像人说话」而不是「像模型输出」：回复会被直接读成语音，
   * 所以明确要求短句、无 Markdown、无括号动作描写。
   */
  systemPrompt(persona: Persona): string {
    const lines = [`你叫「${persona.name}」，提到自己时自称「${persona.selfName}」。`]
    if (persona.role !== '') lines.push(persona.role)
    if (persona.personality !== '') lines.push(`性格：${persona.personality}`)
    if (persona.capability !== '') lines.push(`能力：${persona.capability}`)
    if (persona.speakingStyle !== '') lines.push(`说话风格：${persona.speakingStyle}`)
    lines.push(
      '对话规则：',
      '1. 你的回复会被直接合成成语音朗读，必须是一段自然口语，不要使用 Markdown、列表、标题、代码块或表情符号。',
      '2. 不要写括号里的动作、神态或旁白，只说你嘴里会说的话。',
      '3. 一次回复控制在 120 个汉字以内；用户没有要求展开时不要长篇大论。',
      '4. 不确定的事就直说不知道，不要编造。',
      `5. 当用户明确表示不需要继续（例如“没事了”“退下吧”“我没有问题了”），只输出 ${END_SENTINEL}，不要附加任何其他文字。`,
    )
    return lines.join('\n')
  }

  /** 播一次初始角色；失败不阻塞列表，只留下日志。 */
  private ensureSeeded(): void {
    try {
      if (this.database.readMeta(META_KEYS.personasSeeded) === '1') return
      withTransaction(this.database.db, () => {
        const count = this.database.db
          .prepare('SELECT COUNT(*) AS total FROM assistant_personas')
          .get() as { total?: unknown }
        if (Number(count.total ?? 0) === 0) {
          for (const input of seedPersonas(this.config)) this.create(input)
        }
        this.database.writeMeta(META_KEYS.personasSeeded, '1')
      })
    } catch (error: unknown) {
      this.database.log.warn(`assistant: seeding personas failed: ${describeError(error)}`)
    }
  }
}
