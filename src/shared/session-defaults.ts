/**
 * 语音会话的默认阈值。
 *
 * 宿主配置与浏览器控制器共用这一份，避免两边默认值漂移；这里不依赖
 * Schemastery，浏览器构建可以直接 import。
 *
 * @module
 */

/** 会话计时器配置。 */
export interface SessionConfig {
  /** 用户说完后静音多久算端点。 */
  endpointSilenceMs: number
  /** 会话空闲多久结束。 */
  idleTimeoutMs: number
  /** 播放中连续有声多久才打断。 */
  bargeInSpeechMs: number
  /** 播放开始后多久才允许打断，躲开起播爆音。 */
  bargeInGuardMs: number
  /** 单句连续说话的硬上限。 */
  maxUtteranceMs: number
}

/** 默认值：3s 端点、15s 空闲、300ms 打断、250ms guard、3 分钟单句。 */
export const DEFAULT_SESSION_CONFIG: SessionConfig = {
  endpointSilenceMs: 3_000,
  idleTimeoutMs: 15_000,
  bargeInSpeechMs: 300,
  bargeInGuardMs: 250,
  maxUtteranceMs: 180_000,
}
