/**
 * 阿里云百炼的预置音色。
 *
 * 百炼的 `voices.list` 只返回账号下复刻/自建的音色，不含平台内置音色（实测
 * 账号里 voices=[]、total_count=0）。因此合成模型下拉里的音色候选要由这里补一份，
 * 否则用户只能手填 voice id。
 *
 * 数据来自官方「音色列表」：`CosyVoice-v2`、`CosyVoice-v3-Flash`、
 * `CosyVoice-v3-plus`、`千问3-TTS` / `千问-TTS` 四张表。按模型系列过滤：
 * - `cosyvoice-v2*` → v2；
 * - `cosyvoice-v3*` → v3；
 * - `qwen3-tts*` / `qwen-tts*` / `qwen-audio-*-tts*` → 千问音色。
 *
 * 认不出系列时返回空数组，界面仍允许手填，避免把不兼容的音色硬塞给模型。
 */

import { languageTags, type VoiceLanguage } from '../voices/languages.ts'

/** 一条平台内置音色。 */
export interface AliyunPresetVoice {
  readonly id: string
  readonly name: string
}

/**
 * 百炼当前支持「声音复刻」的 CosyVoice 目标模型。
 *
 * 复刻音色与 target_model 绑定，创建后只能由同一个模型合成；这里只列本插件
 * 的合成链路能驱动、且官方文档明确支持复刻的模型。顺序按代际从新到旧。
 */
export const ALIYUN_CLONE_MODELS = [
  'cosyvoice-v3.5-plus',
  'cosyvoice-v3.5-flash',
  'cosyvoice-v3-plus',
  'cosyvoice-v3-flash',
  'cosyvoice-v2',
] as const

/** 复刻目标模型。 */
export type AliyunCloneModel = (typeof ALIYUN_CLONE_MODELS)[number]

/** 目标模型是否在官方支持的复刻模型列表里。 */
export function isCloneModel(model: string): model is AliyunCloneModel {
  return (ALIYUN_CLONE_MODELS as readonly string[]).includes(model.trim())
}

const COSYVOICE_V2: readonly AliyunPresetVoice[] = [
  { id: 'longyumi_v2', name: 'YUMI' },
  { id: 'longxiaoxia_v2', name: '龙小夏' },
  { id: 'longxiaochun_v2', name: '龙小淳' },
  { id: 'longjielidou_v2', name: '龙杰力豆' },
  { id: 'longling_v2', name: '龙铃' },
  { id: 'longke_v2', name: '龙可' },
  { id: 'longxian_v2', name: '龙仙' },
  { id: 'longshu_v2', name: '龙书' },
  { id: 'longjing_v2', name: '龙婧' },
  { id: 'longshuo_v2', name: '龙硕' },
  { id: 'longxiaobai_v2', name: '龙小白' },
  { id: 'loongstella_v2', name: 'loongstella' },
  { id: 'loongbella_v2', name: 'Bella2.0' },
  { id: 'longfeifei_v2', name: '龙菲菲' },
  { id: 'longze_v2', name: '龙泽' },
  { id: 'longhao_v2', name: '龙浩' },
  { id: 'longqiang_v2', name: '龙嫱' },
  { id: 'longwan_v2', name: '龙婉' },
  { id: 'longcheng_v2', name: '龙橙' },
  { id: 'longyan_v2', name: '龙颜' },
  { id: 'longhan_v2', name: '龙寒' },
  { id: 'longhua_v2', name: '龙华' },
  { id: 'longxiaocheng_v2', name: '龙小诚' },
  { id: 'longzhe_v2', name: '龙哲' },
  { id: 'longtian_v2', name: '龙天' },
  { id: 'longxing_v2', name: '龙星' },
  { id: 'longshao_v2', name: '龙邵' },
  { id: 'kabuleshen_v2', name: '龙深' },
  { id: 'longyue_v2', name: '龙悦' },
  { id: 'longnan_v2', name: '龙楠' },
  { id: 'longmiao_v2', name: '龙妙' },
  { id: 'longxiu_v2', name: '龙修' },
  { id: 'longyuan_v2', name: '龙媛' },
  { id: 'longlaotie_v2', name: '龙老铁' },
  { id: 'longjiayi_v2', name: '龙嘉怡' },
  { id: 'longtao_v2', name: '龙桃' },
  { id: 'longjin_v2', name: '龙津' },
  { id: 'libai_v2', name: '李白' },
  { id: 'longfei_v2', name: '龙飞' },
  { id: 'loongriko_v2', name: 'Riko (莉子)' },
  { id: 'loongyuuna_v2', name: 'loongyuuna' },
  { id: 'loongyuuma_v2', name: 'loongyuuma' },
  { id: 'loongjihun_v2', name: 'loongjihun' },
  { id: 'loongeva_v2', name: 'loongeva' },
  { id: 'loongbrian_v2', name: 'loongbrian' },
  { id: 'loongluna_v2', name: 'loongluna' },
  { id: 'loongluca_v2', name: 'loongluca' },
  { id: 'loongemily_v2', name: 'loongemily' },
  { id: 'loongeric_v2', name: 'loongeric' },
  { id: 'loongabby_v2', name: 'loongabby' },
  { id: 'loongannie_v2', name: 'loongannie' },
  { id: 'loongandy_v2', name: 'loongandy' },
  { id: 'loongava_v2', name: 'loongava' },
  { id: 'loongbeth_v2', name: 'loongbeth' },
  { id: 'loongbetty_v2', name: 'loongbetty' },
  { id: 'loongcindy_v2', name: 'loongcindy' },
  { id: 'loongcally_v2', name: 'loongcally' },
  { id: 'loongdavid_v2', name: 'loongdavid' },
  { id: 'loongdonna_v2', name: 'loongdonna' },
  { id: 'loongkyong_v2', name: 'loongkyong' },
  { id: 'loongtomoka_v2', name: 'loongtomoka' },
  { id: 'loongtomoya_v2', name: 'loongtomoya' },
]

