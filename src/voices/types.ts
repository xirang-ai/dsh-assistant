/**
 * 音色管理的数据形状。
 *
 * 这一层只描述面板与宿主之间的纯 JSON 契约（AGENTS.md R20），不碰网络、
 * 数据库与 Node 内置模块。阿里云与私有部署共用同一个目录条目，差异放在
 * `source`、`mode`、`binding` 与 `audio` 上。
 *
 * @module
 */
import type { CosyProvider } from '../cosyvoice/types.ts'
import type { VoiceLanguage } from './languages.ts'

/** 音色来源：云端复刻、本地私有库、服务端内置（当前部署没有内置列表）。 */
export type VoiceSource = 'cloud' | 'local' | 'builtin'

/** 私有部署的两种合成模式。 */
export type VoiceSynthesisMode = 'zero_shot' | 'cross_lingual'

/** 云端返回的部署状态；未知为 null。 */
export type VoiceDeploymentStatus = 'DEPLOYING' | 'OK' | 'UNDEPLOYED' | null

/** 音色不可用的原因；`null` 表示可用。 */
export type VoiceUnavailableReason =
  | 'deploying'
  | 'undeployed'
  | 'unknown-status'
  | 'missing-audio'
  | 'missing-prompt'
  | 'service-changed'
  | 'service-unreachable'

/** 参考音频的落盘信息。 */
export interface VoiceAudioInfo {
  /** 原文件名，仅用于展示。 */
  readonly fileName: string
  /** 目前只接受 wav。 */
  readonly format: 'wav'
  /** 字节数。 */
  readonly bytes: number
  /** 时长（毫秒）。 */
  readonly durationMs: number
  /** 采样率（Hz）。 */
  readonly sampleRate: number
  /** SHA-256 校验和。 */
  readonly sha256: string
}

/** 私有音色绑定的服务。 */
export interface VoiceBinding {
  readonly address: string
  readonly port: number
}

/** 目录里的一条音色。 */
export interface VoiceCatalogEntry {
  /** 云端 voice id 或本地记录 id。 */
  readonly id: string
  /** 展示名称。 */
  readonly name: string
  readonly provider: CosyProvider
  readonly source: VoiceSource
  /** 云端部署状态；本地音色为 null。 */
  readonly status: VoiceDeploymentStatus
  /** 是否可试听。 */
  readonly usable: boolean
  /** 不可用的原因；可用为 null。 */
  readonly reason: VoiceUnavailableReason | null
  /** 私有音色的合成模式；云端为 null。 */
  readonly mode: VoiceSynthesisMode | null
  /** 本地参考文本；云端为空串。 */
  readonly promptText: string
  /** 云端目标模型；本地音色为 null。 */
  readonly model: string | null
  /** 云端复刻前缀；本地音色为 null。 */
  readonly prefix: string | null
  readonly description: string
  readonly tags: readonly string[]
  /** 语言标签，例如 zh-CN；未填为空串。 */
  readonly language: string
  /** 归一化后的语言标签，用于列表打标与筛选；未知为空。 */
  readonly languages?: readonly VoiceLanguage[]
  readonly createdAt: string | null
  readonly updatedAt: string | null
  readonly lastUsedAt: string | null
  /** 本地参考音频；云端为 null。 */
  readonly audio: VoiceAudioInfo | null
  /** 本地绑定服务；云端为 null。 */
  readonly binding: VoiceBinding | null
}

/** 列表整体状态。 */
export type VoiceCatalogState = 'ready' | 'empty' | 'unavailable'

/** 面板需要展示的容量与文本上限。 */
export interface VoiceLimits {
  readonly maxAudioBytes: number
  readonly maxTotalAudioBytes: number
  readonly maxTextChars: number
}

/** 目录列表；服务不可达时仍带回本地条目，管理页可继续删除或修复。 */
export interface VoiceCatalog {
  readonly provider: CosyProvider
  readonly state: VoiceCatalogState
  /** 失败原因代码；可映射到 `assistant.cosyvoice.probe.*`，没有失败为 null。 */
  readonly issueCode: string | null
  /** 已脱敏的一句细节。 */
  readonly issueDetail: string
  /** 本次读取时间（ISO 8601，UTC）。 */
  readonly checkedAt: string
  /** 面板据此校验上传大小与试听文本。 */
  readonly limits: VoiceLimits
  readonly items: readonly VoiceCatalogEntry[]
}

/** 浏览器上传的音频：文件名 + 不带 data URL 前缀的 base64。 */
export interface VoiceAudioUpload {
  readonly fileName: string
  readonly base64: string
  /** 云端复刻需要如实声明格式（audio/wav、audio/mpeg、audio/mp4）。 */
  readonly mimeType?: string
}

/** 新增本地音色。 */
export interface LocalVoiceCreatePayload {
  readonly name: string
  readonly promptText: string
  readonly mode: VoiceSynthesisMode
  readonly description: string
  readonly tags: readonly string[]
  readonly language: string
  readonly audio: VoiceAudioUpload
  /** true 表示绑定当前私有服务；默认 true。 */
  readonly bindCurrent?: boolean
}

/** 修改本地音色；只改传进来的字段。 */
export interface LocalVoiceUpdatePayload {
  readonly id: string
  readonly name?: string
  readonly promptText?: string
  readonly mode?: VoiceSynthesisMode
  readonly description?: string
  readonly tags?: readonly string[]
  readonly language?: string
  /** 替换参考音频；缺省则保持原音频。 */
  readonly audio?: VoiceAudioUpload
  /** true 表示重新绑定当前私有服务。 */
  readonly bindCurrent?: boolean
}

/** 删除本地音色。 */
export interface LocalVoiceDeletePayload {
  readonly id: string
}

/** 阿里云复刻：展示名 + 目标模型 + 参考音频；前缀由宿主生成。 */
export interface CloudVoiceCreatePayload {
  /** 用户起的展示名；只在插件里使用，可随时再改。 */
  readonly name: string
  /** 兼容旧调用；缺省时宿主生成一个 1–10 位字母数字前缀。 */
  readonly prefix?: string
  readonly targetModel: string
  readonly audio: VoiceAudioUpload
  /** 可选公网 URL；填写时优先于上传文件。 */
  readonly url?: string
}

/** 阿里云音色改名：只改插件里的展示名，平台 ID 不变。 */
export interface CloudVoiceUpdatePayload {
  readonly voiceId: string
  readonly name: string
}

/** 阿里云重新部署。 */
export interface CloudVoiceRedeployPayload {
  readonly voiceId: string
  readonly targetModel: string
}

/** 删除云端音色。 */
export interface CloudVoiceDeletePayload {
  readonly voiceId: string
}

/** 读取目录。 */
export interface VoiceCatalogQuery {
  readonly provider: CosyProvider
  /** true 跳过缓存，云端强制重新拉取。 */
  readonly refresh?: boolean
}

/** 一次试听请求。 */
export interface AuditionPayload {
  readonly provider: CosyProvider
  readonly voiceId: string
  /** 目标模型；阿里云必填，本地音色忽略。 */
  readonly model?: string
  readonly text: string
}

/** 试听结果：短文本一次性生成，不返回流。 */
export interface AuditionResult {
  readonly audioBase64: string
  readonly mimeType: string
  readonly format: 'wav' | 'mp3' | 'pcm'
  /** 宿主侧合成耗时（毫秒）。 */
  readonly elapsedMs: number
}

/** 新增 / 修改后返回的标识。 */
export interface VoiceMutationResult {
  readonly id: string
}
