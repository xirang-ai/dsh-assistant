/**
 * 草稿的纯函数：归一化地址、字段校验、探测目标描述。
 *
 * 宿主与浏览器共用这一份逻辑（客户端不重新实现规则，只在提交前挡一次；真正
 * 的判定仍以宿主为准）。因此本文件不许 import 任何 Node 内置模块。
 *
 * @module
 */
import { SERVICE_IDS } from './types.ts'
import type {
  AliyunDraft,
  CosyProvider,
  DraftField,
  PrivateDraft,
  ServiceConfigDraft,
  ServiceId,
} from './types.ts'

/** 阿里云默认网关（北京）。留空即用它。 */
export const BEIJING_GATEWAY = 'dashscope.aliyuncs.com'

/** API Key 环境变量的默认名。 */

/** 私有部署的默认端口。 */
export const DEFAULT_PORT = 50_000

/** 校验结果：`errors` 的键是表单字段，值是要翻译的文案键。 */
export interface DraftValidation {
  readonly ok: boolean
  readonly errors: Partial<Record<DraftField, string>>
}

/**
 * 把用户填的网关地址归一化成 dashscope 需要的 `…/api/v1` 形式。
 *
 * - 空串 → 空串（表示北京默认网关）；
 * - 只写域名 → `https://<域名>/api/v1`；
 * - 写了 scheme 但没写路径 → 补 `/api/v1`；
 * - 末尾斜杠一律去掉；写了未知路径则原样保留（由 Agent 判断）。
 */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '')
  if (trimmed === '') return ''
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return ''
  }
  const path = url.pathname.replace(/\/+$/, '')
  return `${url.origin}${path === '' ? '/api/v1' : path}`
}

/** 一句给人看的网关描述：留空时说「北京（默认）」。 */
export function describeGateway(draft: ServiceConfigDraft): string {
  if (draft.provider === 'private') {
    const { address, port } = draft.private.cosyVoice
    return address === '' ? '' : `${address}:${port}`
  }
  return draft.aliyun.baseUrl.trim() === '' ? '' : normalizeBaseUrl(draft.aliyun.baseUrl)
}

/** 校验一行「主机或 IP」：不许带 scheme、路径、端口、空白。 */
function addressProblem(value: string): string | null {
  if (value.trim() === '') return 'assistant.cosyvoice.form.error.addressEmpty'
  if (/\s/.test(value) || value.includes('/') || value.includes('://')) {
    return 'assistant.cosyvoice.form.error.addressFormat'
  }
  // IPv6 字面量允许方括号与其中的冒号，其余情况冒号意味着把端口写进了地址。
  const ipv6 = value.startsWith('[') && value.endsWith(']')
  if (!ipv6 && value.includes(':')) return 'assistant.cosyvoice.form.error.addressFormat'
  return null
}

/** 校验端口：1–65535 的整数。 */
function portProblem(value: number): string | null {
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    return 'assistant.cosyvoice.form.error.portRange'
  }
  return null
}

/** 校验网关地址：可留空；非空必须是 http(s)、无空白、无查询串与片段。 */
function baseUrlProblem(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed === '') return null
  if (/\s/.test(trimmed) || trimmed.includes('?') || trimmed.includes('#')) {
    return 'assistant.cosyvoice.form.error.baseUrlFormat'
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const url = new URL(withScheme)
    if (url.hostname === '') return 'assistant.cosyvoice.form.error.baseUrlFormat'
  } catch {
    return 'assistant.cosyvoice.form.error.baseUrlFormat'
  }
  return null
}

/** 校验阿里云链路的字段；API Key 是否已填不在这里判断（缺 Key 要变成红灯）。 */
export function validateAliyun(aliyun: AliyunDraft): Partial<Record<DraftField, string>> {
  const errors: Partial<Record<DraftField, string>> = {}
  const baseUrl = baseUrlProblem(aliyun.baseUrl)
  if (baseUrl !== null) errors.baseUrl = baseUrl
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(aliyun.workspaceId) && aliyun.workspaceId !== '') {
    errors.workspaceId = 'assistant.cosyvoice.form.error.workspaceId'
  }
  // 没填 Key 不是「字段填错」：它必须变成三盏 missing-credential 的红灯，
  // 所以不参与表单校验，否则用户连「测试」都点不了。
  // 合成模型与默认音色不再在设置页里选：音色由每个角色各自绑定，合成时
  // 用角色自己的 model，所以这两项留空是合法状态，不参与表单校验。
  if (aliyun.asrModel.trim() === '') errors.asrModel = 'assistant.cosyvoice.form.error.modelEmpty'
  if (aliyun.apiKey.trim() !== '' && /\s/.test(aliyun.apiKey)) {
    errors.apiKey = 'assistant.cosyvoice.form.error.apiKey'
  }
  if (/\s/.test(aliyun.pythonPath)) errors.pythonPath = 'assistant.cosyvoice.form.error.pythonPath'
  return errors
}