const COSYVOICE_V3_FLASH: readonly AliyunPresetVoice[] = [
  { id: 'longanhuan', name: '龙安欢' },
  { id: 'longanyang', name: '龙安洋' },
  { id: 'longhuohuo_v3', name: '龙火火' },
  { id: 'longwangwang_v3', name: '龙汪汪' },
  { id: 'longchuanshu_v3', name: '龙川叔' },
  { id: 'longanshuo_v3', name: '龙安朔' },
  { id: 'longfeifei_v3', name: '龙菲菲' },
  { id: 'longhuhu_v3', name: '龙呼呼' },
  { id: 'longanzhi_v3', name: '龙安智' },
  { id: 'longanqin_v3', name: '龙安亲' },
  { id: 'longanling_v3', name: '龙安灵' },
  { id: 'longanya_v3', name: '龙安雅' },
  { id: 'longanwen_v3', name: '龙安温' },
  { id: 'longanyun_v3', name: '龙安昀' },
  { id: 'longjiqi_v3', name: '龙机器' },
  { id: 'longhouge_v3', name: '龙猴哥' },
  { id: 'longanlang_v3', name: '龙安朗' },
  { id: 'longyingmu_v3', name: '龙应沐' },
  { id: 'longanli_v3', name: '龙安莉' },
  { id: 'longwanjun_v3', name: '龙婉君' },
  { id: 'longyichen_v3', name: '龙逸尘' },
  { id: 'longlaobo_v3', name: '龙老伯' },
  { id: 'longlaoyi_v3', name: '龙老姨' },
  { id: 'longyingxiao_v3', name: '龙应笑' },
  { id: 'longyingxun_v3', name: '龙应询' },
  { id: 'longyingtao_v3', name: '龙应桃' },
  { id: 'longanxuan_v3', name: '龙安宣' },
  { id: 'longdaiyu_v3', name: '龙黛玉' },
  { id: 'longanyue_v3', name: '龙安粤' },
  { id: 'longshange_v3', name: '龙陕哥' },
  { id: 'longanmin_v3', name: '龙安闽' },
  { id: 'loongbella_v3', name: 'Bella3.0' },
]


/** CosyVoice-v3-plus 的系统音色（v3-flash 之外的两条旗舰音色）。 */
const COSYVOICE_V3_PLUS: readonly AliyunPresetVoice[] = [
  { id: 'longanhuan', name: '龙安欢' },
  { id: 'longanyang', name: '龙安洋' },
]

