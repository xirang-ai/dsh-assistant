/**
 * 麦克风流复用与空闲释放。
 *
 * 打开一次就尽量复用：权限只在第一次弹，之后连续对话不用反复等设备。
 * 采集停止后按 `MIC_IDLE_MS` 延迟释放；预热只在权限已经授予时进行，
 * 不替用户弹权限框。
 *
 * @module
 */

/** 空闲多久后释放麦克风。 */
const MIC_IDLE_MS = 120_000

let stream: MediaStream | null = null
let opening: Promise<MediaStream> | null = null
let closeTimer: number | null = null

function alive(candidate: MediaStream): boolean {
  return candidate.getAudioTracks().some((track) => track.readyState === 'live')
}

/** 打开或复用麦克风。 */
export async function getMicrophone(): Promise<MediaStream> {
  if (stream !== null && alive(stream)) return stream
  if (opening === null) {
    if (navigator.mediaDevices === undefined) {
      throw new Error('assistant: navigator.mediaDevices is unavailable')
    }
    opening = navigator.mediaDevices
      .getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      .then((next) => {
        stream = next
        return next
      })
      .finally(() => {
        opening = null
      })
  }
  return opening
}

/** 取消防空闲释放；采集期间调用。 */
export function holdMicrophone(): void {
  if (closeTimer === null) return
  window.clearTimeout(closeTimer)
  closeTimer = null
}

/** 停止采集后安排一次延迟释放。 */
export function scheduleMicrophoneRelease(): void {
  if (closeTimer !== null) window.clearTimeout(closeTimer)
  closeTimer = window.setTimeout(() => {
    closeTimer = null
    releaseMicrophone()
  }, MIC_IDLE_MS)
}

/** 立即停掉所有麦克风轨道。 */
export function releaseMicrophone(): void {
  if (closeTimer !== null) {
    window.clearTimeout(closeTimer)
    closeTimer = null
  }
  if (stream === null) return
  for (const track of stream.getTracks()) track.stop()
  stream = null
}

/**
 * 面板打开时预热：只在权限已经授予时悄悄打开，不弹框。
 */
export async function primeMicrophone(): Promise<void> {
  if (stream !== null) return
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName })
    if (status.state !== 'granted') return
    await getMicrophone()
    scheduleMicrophoneRelease()
  } catch {
    // 不支持 Permissions API 或用户拒绝：留给第一次开始会话。
  }
}
