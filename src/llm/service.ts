/**
 * 对话与模型目录：把面板的一次回复请求接到宿主已接入的 LLM 服务上。
 *
 * 这里不引入 `@deepseek-ai/dsh-llm` 依赖，也不在插件启动时硬依赖它：
 * 用 {@link LlmLike} 描述需要的最小能力，运行时 `ctx.get('llm')` 探测。
 * 宿主没有 LLM 能力时，目录返回空、回复抛 `ASSISTANT_UNAVAILABLE`，
 * 面板照常打开，只是不能聊天。
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'

import type { Config } from '../config.ts'
import { AssistantError, describeError } from '../errors.ts'
import type { PersonaService } from '../personas/service.ts'
import type { ChatReplyResult, ChatTurn, Persona } from '../personas/types.ts'

/** 宿主 LLM 服务的 provider 概况。 */
interface LlmProviderInfo {
  readonly id: string
  readonly name: string
}

/** 宿主 LLM 服务的模型概况。 */
interface LlmModelInfo {
  readonly provider: string
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** 一条流式块；这里只关心文本增量与结束原因。 */
interface LlmStreamChunk {
  readonly type: string
  readonly text?: string
  readonly reason?: { readonly kind?: string; readonly failure?: { readonly message?: string } }
}

/** 一次性请求的最小形状。 */
interface LlmRequest {
  readonly provider: string
  readonly model: string
  readonly messages: readonly {
    readonly role: 'user'
    readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  }[]
  readonly system?: string
  readonly temperature?: number
  readonly maxTokens?: number
  readonly signal?: AbortSignal
}

/** 本插件需要宿主 LLM 提供的最小能力。 */
export interface LlmLike {
  listProviders(): LlmProviderInfo[]
  listModels(provider: string): Promise<LlmModelInfo[]>
  stream(request: LlmRequest): AsyncIterable<LlmStreamChunk>
}

/** 面板可选的模型目录。 */
export interface LlmCatalog {
  /** 宿主是否提供 LLM 服务。 */
  readonly available: boolean
  readonly providers: readonly {
    readonly id: string
    readonly name: string
    readonly error: string | null
    readonly models: readonly {
      readonly id: string
      readonly name: string
      readonly description: string
    }[]
  }[]
  /** 不可用或列举失败时的原因；正常为 null。 */
  readonly error: string | null
}

/**
 * 把底层异常折成一句能给用户看的话。
 *
 * 个别 provider 在没登录时会 reject 一个非 Error 的空值；直接拼进文案会
 * 得到「读取模型失败：undefined」，比没有原因更糟。这类无信息量的一律
 * 折成 null，让面板走「没有可用模型」的通用说明。
 */
function failureDetail(error: unknown): string | null {
  const detail = describeError(error).trim()
  if (
    detail === '' ||
    detail === 'undefined' ||
    detail === 'null' ||
    detail === '{}' ||
    detail === '[object Object]'
  ) {
    return null
  }
  return detail
}

/** 对话服务。 */
export class ChatService {
  private readonly ctx: Context
  private readonly config: Config
  private readonly personas: PersonaService

  constructor(ctx: Context, config: Config, personas: PersonaService) {
    this.ctx = ctx
    this.config = config
    this.personas = personas
  }

  /** 运行时探测宿主 LLM；每次调用都重新取，宿主热插拔时不用重启面板。 */
  private resolve(): LlmLike | null {
    try {
      const candidate = this.ctx.get('llm') as Partial<LlmLike> | undefined
      if (
        candidate !== undefined &&
        typeof candidate.listProviders === 'function' &&
        typeof candidate.listModels === 'function' &&
        typeof candidate.stream === 'function'
      ) {
        return candidate as LlmLike
      }
      return null
    } catch {
      return null
    }
  }