const QWEN3_TTS: readonly AliyunPresetVoice[] = [
  { id: 'Cherry', name: '芊悦' },
  { id: 'Ethan', name: '晨煦' },
  { id: 'Nofish', name: '不吃鱼' },
  { id: 'Jennifer', name: '詹妮弗' },
  { id: 'Ryan', name: '甜茶' },
  { id: 'Katerina', name: '卡捷琳娜' },
  { id: 'Elias', name: '墨讲师' },
  { id: 'Jada', name: '上海-阿珍' },
  { id: 'Dylan', name: '北京-晓东' },
  { id: 'Sunny', name: '四川-晴儿' },
  { id: 'Marcus', name: '陕西-秦川' },
  { id: 'Roy', name: '闽南-阿杰' },
  { id: 'Peter', name: '天津-李彼得' },
  { id: 'Rocky', name: '粤语-阿强' },
  { id: 'Kiki', name: '粤语-阿清' },
  { id: 'Eric', name: '四川-程川' },
  { id: 'Chelsie', name: 'Chelsie' },
  { id: 'Serena', name: 'Serena' },
]

/** 官方音色表里的语言原文；只用于打标和筛选，不参与合成。 */
const PRESET_LANGUAGES: Readonly<Record<string, string>> = {
  "Chelsie": "中英双语",
  "Cherry": "中英双语",
  "Dylan": "中文（北京话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Elias": "中中文（普通话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Eric": "中文（四川话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Ethan": "中英双语",
  "Jada": "中文（上海话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Jennifer": "中文（普通话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Katerina": "中文（普通话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Kiki": "中文（粤语）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Marcus": "中文（陕西话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Nofish": "中文（普通话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Peter": "中文（天津话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Rocky": "中文（粤语）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Roy": "中文（闽南语）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Ryan": "中文（普通话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "Serena": "中英双语",
  "Sunny": "中文（四川话）、英语、法语、德语、俄语、意大利语、西班牙语、葡萄牙语、日语、韩语",
  "kabuleshen_v2": "中英双语",
  "libai_v2": "中英双语",
  "longanhuan": "中、英",
  "longanlang_v3": "中英双语",
  "longanli_v3": "中英双语",
  "longanling_v3": "中英双语",
  "longanmin_v3": "中英双语",
  "longanqin_v3": "中英双语",
  "longanshuo_v3": "中英双语",
  "longanwen_v3": "中英双语",
  "longanxuan_v3": "中英双语",
  "longanya_v3": "中英双语",
  "longanyang": "中、英",
  "longanyue_v3": "中英双语",
  "longanyun_v3": "中英双语",
  "longanzhi_v3": "中英双语",
  "longcheng_v2": "中英双语",
  "longchuanshu_v3": "中英双语",
  "longdaiyu_v3": "中英双语",
  "longfei_v2": "中英双语",
  "longfeifei_v2": "中英双语",
  "longfeifei_v3": "中英双语",
  "longhan_v2": "中英双语",
  "longhao_v2": "中英双语",
  "longhouge_v3": "中英双语",
  "longhua_v2": "中英双语",
  "longhuhu_v3": "中英双语",
  "longhuohuo_v3": "中英双语",
  "longjiayi_v2": "中文粤语",
  "longjielidou_v2": "中英双语",
  "longjin_v2": "中英双语",
  "longjing_v2": "中英双语",
  "longjiqi_v3": "中英双语",
  "longke_v2": "中英双语",
  "longlaobo_v3": "中英双语",
  "longlaotie_v2": "中文东北话",
  "longlaoyi_v3": "中英双语",
  "longling_v2": "中英双语",
  "longmiao_v2": "中英双语",
  "longnan_v2": "中英双语",
  "longqiang_v2": "中英双语",
  "longshange_v3": "中英双语",
  "longshao_v2": "中英双语",
  "longshu_v2": "中英双语",
  "longshuo_v2": "中英双语",
  "longtao_v2": "中文粤语",
  "longtian_v2": "中英双语",
  "longwan_v2": "中英双语",
  "longwangwang_v3": "中英双语",
  "longwanjun_v3": "中英双语",
  "longxian_v2": "中英双语",
  "longxiaobai_v2": "中英双语",
  "longxiaocheng_v2": "中英双语",
  "longxiaochun_v2": "中英双语",
  "longxiaoxia_v2": "中英双语",
  "longxing_v2": "中英双语",
  "longxiu_v2": "中英双语",
  "longyan_v2": "中英双语",
  "longyichen_v3": "中英双语",
  "longyingmu_v3": "中英双语",
  "longyingtao_v3": "中英双语",
  "longyingxiao_v3": "中英双语",
  "longyingxun_v3": "中英双语",
  "longyuan_v2": "中英双语",
  "longyue_v2": "中英双语",
  "longyumi_v2": "中英双语",
  "longze_v2": "中英双语",
  "longzhe_v2": "中英双语",
  "loongabby_v2": "美式英语",
  "loongandy_v2": "美式英语",
  "loongannie_v2": "美式英语",
  "loongava_v2": "美式英语",
  "loongbella_v2": "中英双语",
  "loongbella_v3": "中英双语",
  "loongbeth_v2": "美式英语",
  "loongbetty_v2": "美式英语",
  "loongbrian_v2": "英式英语",
  "loongcally_v2": "美式英语",
  "loongcindy_v2": "美式英语",
  "loongdavid_v2": "美式英语",
  "loongdonna_v2": "美式英语",
  "loongemily_v2": "英式英语",
  "loongeric_v2": "英式英语",
  "loongeva_v2": "英式英语",
  "loongjihun_v2": "韩语",
  "loongkyong_v2": "韩语",
  "loongluca_v2": "英式英语",
  "loongluna_v2": "英式英语",
  "loongriko_v2": "日语",
  "loongstella_v2": "中英双语",
  "loongtomoka_v2": "日语",
  "loongtomoya_v2": "日语",
  "loongyuuma_v2": "日语",
  "loongyuuna_v2": "日语",
}