/** 校验私有部署链路的字段；两个目标至少填一个。 */
export function validatePrivate(
  draft: PrivateDraft,
): Partial<Record<DraftField, string>> {
  const errors: Partial<Record<DraftField, string>> = {}
  const cosyEmpty = draft.cosyVoice.address.trim() === ''
  const asrEmpty = draft.asr.address.trim() === ''
  if (cosyEmpty && asrEmpty) {
    errors.cosyAddress = 'assistant.cosyvoice.form.error.addressEmpty'
    errors.asrAddress = 'assistant.cosyvoice.form.error.addressEmpty'
  }
  if (!cosyEmpty) {
    const problem = addressProblem(draft.cosyVoice.address)
    if (problem !== null) errors.cosyAddress = problem
    const port = portProblem(draft.cosyVoice.port)
    if (port !== null) errors.cosyPort = port
  }
  if (!asrEmpty) {
    const problem = addressProblem(draft.asr.address)
    if (problem !== null) errors.asrAddress = problem
    const port = portProblem(draft.asr.port)
    if (port !== null) errors.asrPort = port
  }
  return errors
}

/** 按接入方式校验整份草稿。 */
export function validateDraft(draft: ServiceConfigDraft): DraftValidation {
  const errors =
    draft.provider === 'aliyun' ? validateAliyun(draft.aliyun) : validatePrivate(draft.private)
  return { ok: Object.keys(errors).length === 0, errors }
}

/** 三个灯各自「比什么」；任意一项变化都让这一盏灯回到未检查。 */
export function describeTargets(draft: ServiceConfigDraft): Record<ServiceId, string> {
  if (draft.provider === 'private') {
    const cosy = `private:cosy:${draft.private.cosyVoice.address}:${draft.private.cosyVoice.port}`
    const asr = `private:asr:${draft.private.asr.protocol}:${draft.private.asr.address}:${draft.private.asr.port}`
    return { synthesis: cosy, timbre: cosy, asr }
  }
  const gateway = normalizeBaseUrl(draft.aliyun.baseUrl) || BEIJING_GATEWAY
  const scope = `aliyun:${gateway}:${draft.aliyun.workspaceId}`
  return {
    synthesis: `${scope}:${draft.aliyun.ttsModel}`,
    timbre: scope,
    asr: `${scope}:${draft.aliyun.asrModel}`,
  }
}

/** 当前接入方式下「还缺必填项」的灯；缺哪盏，哪盏就是 not-configured。 */
export function unconfiguredServices(draft: ServiceConfigDraft): ServiceId[] {
  if (draft.provider === 'aliyun') {
    // 阿里云只剩识别模型是必填：合成模型与默认音色改由每个角色绑定，
    // 设置页不再展示，空着也能正常探测。
    if (draft.aliyun.asrModel.trim() === '') return [...SERVICE_IDS]
    return []
  }
  const { cosyVoice, asr } = draft.private
  const missing: ServiceId[] = []
  if (cosyVoice.address.trim() === '') missing.push('synthesis', 'timbre')
  if (asr.address.trim() === '') missing.push('asr')
  return missing
}

/** 阿里云链路是不是「必填项齐了但还没填 API Key」。 */
export function credentialMissing(draft: ServiceConfigDraft): boolean {
  return draft.provider === 'aliyun' && draft.aliyun.apiKey.trim() === ''
}

/**
 * 把 API Key 折成可展示的样子：保留前 3 位与后 4 位，中间打码。
 * 太短的 Key 全部打码，避免掩码本身就泄露了大半。
 * @param key - 明文 Key。
 */
export function maskApiKey(key: string): string {
  const value = key.trim()
  if (value === '') return ''
  if (value.length <= 10) return '•'.repeat(Math.min(value.length, 8))
  return `${value.slice(0, 3)}…${value.slice(-4)}`
}

/** 深拷贝一份草稿，供表单做不可变更新。 */
export function cloneDraft(draft: ServiceConfigDraft): ServiceConfigDraft {
  return {
    provider: draft.provider,
    aliyun: { ...draft.aliyun },
    private: {
      cosyVoice: { ...draft.private.cosyVoice },
      asr: { ...draft.private.asr },
      voice: draft.private.voice,
    },
  }
}

/** 面板判断「结果来自未保存的配置」用；只比较用户能改的字段。 */
export function sameDraft(a: ServiceConfigDraft, b: ServiceConfigDraft): boolean {
  return (
    a.provider === b.provider &&
    JSON.stringify(a.aliyun) === JSON.stringify(b.aliyun) &&
    JSON.stringify(a.private) === JSON.stringify(b.private)
  )
}

/** 接入方式的中文名，用于提示词（界面文案走字典）。 */
export function providerLabel(provider: CosyProvider): string {
  return provider === 'aliyun' ? '阿里云百炼' : '私有部署'
}
