/**
 * 角色设定的纯 JSON 契约。
 *
 * 一个角色把「怎么说话」和「用谁的声音说」绑在一起：音色随角色保存，
 * 首页选角色就同时决定了回复的人设与合成音色；LLM 也按角色单独选择，
 * 便于同一个面板里放不同风格的助手。
 *
 * @module
 */

/** 角色绑定的音色接入方式。 */
export type PersonaVoiceProvider = 'aliyun' | 'private'

/** 一个可对话的角色。 */
export interface Persona {
  /** 角色 id（随机十六进制）。 */
  readonly id: string
  /** 角色昵称。 */
  readonly name: string
  /** 角色自称。 */
  readonly selfName: string
  /** 头像：空串表示用昵称首字，也接受 data:image/* 数据 URL。 */
  readonly avatar: string
  /** 绑定的音色接入方式。 */
  readonly voiceProvider: PersonaVoiceProvider
  /** 绑定的音色 id；空串表示还没选。 */
  readonly voiceId: string
  /** 音色展示名快照。 */
  readonly voiceName: string
  /** 阿里云合成模型；私有部署为空串。 */
  readonly voiceModel: string
  /** 对话使用的 LLM provider；空串表示自动选第一个可用项。 */
  readonly llmProvider: string
  /** 对话使用的 LLM model；空串表示自动选第一个可用项。 */
  readonly llmModel: string
  /** 角色描述：这个角色是谁、处于什么场景。 */
  readonly role: string
  /** 性格描述。 */
  readonly personality: string
  /** 能力描述。 */
  readonly capability: string
  /** 说话风格。 */
  readonly speakingStyle: string
  /** 开场白。 */
  readonly greeting: string
  /** 创建时间（ISO 8601，UTC）。 */
  readonly createdAt: string
  /** 最近一次更新时间（ISO 8601，UTC）。 */
  readonly updatedAt: string
}

/** 新建角色时面板提交的字段。 */
export type PersonaInput = Omit<Persona, 'id' | 'createdAt' | 'updatedAt'>

/** 编辑角色：只带 id 与需要改的字段。 */
export type PersonaPatch = Partial<PersonaInput> & { readonly id: string }

/** 一轮对话；只保留文本，历史由面板持有。 */
export interface ChatTurn {
  readonly role: 'user' | 'assistant'
  readonly text: string
}

/** `chat.reply` 的请求。 */
export interface ChatReplyPayload {
  readonly personaId: string
  /** 最近若干轮对话，按时间正序；最后一条是用户的这句话。 */
  readonly history: readonly ChatTurn[]
}

/** `chat.reply` 的结果。 */
export interface ChatReplyResult {
  readonly text: string
  /** 实际使用的 provider；面板用来解释「为什么是这个模型」。 */
  readonly provider: string
  /** 实际使用的 model。 */
  readonly model: string
}
