/**
 * Cosy Voice 接入链路的公共类型。
 *
 * 这一层只描述「形状」：不碰网络、不碰数据库、不碰 Node 内置模块，因此宿主
 * 与浏览器两侧都能 import（AGENTS.md R20：Remote 只传纯 JSON）。
 *
 * @module
 */

import type { SessionConfig } from '../shared/session-defaults.ts'

/** 两条互斥链路：阿里云百炼（Python SDK 桥接）与私有部署（Node fetch/WebSocket）。 */
export type CosyProvider = 'aliyun' | 'private'

/** 私有部署识别服务的协议；FunASR 常以 WebSocket 暴露。 */
export type AsrProtocol = 'http' | 'ws'

/** 三个状态灯，顺序即界面顺序（合成 / 音色 / 识别）。 */
export type ServiceId = 'synthesis' | 'timbre' | 'asr'

/** 三个状态灯的固定顺序。 */
export const SERVICE_IDS: readonly ServiceId[] = Object.freeze(['synthesis', 'timbre', 'asr'])

/** 一个红灯的具体原因；每条都有对应文案（`assistant.cosyvoice.probe.<code>`）。 */
export type ProbeCode =
  | 'not-configured'
  | 'not-checked'
  | 'missing-credential'
  | 'missing-runtime'
  | 'bridge-error'
  | 'unreachable'
  | 'dns'
  | 'timeout'
  | 'wrong-service'
  | 'unauthorized'
  | 'region-unsupported'
  | 'server-error'

/** 全部 {@link ProbeCode}；测试用它校验字典完整性。 */
export const PROBE_CODES: readonly ProbeCode[] = Object.freeze([
  'not-configured',
  'not-checked',
  'missing-credential',
  'missing-runtime',
  'bridge-error',
  'unreachable',
  'dns',
  'timeout',
  'wrong-service',
  'unauthorized',
  'region-unsupported',
  'server-error',
])

/** 解释器探测结论。 */
export type RuntimeCode =
  | 'ok'
  | 'missing-python'
  | 'python-too-old'
  | 'missing-dashscope'
  | 'probe-failed'

/** 全部 {@link RuntimeCode}；测试用它校验字典完整性。 */
export const RUNTIME_CODES: readonly RuntimeCode[] = Object.freeze([
  'ok',
  'missing-python',
  'python-too-old',
  'missing-dashscope',
  'probe-failed',
])

/** 解释器 + dashscope 的探测结果；`ok=false` 时三个灯全红。 */
export interface RuntimeInfo {
  /** 解释器与 dashscope 是否都就绪。 */
  readonly ok: boolean
  /** 宿主平台（`process.platform`）；面板据此选安装命令。 */
  readonly platform: string
  /** `3.12.1` 这类版本号；未探测到时为 null。 */
  readonly pythonVersion: string | null
  /** dashscope 版本；未安装时为 null。 */
  readonly dashscopeVersion: string | null
  /** 结论代码。 */
  readonly code: RuntimeCode
  /** 可直接展示的细节（命令路径 + 解释）。 */
  readonly detail: string
}

/** 候选音色；来自平台内置列表与 `voices.list`，失败时为空数组。 */
export interface VoiceOption {
  readonly id: string
  /** 可读名称（内置音色有）；复刻音色通常为 undefined。 */
  readonly name?: string
  /** 平台返回的部署状态；未知为 null。 */
  readonly status: 'DEPLOYING' | 'OK' | 'UNDEPLOYED' | null
  /** `builtin` = 平台预置，`cloned` = 复刻音色，`manual` = 用户此前手填过。 */
  readonly source: 'builtin' | 'cloned' | 'manual'
}

/** 候选模型；来自 `models.list`。 */
export interface ModelOption {
  readonly id: string
  readonly kind: 'tts' | 'asr'
}

