/**
 * 插件自有错误、错误码与脱敏助手。
 *
 * 所有面向用户的失败都带一个稳定错误码：日志里出现的是码，界面按
 * `assistant.error.<CODE>` 查双语字典。路径与密钥出境前必须脱敏
 * （AGENTS.md R14/R27）。
 *
 * @module
 */
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { homedir } from 'node:os'

/** 稳定错误码；新增即视为对外契约，必须同步 `locale/*.json`。 */
export type AssistantErrorCode =
  | 'ASSISTANT_INVALID_CONFIG'
  | 'ASSISTANT_INVALID_INPUT'
  | 'ASSISTANT_NOT_FOUND'
  | 'ASSISTANT_CONFLICT'
  | 'ASSISTANT_UNAVAILABLE'
  | 'ASSISTANT_INTERNAL'

/**
 * 把任意抛出物转成一行可读文本。
 * @param error - 任意 `catch` 到的值。
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message === '' ? error.name : error.message
  if (typeof error === 'string') return error
  try {
    const encoded = JSON.stringify(error)
    return typeof encoded === 'string' ? encoded : String(error)
  } catch {
    return String(error)
  }
}

/**
 * 给低层失败包上一层操作语境，保留 `cause` 供日志展开。
 * @param operation - 例如 `startup failed for $DSH_HOME/...`。
 * @param cause - 原始错误。
 */
export function contextualError(operation: string, cause: unknown): Error {
  return new Error(`assistant: ${operation}: ${describeError(cause)}`, { cause })
}

/** 带稳定错误码的失败；`params` 供文案占位符使用。 */
export class AssistantError extends Error {
  readonly code: AssistantErrorCode
  readonly params: Readonly<Record<string, string | number>>

  /**
   * @param code - 稳定错误码。
   * @param message - 英文开发者信息（写日志，不进界面）。
   * @param params - 文案占位符的取值。
   */
  constructor(
    code: AssistantErrorCode,
    message: string,
    params: Readonly<Record<string, string | number>> = {},
  ) {
    super(message)
    this.name = 'AssistantError'
    this.code = code
    this.params = params
  }
}

/**
 * 收敛任意抛出物，保证调用方总能拿到带错误码的失败。
 * @param error - 任意 `catch` 到的值。
 */
export function asAssistantError(error: unknown): AssistantError {
  if (error instanceof AssistantError) return error
  return new AssistantError('ASSISTANT_INTERNAL', describeError(error))
}

/**
 * 错误码到字典键的映射。
 * @param code - 稳定错误码。
 */
export function errorMessageKey(code: AssistantErrorCode): string {
  return `assistant.error.${code}`
}

/**
 * 把绝对路径收敛成可写进日志的展示形式。
 *
 * `$DSH_HOME` 先于 `~` 匹配：默认 home 就落在用户目录里，反过来会被 `~` 吃掉。
 * @param path - 绝对路径。
 */
export function toDisplayPath(path: string): string {
  const dshHome = dshHomePath()
  if (path === dshHome) return '$DSH_HOME'
  if (path.startsWith(`${dshHome}/`)) return `$DSH_HOME/${path.slice(dshHome.length + 1)}`
  const home = homedir()
  if (path === home) return '~'
  if (path.startsWith(`${home}/`)) return `~/${path.slice(home.length + 1)}`
  return path
}

/**
 * 抹掉文本里的已知口令与 `scheme://user:pass@host` 形式的凭据。
 * @param text - 可能含密钥的文本。
 * @param secrets - 调用方已知的明文密钥。
 */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text
  for (const secret of secrets) {
    if (secret.length === 0) continue
    result = result.split(secret).join('***')
  }
  return result.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1***@')
}
