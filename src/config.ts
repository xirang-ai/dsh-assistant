/**
 * 插件配置（Schemastery）。
 *
 * 新增可调项时必须同时改三处：这里的默认值、`cordis.patch.yml` 的默认块、
 * README 的配置表（AGENTS.md R6）。版本号不在这里——它由发版指令单独决定。
 *
 * Cosy Voice 的字段只是「默认值」：面板里保存过的草稿写在插件自己的元数据库
 * 里，优先于这里的配置（见 `src/cosyvoice/status.ts`）。
 *
 * @module
 */
import Schema from '@deepseek-ai/schemastery'

import { DEFAULT_SESSION_CONFIG, type SessionConfig } from './shared/session-defaults.ts'

/** 阿里云百炼链路。 */
export interface AliyunConfig {
  /** 网关域名；空串表示北京默认网关。 */
  baseUrl: string
  /** 业务空间 ID；空串表示默认空间。 */
  workspaceId: string
  /** 存放 API Key 的环境变量名（不是 Key 本身）。 */
  apiKey: string
  /** 合成模型。 */
  ttsModel: string
  /** 识别模型。 */
  asrModel: string
  /** 音色 id。 */
  voice: string
  /** 解释器路径；空串表示自动查找。 */
  pythonPath: string
}

/** 私有部署里的一个 HTTP 目标。 */
export interface PrivateTargetConfig {
  /** 主机或 IP；空串表示没配置。 */
  address: string
  /** 端口。 */
  port: number
}

/** 私有部署链路。 */
export interface PrivateConfig {
  /** Cosy Voice 服务地址。 */
  cosyVoice: PrivateTargetConfig
  /** 识别服务地址与协议。 */
  asr: PrivateTargetConfig & { protocol: 'http' | 'ws' }
  /** 音色；留空交给 Agent 判断。 */
  voice: string
}

/** 本地音色库的容量与文本上限。 */
export interface VoiceStoreConfig {
  /** 单个参考音频的上限（字节）。 */
  maxAudioBytes: number
  /** 整个音色目录的上限（字节）。 */
  maxTotalAudioBytes: number
  /** 一次试听文本的上限（字符）。 */
  maxTextChars: number
}

/** 插件配置。 */
export interface Config {
  /** 插件数据目录；空串表示 `$DSH_HOME/xirang-ai/dsh-assistant`。 */
  dataDir: string
  /** 显式语言；空串表示跟随宿主。 */
  defaultLocale: string
  /** 一次工具调用的整体上限（毫秒）。 */
  toolTimeoutMs: number
  /** 当前接入方式；两条链路互斥。 */
  provider: 'aliyun' | 'private'
  /** 阿里云百炼链路。 */
  aliyun: AliyunConfig
  /** 私有部署链路。 */
  private: PrivateConfig
  /** 单个探测目标的超时（毫秒），包含解释器启动时间。 */
  probeTimeoutMs: number
  /** 本地音色库的容量与文本上限。 */
  voices: VoiceStoreConfig
  /** 语音会话的端点、空闲与插话阈值。 */
  session: SessionConfig
}