  /** 列出 DSH 当前已接入的 provider 与模型。 */
  async catalog(): Promise<LlmCatalog> {
    const llm = this.resolve()
    if (llm === null) {
      return { available: false, providers: [], error: 'llm service is not available' }
    }
    try {
      const providers = llm.listProviders()
      const groups = await Promise.all(
        providers.map(async (provider) => {
          try {
            const models = await llm.listModels(provider.id)
            return {
              id: provider.id,
              name: provider.name,
              error: null,
              models: models
                .filter((model) => model.provider === '' || model.provider === provider.id)
                .map((model) => ({
                  id: model.id,
                  name: model.name,
                  description: model.description ?? '',
                })),
            }
          } catch (error: unknown) {
            // 单个服务读不到模型（未登录、密钥失效、网络）不该拖垮整张目录；
            // 把原因带上，面板才能给出「为什么这里是空的」。
            return { id: provider.id, name: provider.name, error: failureDetail(error), models: [] }
          }
        }),
      )
      return { available: true, providers: groups, error: null }
    } catch (error: unknown) {
      return { available: false, providers: [], error: describeError(error) }
    }
  }

  /** 用角色的人设与历史生成一段回复。 */
  async reply(personaId: string, history: readonly ChatTurn[]): Promise<ChatReplyResult> {
    const persona = this.personas.get(personaId)
    const llm = this.resolve()
    if (llm === null) {
      throw new AssistantError('ASSISTANT_UNAVAILABLE', 'assistant: llm service is not available')
    }
    const route = await this.pickRoute(llm, persona)
    const turns = normalizeHistory(history)
    if (turns.length === 0) {
      throw new AssistantError('ASSISTANT_INVALID_INPUT', 'assistant: chat history is empty')
    }

    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort()
    }, this.config.toolTimeoutMs)

    let answer = ''
    try {
      const request: LlmRequest = {
        provider: route.provider,
        model: route.model,
        system: this.personas.systemPrompt(persona),
        temperature: 0.6,
        maxTokens: 512,
        messages: turns.map((turn) => ({
          role: 'user',
          content: [
            {
              type: 'text',
              text: turn.role === 'assistant' ? `${persona.name}：${turn.text}` : turn.text,
            },
          ],
        })),
        signal: controller.signal,
      }
      for await (const chunk of llm.stream(request)) {
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') answer += chunk.text
        if (chunk.type === 'finish') {
          const kind = chunk.reason?.kind
          if (kind === 'error' || kind === 'aborted') {
            const detail = chunk.reason?.failure?.message ?? kind
            throw new AssistantError('ASSISTANT_UNAVAILABLE', `assistant: model call failed: ${detail}`)
          }
        }
      }
    } finally {
      clearTimeout(timer)
    }

    const trimmed = answer.trim()
    if (trimmed === '') {
      throw new AssistantError('ASSISTANT_UNAVAILABLE', 'assistant: model returned an empty reply')
    }
    return { text: trimmed, provider: route.provider, model: route.model }
  }

  /** 角色没选模型时退回第一个可用模型，避免「建完角色却聊不了」。 */
  private async pickRoute(
    llm: LlmLike,
    persona: Persona,
  ): Promise<{ provider: string; model: string }> {
    if (persona.llmProvider !== '' && persona.llmModel !== '') {
      return { provider: persona.llmProvider, model: persona.llmModel }
    }
    for (const provider of llm.listProviders()) {
      try {
        const models = await llm.listModels(provider.id)
        const first = models[0]
        if (first !== undefined) return { provider: provider.id, model: first.id }
      } catch {
        // 这个 provider 不可用就看下一个。
      }
    }
    throw new AssistantError('ASSISTANT_UNAVAILABLE', 'assistant: no llm model is available')
  }
}

/** 收敛历史：丢空文本、只保留最后 12 轮、确保最后一条是用户。 */
function normalizeHistory(history: readonly ChatTurn[]): readonly ChatTurn[] {
  const turns = history
    .filter((turn) => turn.text.trim() !== '')
    .slice(-12)
    .map((turn) => ({ role: turn.role, text: turn.text.trim().slice(0, 2_000) }))
  while (turns.length > 0 && turns[turns.length - 1]?.role !== 'user') turns.pop()
  return turns
}