/** 按合成模型返回系统音色；v3.5 与未支持系列返回空数组（允许手填或复刻）。 */
export function presetVoicesForModel(model: string): readonly AliyunPresetVoice[] {
  const id = model.trim().toLowerCase()
  if (id === '') return []
  if (id.startsWith('cosyvoice-v2')) return COSYVOICE_V2
  // v3.5 没有系统音色，必须先复刻或做声音设计；这里返回空，避免给出必然失败的候选。
  if (id.startsWith('cosyvoice-v3.5')) return []
  if (id.startsWith('cosyvoice-v3')) {
    return id.includes('plus') ? COSYVOICE_V3_PLUS : COSYVOICE_V3_FLASH
  }
  // 千问3-TTS 走 HTTP 合成；realtime 版本只支持 WebSocket，暂不列系统音色。
  if (id === 'qwen3-tts-flash') return QWEN3_TTS
  return []
}

/** 一条系统音色的语言标签。 */
export function languagesForVoice(id: string): readonly VoiceLanguage[] {
  return languageTags(PRESET_LANGUAGES[id] ?? '')
}

/**
 * v2 的历史音色 id 没有 `_v2` 后缀（例如 `longxiaochun`），直接拿去合成会报
 * InvalidParameter。命中官方列表时换回带后缀的 id，其余（复刻音色）原样返回。
 */
export function canonicalVoiceId(model: string, id: string): string {
  const voice = id.trim()
  if (!/^cosyvoice-v2/i.test(model.trim()) || voice === '' || /_v2$/i.test(voice)) return voice
  const candidate = `${voice}_v2`
  return COSYVOICE_V2.some((item) => item.id === candidate) ? candidate : voice
}

/** 带合成模型的平台内置音色；角色表单需要知道每条音色该配哪个模型。 */
export interface AliyunPresetEntry extends AliyunPresetVoice {
  readonly model: string
}

/** 面板不再强制选合成模型，音色候选取所有系列的并集（按 id 去重）。 */
export function presetVoicesForAllModels(): readonly AliyunPresetEntry[] {
  const models = ['cosyvoice-v3-flash', 'cosyvoice-v3-plus', 'cosyvoice-v2', 'qwen3-tts-flash']
  const seen = new Set<string>()
  const entries: AliyunPresetEntry[] = []
  for (const model of models) {
    for (const voice of presetVoicesForModel(model)) {
      if (seen.has(voice.id)) continue
      seen.add(voice.id)
      entries.push({ id: voice.id, name: voice.name, model })
    }
  }
  return entries
}
