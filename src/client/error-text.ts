/**
 * 客户端错误文案：错误码是契约（AGENTS.md R27），但音色管理的平台拒绝、
 * 音频不合规等原因必须原样让用户看到，不能被一句泛化译文盖掉。
 *
 * @module
 */
import type { TranslateFn } from './context.ts'

/** 取出 Remote 错误里的错误码（没有就返回 undefined）。 */
export function errorCode(error: unknown): string | undefined {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { readonly code?: unknown }).code
      : undefined
  return typeof code === 'string' ? code : undefined
}

/** 把异常翻成一句人话：已知错误码走字典，其余原样显示。 */
export function errorText(error: unknown, t: TranslateFn): string {
  const code = errorCode(error)
  if (code !== undefined && code.startsWith('ASSISTANT_')) {
    return t(`assistant.error.${code}`)
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * 操作失败文案：优先保留宿主给的细节（已脱敏），细节为空才回落到错误码译文。
 * 平台拒绝、额度不足、音频不合规都属于这一类。
 */
export function actionErrorText(error: unknown, t: TranslateFn): string {
  const message = error instanceof Error ? error.message.trim() : String(error).trim()
  if (message !== '') return message
  const code = errorCode(error)
  if (code !== undefined && code.startsWith('ASSISTANT_')) {
    return t(`assistant.error.${code}`)
  }
  return t('assistant.error.ASSISTANT_INTERNAL')
}