/** 配置 schema；宿主用它校验、补默认值并生成文档。 */
export const Config: Schema<Config> = Schema.object({
  dataDir: Schema.string()
    .default('')
    .description(
      'Directory for the assistant metadata database. Empty uses $DSH_HOME/xirang-ai/dsh-assistant.',
    ),
  defaultLocale: Schema.string()
    .default('')
    .description('Explicit UI locale for plugin-owned messages (zh or en); empty follows the Host.'),
  toolTimeoutMs: Schema.number()
    .min(1_000)
    .max(600_000)
    .default(120_000)
    .description('Upper bound for one whole assistant tool call, in milliseconds.'),
  provider: Schema.union([Schema.const('aliyun'), Schema.const('private')])
    .default('aliyun')
    .description(
      'Active Cosy Voice provider: "aliyun" bridges to Bailian through the Python SDK, "private" talks to a self-hosted service over fetch/WebSocket.',
    ),
  aliyun: Schema.object({
    baseUrl: Schema.string()
      .default('')
      .description('Bailian gateway host. Empty uses the Beijing default (dashscope.aliyuncs.com).'),
    workspaceId: Schema.string()
      .default('')
      .description('Bailian workspace id. Empty uses the default workspace.'),
    apiKey: Schema.string()
      .default('')
      .description(
        'Bailian API key in plain text. Stored in the plugin metadata database and masked in the UI; never written to logs.',
      ),
    ttsModel: Schema.string().default('').description('Text-to-speech model id used for synthesis.'),
    asrModel: Schema.string().default('').description('Speech recognition model id.'),
    voice: Schema.string().default('').description('Voice id passed to the synthesis call.'),
    pythonPath: Schema.string()
      .default('')
      .description('Interpreter used for the Python bridge. Empty probes python3, then python.'),
  })
    .description('Aliyun Bailian connection settings (only used when provider is "aliyun").'),
  private: Schema.object({
    cosyVoice: Schema.object({
      address: Schema.string().default('').description('Host or IP of the self-hosted Cosy Voice.'),
      port: Schema.number()
        .min(1)
        .max(65_535)
        .default(50_000)
        .description('Port of the self-hosted Cosy Voice service.'),
    }).description('Self-hosted Cosy Voice target.'),
    asr: Schema.object({
      protocol: Schema.union([Schema.const('http'), Schema.const('ws')])
        .default('http')
        .description('How the recognition service is reached: plain HTTP or WebSocket.'),
      address: Schema.string().default('').description('Host or IP of the recognition service.'),
      port: Schema.number()
        .min(1)
        .max(65_535)
        .default(50_000)
        .description('Port of the recognition service.'),
    }).description('Recognition service target (FunASR or compatible).'),
    voice: Schema.string()
      .default('')
      .description('Voice name for the self-hosted service. Empty lets the agent decide.'),
  }).description('Self-hosted connection settings (only used when provider is "private").'),
  probeTimeoutMs: Schema.number()
    .min(2_000)
    .max(30_000)
    .default(8_000)
    .description(
      'Timeout for one probe target in milliseconds, including interpreter startup for the aliyun bridge.',
    ),
  voices: Schema.object({
    maxAudioBytes: Schema.number()
      .min(64 * 1024)
      .max(100 * 1024 * 1024)
      .default(10 * 1024 * 1024)
      .description('Maximum size in bytes for one local reference audio file.'),
    maxTotalAudioBytes: Schema.number()
      .min(1024 * 1024)
      .max(2 * 1024 * 1024 * 1024)
      .default(200 * 1024 * 1024)
      .description('Maximum total size in bytes of the local voice audio directory.'),
    maxTextChars: Schema.number()
      .min(50)
      .max(5_000)
      .default(500)
      .description('Maximum number of characters for one audition text.'),
  }).description('Local voice library limits.'),
  session: Schema.object({
    endpointSilenceMs: Schema.number()
      .min(500)
      .max(10_000)
      .default(DEFAULT_SESSION_CONFIG.endpointSilenceMs)
      .description('Silence in milliseconds that ends one spoken utterance.'),
    idleTimeoutMs: Schema.number()
      .min(3_000)
      .max(120_000)
      .default(DEFAULT_SESSION_CONFIG.idleTimeoutMs)
      .description('Silence in milliseconds after which an idle voice session closes.'),
    bargeInSpeechMs: Schema.number()
      .min(100)
      .max(2_000)
      .default(DEFAULT_SESSION_CONFIG.bargeInSpeechMs)
      .description('Speech in milliseconds that interrupts the assistant while it is speaking.'),
    bargeInGuardMs: Schema.number()
      .min(0)
      .max(2_000)
      .default(DEFAULT_SESSION_CONFIG.bargeInGuardMs)
      .description('Echo guard in milliseconds right after playback starts, before barge-in is armed.'),
    maxUtteranceMs: Schema.number()
      .min(10_000)
      .max(DEFAULT_SESSION_CONFIG.maxUtteranceMs)
      .default(DEFAULT_SESSION_CONFIG.maxUtteranceMs)
      .description('Hard cap in milliseconds for one continuous utterance; the audio is cut and sent to recognition.'),
  }).description('Voice session timing: endpoint silence, idle close, barge-in and per-utterance cap.'),
})
