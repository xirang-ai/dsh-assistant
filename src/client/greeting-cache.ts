/**
 * 欢迎词的内存缓存。
 *
 * 合成走宿主 Remote（阿里云链路还会 spawn Python），按空格才开始合成会有
 * 明显的空窗；角色选中或音色变更时预热，`start()` 命中就直接播。
 *
 * @module
 */
import type { Persona } from '../personas/types.ts'
import type { RecordedAudio } from './audio/types.ts'

/** 缓存接口；控制器只依赖这个形状，测试可以传假实现。 */
export interface GreetingCache {
  get(persona: Persona): RecordedAudio | null
  put(persona: Persona, audio: RecordedAudio): void
  prewarm(persona: Persona, synth: () => Promise<RecordedAudio>): void
}

const MAX_ENTRIES = 8

function keyOf(persona: Persona): string {
  return [
    persona.id,
    persona.voiceProvider,
    persona.voiceId,
    persona.voiceModel,
    persona.greeting,
  ].join('|')
}

/** 8 条 LRU；只在内存，不落盘。 */
export class LruGreetingCache implements GreetingCache {
  private readonly entries = new Map<string, RecordedAudio>()
  private readonly pending = new Map<string, Promise<void>>()

  get(persona: Persona): RecordedAudio | null {
    if (persona.greeting.trim() === '') return null
    const key = keyOf(persona)
    const hit = this.entries.get(key)
    if (hit === undefined) return null
    // 重新插入，Map 的插入顺序就是 LRU 顺序。
    this.entries.delete(key)
    this.entries.set(key, hit)
    return hit
  }

  put(persona: Persona, audio: RecordedAudio): void {
    if (persona.greeting.trim() === '') return
    const key = keyOf(persona)
    this.entries.delete(key)
    this.entries.set(key, audio)
    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  prewarm(persona: Persona, synth: () => Promise<RecordedAudio>): void {
    if (persona.greeting.trim() === '' || persona.voiceId === '') return
    const key = keyOf(persona)
    if (this.entries.has(key) || this.pending.has(key)) return
    const task = synth()
      .then((audio) => {
        this.put(persona, audio)
      })
      .catch(() => {
        // 预热失败静默；start() 时会再试一次。
      })
      .finally(() => {
        this.pending.delete(key)
      })
    this.pending.set(key, task)
  }
}
