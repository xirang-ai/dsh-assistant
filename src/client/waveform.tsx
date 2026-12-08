/**
 * 首页的全屏波形。
 *
 * 波形只由真实音频驱动：没有接入 `AnalyserNode`（或正在静音）时是一条静态中线，
 * 不会自己起伏。播放开始时由播放器调用 `attachWaveAnalyser(node)`，暂停或结束时
 * 传 `null`；组件监听这个变化来启停绘制。播放器不在同一个模块里时，也可以派发
 * `assistant:wave-analyser` 事件，detail 传节点或 `null`。
 *
 * 没有引入第三方可视化库：主流库（audioMotion-analyzer）是 AGPL，且这个界面
 * 要跟着宿主的两套主题走，颜色必须来自 `--dsw-alias-*`。这里用 Canvas 2D
 * 直接画时域采样：把采样压成一组峰值，乘一条中间高、两端收口的包络，
 * 再画成上下交替的折线——顶点保持锐角，接近大家熟悉的「说话波形」。
 *
 * 性能与偏好：DPR 上限 2、ResizeObserver 跟随面板尺寸、页面隐藏时停帧；
 * `prefers-reduced-motion` 下降低刷新频率，但仍然反馈音频，不假装静止。
 *
 * @module
 */
import { useEffect, useRef } from 'react'
import type { JSX } from 'react'

/** 跨 bundle 的播放器也可以派发这个事件接入音频；detail 是节点或 null。 */
const WAVE_ANALYSER_EVENT = 'assistant:wave-analyser'

/** 播放器接入的音频分析节点；没有播放时是 null。 */
let analyser: AnalyserNode | null = null
let samples: Uint8Array<ArrayBuffer> | null = null
const listeners = new Set<() => void>()

/**
 * 接入（或断开）正在播放的音频。
 *
 * 播放开始时调用，暂停、播放结束或切歌时传 `null`。波形只在有输入时绘制，
 * 不会在没有声音的时候自动起伏。
 *
 * @param next - 已接到播放图上的 `AnalyserNode`；`null` 表示断开。
 */
export function attachWaveAnalyser(next: AnalyserNode | null): void {
  analyser = next
  samples = next === null ? null : new Uint8Array(next.fftSize)
  for (const listener of listeners) listener()
}

