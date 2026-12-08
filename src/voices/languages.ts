/**
 * 音色语言标签。
 *
 * 平台返回的语言文本有两种：内置音色表里的自由文本（如「中英双语」「中文粤语」），
 * 以及本地音色表单里用户填的 BCP-47（如 `zh-CN`）。这里把两者归一成少量标签，
 * 供列表打标和筛选使用；原始 `language` 字段仍保留，不丢用户输入。
 */

/** 语言标签；`dialect` 表示官话以外的汉语方言，`other` 表示其他语种。 */
export type VoiceLanguage = 'zh' | 'en' | 'ja' | 'ko' | 'yue' | 'dialect' | 'other'

const DIALECT = /东北话|四川话|上海话|北京话|陕西话|闽南语|天津话|甘肃话|贵州话|河南话|湖北话|江西话|宁夏话|山西话|山东话|云南话|广东话/

/** 把平台语言文本或 BCP-47 归一成语言标签（会去重，保持稳定顺序）。 */
export function languageTags(text: string): readonly VoiceLanguage[] {
  const value = text.trim()
  if (value === '') return []
  const lower = value.toLowerCase()
  const tags = new Set<VoiceLanguage>()

  if (/中文|普通话|汉语|中英|中、英/.test(value) || /^zh\b|^cmn\b/.test(lower)) tags.add('zh')
  if (/英文|英语|美式英语|英式英语|中英|中、英/.test(value) || /^en\b/.test(lower)) tags.add('en')
  if (/日语/.test(value) || /^ja\b/.test(lower)) tags.add('ja')
  if (/韩语/.test(value) || /^ko\b/.test(lower)) tags.add('ko')
  if (/粤语|广东话/.test(value) || /^yue\b/.test(lower)) tags.add('yue')
  if (DIALECT.test(value)) tags.add('dialect')
  if (/法语|德语|俄语|意大利语|西班牙语|葡萄牙语|泰语|印尼语|越南语/.test(value)) tags.add('other')

  if (tags.size === 0) {
    const prefix = lower.split(/[-_]/)[0] ?? ''
    if (prefix === 'zh') tags.add('zh')
    else if (prefix === 'en') tags.add('en')
    else if (prefix === 'ja') tags.add('ja')
    else if (prefix === 'ko') tags.add('ko')
    else if (prefix === 'yue') tags.add('yue')
    else tags.add('other')
  }
  return [...tags]
}

/** 语言标签对应的字典键（不含 `assistant.` 前缀）。 */
export function languageLabelKey(language: VoiceLanguage): string {
  return `assistant.voice.language.${language}`
}