/** 一个状态灯。 */
export interface ServiceProbe {
  readonly id: ServiceId
  readonly state: 'green' | 'red'
  /** 绿为 null；红必须带具体原因。 */
  readonly code: ProbeCode | null
  /** 一句人话；已脱敏。 */
  readonly detail: string
  /** 本轮耗时（毫秒）；未检查为 null。 */
  readonly latencyMs: number | null
  /** 本次探测的目标描述，用来判断「配置改了没重测」。 */
  readonly target: string
}

/** 面板渲染所需的一次完整结果；聚合结论只由宿主给出（AC7）。 */
export interface ServiceStatusSnapshot {
  /** 本次检查时间（ISO 8601）；从未检查为 null。 */
  readonly checkedAt: string | null
  /** 结果来源：启动读盘、保存后重测、单次测试。 */
  readonly source: 'load' | 'save' | 'test'
  /** 产生这份结果的接入方式。 */
  readonly provider: CosyProvider
  readonly services: Record<ServiceId, ServiceProbe>
  readonly voices: readonly VoiceOption[]
  readonly models: readonly ModelOption[]
  readonly runtime: RuntimeInfo | null
  /** 探测时从响应头读到的业务空间；读不到为 null（不落盘）。 */
  readonly workspace?: string | null
  /** 三个灯都绿才算绿。 */
  readonly aggregate: 'green' | 'red'
}

/** 阿里云链路的表单/配置字段。 */
export interface AliyunDraft {
  /** 网关域名；空串表示北京默认网关。 */
  readonly baseUrl: string
  /** 业务空间 ID；空串表示默认空间。 */
  readonly workspaceId: string
  /**
   * API Key 明文。只存在本机数据库（`assistant_meta.cosyvoice_config`）与宿主内存里，
   * 界面按掩码显示，日志与提示词里一律不出现完整值。
   */
  readonly apiKey: string
  /** 合成模型（cosyvoice-v2 一族）。 */
  readonly ttsModel: string
  /** 识别模型（paraformer 一族）。 */
  readonly asrModel: string
  /** 音色 id。 */
  readonly voice: string
  /** 解释器路径；空串表示自动查找。 */
  readonly pythonPath: string
}

/** 私有部署里的一个 HTTP 目标。 */
export interface PrivateTargetDraft {
  readonly address: string
  readonly port: number
}

/** 私有部署识别服务：多一个协议。 */
export interface PrivateAsrDraft extends PrivateTargetDraft {
  readonly protocol: AsrProtocol
}

/** 私有部署链路的表单/配置字段。 */
export interface PrivateDraft {
  readonly cosyVoice: PrivateTargetDraft
  readonly asr: PrivateAsrDraft
  /** 音色；私有部署留空表示交给 Agent 判断。 */
  readonly voice: string
}

/** 一份完整草稿：两条链路都带上，切换接入方式不丢输入。 */
export interface ServiceConfigDraft {
  readonly provider: CosyProvider
  readonly aliyun: AliyunDraft
  readonly private: PrivateDraft
}


/** `status.read` 的结果：上一次结果 + 当前生效的草稿。 */
export interface StatusReadResult {
  readonly snapshot: ServiceStatusSnapshot
  readonly draft: ServiceConfigDraft
  /** 语音会话阈值；面板用它驱动会话控制器。 */
  readonly session: SessionConfig
  /** 交接给 AI 助手的提示词；由宿主拼装，含真实平台信息（AC13）。 */
  readonly prompt: string
}

/** 测试 / 保存的返回值：新的快照与随之更新的提示词。 */
export interface ProbeResult {
  readonly snapshot: ServiceStatusSnapshot
  readonly prompt: string
}

/** 表单字段名；校验错误按字段返回文案键。 */
export type DraftField =
  | 'baseUrl'
  | 'workspaceId'
  | 'apiKey'
  | 'ttsModel'
  | 'asrModel'
  | 'voice'
  | 'pythonPath'
  | 'cosyAddress'
  | 'cosyPort'
  | 'asrAddress'
  | 'asrPort'