/** 组件订阅分析节点变化；返回取消订阅。 */
function subscribeWave(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

interface Palette {
  readonly core: string
  readonly glow: string
  readonly faint: string
}

/** 夹到 0–1。 */
function clamp01(value: number): number {
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

/** 包络：两端为 0、中间为 1，波形因此从中间向两侧收口。 */
function envelopeAt(progress: number): number {
  return Math.pow(Math.sin(Math.PI * clamp01(progress)), 0.9)
}

/** 从 canvas 继承的 CSS 变量里取三种颜色，主题切换时重新读。 */
function readPalette(canvas: HTMLCanvasElement): Palette {
  const style = getComputedStyle(canvas)
  return {
    core: style.getPropertyValue('--assistant-wave-core').trim() || 'currentColor',
    glow: style.getPropertyValue('--assistant-wave-glow').trim() || 'currentColor',
    faint: style.getPropertyValue('--assistant-wave-faint').trim() || 'currentColor',
  }
}

/**
 * 把时域采样压成一组带符号的峰值。
 *
 * 每个点取窗口内绝对值最大的采样，保留原始正负号：峰值不被平均掉，
 * 相邻点之间才会形成锐角；平滑工作交给包络，而不是把峰磨圆。
 */
function buildCurve(signal: Float32Array | null, width: number): Float32Array {
  const points = Math.max(24, Math.min(160, Math.round(width / 12)))
  const curve = new Float32Array(points)
  if (signal === null || signal.length < 2) return curve

  const span = signal.length / points
  for (let index = 0; index < points; index += 1) {
    const from = Math.floor(index * span)
    const to = Math.min(signal.length, Math.max(from + 1, Math.floor((index + 1) * span)))
    let peak = 0
    for (let cursor = from; cursor < to; cursor += 1) {
      const value = signal[cursor] ?? 0
      if (Math.abs(value) > Math.abs(peak)) peak = value
    }
    curve[index] = peak
  }
  return curve
}

/**
 * 把曲线画成一条上下交替的折线。
 *
 * 每个点都跨到中线另一侧（奇偶交替），相邻线段因此在顶点处形成锐角；
 * 高度再由包络收口，整体就是「中间高、两端低」的说话波形。
 */
function appendZigzag(
  context: CanvasRenderingContext2D,
  curve: Float32Array,
  width: number,
  center: number,
  amplitude: number,
): void {
  const points = curve.length
  if (points < 2) return

  for (let index = 0; index < points; index += 1) {
    const progress = index / (points - 1)
    const peak = Math.abs(curve[index] ?? 0) * envelopeAt(progress) * amplitude
    const direction = index % 2 === 0 ? -1 : 1
    const x = progress * width
    const y = center + direction * Math.max(peak, 0.6)
    if (index === 0) context.moveTo(x, y)
    else context.lineTo(x, y)
  }
}

/** 画一帧；`curve` 为 null 或 `level` 为 0 时只画一条静态中线。 */
function drawFrame(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  palette: Palette,
  curve: Float32Array | null,
  level: number,
): void {
  context.clearRect(0, 0, width, height)
  if (width < 2 || height < 2) return

  const center = height * 0.5
  const axis = context.createLinearGradient(0, 0, width, 0)
  axis.addColorStop(0, 'transparent')
  axis.addColorStop(0.16, palette.faint)
  axis.addColorStop(0.84, palette.faint)
  axis.addColorStop(1, 'transparent')

  context.save()

  // 静音时只剩下这条极淡的中线：不播放就不动。
  context.globalAlpha = level > 0 ? 0.12 : 0.24
  context.strokeStyle = axis
  context.lineWidth = 1
  context.beginPath()
  context.moveTo(0, center)
  context.lineTo(width, center)
  context.stroke()

  if (curve === null || curve.length < 2 || level <= 0) {
    context.restore()
    return
  }

  // 中间高、两端低：高度上限跟着面板走，安静时整条线收回到中线。
  const amplitude = Math.min(height * 0.34, 250) * (0.4 + level * 0.6)

  // 锐角来自 miter 连接：相邻点直接连直线，不做圆角、不做平滑。
  context.lineJoin = 'miter'
  context.miterLimit = 4
  context.lineCap = 'butt'

  // 一层很淡的宽描边，让细线在浅色背景上也有存在感。
  context.globalAlpha = 0.08
  context.strokeStyle = palette.glow
  context.lineWidth = 8
  context.beginPath()
  appendZigzag(context, curve, width, center, amplitude)
  context.stroke()

  context.globalAlpha = 0.9
  context.strokeStyle = palette.core
  context.lineWidth = 1.8
  context.beginPath()
  appendZigzag(context, curve, width, center, amplitude)
  context.stroke()

  context.restore()
}

/**
 * 全屏波形。尺寸由父容器决定，组件只负责画。
 * @param props.label - 给读屏器的一句描述。
 */
export function Waveform(props: { readonly label: string }): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return undefined
    const context = canvas.getContext('2d')
    if (context === null) return undefined

    let width = 0
    let height = 0
    let palette = readPalette(canvas)
    let raf = 0
    let lastAt = 0
    let lastPaint = 0
    let level = 0
    let smoothed: Float32Array | null = null
    let display: Float32Array | null = null
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

    const resize = (): void => {
      const rect = canvas.getBoundingClientRect()
      width = Math.max(1, rect.width)
      height = Math.max(1, rect.height)
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      palette = readPalette(canvas)
    }

    const drawIdle = (): void => {
      drawFrame(context, width, height, palette, null, 0)
    }

    const readSignal = (): number => {
      if (analyser === null) return 0
      if (samples === null || samples.length !== analyser.fftSize) {
        samples = new Uint8Array(analyser.fftSize)
      }
      analyser.getByteTimeDomainData(samples)
      if (smoothed === null || smoothed.length !== samples.length) {
        smoothed = new Float32Array(samples.length)
      }

      let sum = 0
      for (let index = 0; index < samples.length; index += 1) {
        const value = ((samples[index] ?? 128) - 128) / 128
        sum += value * value
        smoothed[index] = value
      }
      return Math.sqrt(sum / samples.length)
    }

    const frame = (now: number): void => {
      if (document.hidden) {
        stop()
        return
      }
      const dt = lastAt === 0 ? 1 / 60 : Math.min(0.05, (now - lastAt) / 1000)
      lastAt = now

      const rms = readSignal()
      const target = rms > 0.002 ? clamp01(rms * 7) : 0
      const rate = target > level ? 16 : 3.2
      level += (target - level) * Math.min(1, dt * rate)
      if (level < 0.003) level = 0

      const next = buildCurve(smoothed, width)
      if (display === null || display.length !== next.length) {
        display = next
      } else {
        for (let index = 0; index < display.length; index += 1) {
          display[index] = (display[index] ?? 0) * 0.45 + (next[index] ?? 0) * 0.55
        }
      }

      // 减少动态效果时降低刷新频率，而不是停掉反馈：波形仍然来自音频。
      if (!reduced.matches || now - lastPaint >= 100) {
        lastPaint = now
        drawFrame(context, width, height, palette, display, level)
      }
      raf = requestAnimationFrame(frame)
    }

    const stop = (): void => {
      if (raf !== 0) cancelAnimationFrame(raf)
      raf = 0
      lastAt = 0
      lastPaint = 0
    }

    const start = (): void => {
      if (document.hidden) return
      if (analyser === null) {
        stop()
        drawIdle()
        return
      }
      if (raf !== 0) return
      lastAt = 0
      lastPaint = 0
      raf = requestAnimationFrame(frame)
    }

    const onAnalyserChange = (): void => {
      stop()
      if (analyser === null) {
        level = 0
        display = null
        drawIdle()
        return
      }
      start()
    }

    const onResize = (): void => {
      resize()
      if (raf === 0) drawIdle()
    }

    const onVisibility = (): void => {
      if (document.hidden) stop()
      else start()
    }

    const onReducedChange = (): void => {
      lastPaint = 0
      if (raf === 0) start()
    }

    const onThemeChange = (): void => {
      palette = readPalette(canvas)
      if (raf === 0) drawIdle()
    }

    const onWaveEvent = (event: Event): void => {
      const next = (event as CustomEvent<AnalyserNode | null>).detail
      attachWaveAnalyser(next ?? null)
    }

    resize()
    const unsubscribe = subscribeWave(onAnalyserChange)
    const resizeObserver = new ResizeObserver(onResize)
    resizeObserver.observe(canvas)
    // 只把主题切换当作「重新读颜色」的信号，颜色本身仍由 token 决定。
    const themeObserver = new MutationObserver(onThemeChange)
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'class'] })
    reduced.addEventListener('change', onReducedChange)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener(WAVE_ANALYSER_EVENT, onWaveEvent)
    start()

    return () => {
      stop()
      unsubscribe()
      resizeObserver.disconnect()
      themeObserver.disconnect()
      reduced.removeEventListener('change', onReducedChange)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener(WAVE_ANALYSER_EVENT, onWaveEvent)
    }
  }, [])

  return <canvas ref={canvasRef} className="assistant-wave" role="img" aria-label={props.label} />
}
