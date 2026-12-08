/**
 * 结束意图：本地短句快速路径 + 模型哨兵解析。
 *
 * 本地只认短句，且先判否定；长句和模糊表达交给模型。这样「没事了」不用等
 * 一轮 LLM，而「我没事了但是还有个问题」不会被误判。
 *
 * @module
 */
import { END_SENTINEL } from '../shared/end-sentinel.ts'

/** 本地判断结果。 */
export type EndIntent = 'end' | 'continue'

const MAX_LOCAL_CHARS = 30

const NEGATIVE = [
  '还有问题',
  '别结束',
  '先别',
  '不要结束',
  '不是没事',
  '但是',
  '不过',
  'but',
  'however',
] as const

const CHINESE_PHRASES = [
  '没事了',
  '没事啦',
  '没事儿了',
  '先到这里',
  '就到这里',
  '退下吧',
  '先这样',
  '就这样吧',
  '我没有问题了',
  '没有问题了',
  '不用了',
  '结束吧',
] as const

const ENGLISH_PHRASES = [
  "that's all",
  "that's it",
  'nothing else',
  'no more questions',
  'you can go',
  'you may go',
  'goodbye',
  'bye',
] as const

/** 去标点、去空格、英文小写；保留所有语言的字母与数字。 */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/** 本地快速路径。 */
export function matchLocalEndIntent(text: string): EndIntent {
  const normalized = normalize(text)
  if (normalized === '') return 'continue'
  if (Array.from(normalized).length > MAX_LOCAL_CHARS) return 'continue'
  if (NEGATIVE.some((phrase) => normalized.includes(normalize(phrase)))) return 'continue'
  const phrases = [...CHINESE_PHRASES, ...ENGLISH_PHRASES]
  return phrases.some((phrase) => normalized.includes(normalize(phrase))) ? 'end' : 'continue'
}

/** 剥掉模型可能加在哨兵后面的标点/空白。 */
function stripTrailingPunctuation(text: string): string {
  return text.trim().replace(/[\s。！？!?.,，、；;：:…~～]+$/u, '')
}

/** 解析模型回复：只有严格等于哨兵才算结束。 */
export function parseReplyEnd(
  text: string,
): { readonly kind: 'end' } | { readonly kind: 'text'; readonly text: string } {
  const trimmed = text.trim()
  if (stripTrailingPunctuation(trimmed) === END_SENTINEL) return { kind: 'end' }
  return { kind: 'text', text: trimmed }
}
