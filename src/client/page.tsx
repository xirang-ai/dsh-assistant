/**
 * 主面板：首页（波形 + 角色 + 按住说话）与设置页之间的切换。
 *
 * 组件是纯 props（AGENTS.md R22）：只拿文案函数与「等待就绪」的 Remote 通道，
 * 不 import 宿主实现，也不自己判定安装是否健康——结论来自宿主。
 * 控件一律来自官方 `dsh-client-ui-primitives`（R24.1）；外观只用宿主 token。
 *
 * 首页的对话链路：按住空格录音 → 宿主识别 → 角色人设 + 指定 LLM 生成回复 →
 * 用角色绑定音色合成 → 播放，并把 AnalyserNode 接到首页波纹。
 *
 * @module
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'

import type { CosyProvider, ServiceConfigDraft, ServiceStatusSnapshot } from '../cosyvoice/types.ts'
import type { LlmCatalog, Persona, PersonaInput } from '../remote/contract.ts'
import type { ChatTurn } from '../personas/types.ts'
import { DEFAULT_SESSION_CONFIG, type SessionConfig } from '../shared/session-defaults.ts'
import type {
  AuditionPayload,
  AuditionResult,
  CloudVoiceCreatePayload,
  CloudVoiceRedeployPayload,
  CloudVoiceUpdatePayload,
  LocalVoiceCreatePayload,
  LocalVoiceUpdatePayload,
  VoiceCatalog,
} from '../voices/types.ts'
import { LruGreetingCache } from './greeting-cache.ts'
import type { TranslateFn, UseRemoteAccess } from './context.ts'
import { actionErrorText, errorText } from './error-text.ts'
import { Home } from './home.tsx'
import { PcmCaptureImpl } from './audio/pcm-capture.ts'
import type { RecordedAudio } from './audio/types.ts'
import { BrowserPlayback } from './audio/playback.ts'
import { primeMicrophone, releaseMicrophone } from './audio/mic.ts'
import type { PersonasState } from './personas.tsx'
import type { AssistantRemote, RemoteEnvelope } from './remote.ts'
import { unwrapRemote } from './remote.ts'
import type { PermissionGroupId, PermissionPatch, PermissionTier, PermissionSandbox, PermissionView } from '../permissions/types.ts'
import type { PermissionsState } from './permissions.tsx'
import { Settings } from './settings.tsx'
import type { VoicesState } from './voices-panel.tsx'
import type {
  SessionPhase,
  SessionSnapshot,
  TranscriptTurn,
  VoiceSession,
} from './voice-session.ts'
import { createVoiceSession } from './voice-session.ts'
import { STYLES } from './styles.ts'

/** 面板拿到的业务 props。 */
export interface AssistantPageProps {
  readonly t: TranslateFn
  /** 惰性挂载 Remote 命名空间；失败会保留 rejection，由面板展示原因。 */
  readonly data: () => Promise<AssistantRemote>
  /** 新建标准模式会话并填入提示词；宿主没有这个能力时为 undefined（AC18）。 */
  readonly startSession?: ((prompt: string) => void) | undefined
  /** 宿主注入的标准 prop：问当前用户能不能新建会话。 */
  readonly useRemoteAccess?: UseRemoteAccess | undefined
}

/** 首页 / 设置。 */
type View = 'home' | 'settings'

/** 设置页要停在哪一个分区。 */
type SectionId = 'cosyvoice' | 'voices' | 'persona' | 'permissions'

/** 一轮对话最长等多久；超过就中断，避免语音会话永远卡在「思考中」。 */
const TURN_TIMEOUT_MS = 120_000
/** 轮询间隔：足够跟上工具调用，又不会把通道打满。 */
const TURN_POLL_MS = 350

/** 默认拒绝：宿主没注入 `useRemoteAccess` 时按「没有权限」处理，宁可降级。 */
const denyAccess: UseRemoteAccess = () => false

/**
 * 主面板。
 * @param props - 文案函数、Remote 通道与会话交接入口。
 */
export function AssistantPage(props: AssistantPageProps): JSX.Element {
  const { t, data, startSession } = props
  const access = props.useRemoteAccess ?? denyAccess
  const canHandoff = startSession !== undefined && access('session/create')

  const [view, setView] = useState<View>('home')
  const [section, setSection] = useState<SectionId>('cosyvoice')
  const [catalog, setCatalog] = useState<VoiceCatalog | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [showBuiltin, setShowBuiltin] = useState(true)

  const [draft, setDraft] = useState<ServiceConfigDraft | null>(null)
  const [savedDraft, setSavedDraft] = useState<ServiceConfigDraft | null>(null)
  const [snapshot, setSnapshot] = useState<ServiceStatusSnapshot | null>(null)
  const [prompt, setPrompt] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [probeError, setProbeError] = useState<string | null>(null)

  const [personas, setPersonas] = useState<readonly Persona[]>([])
  const [personaId, setPersonaId] = useState<string | null>(null)
  const [personasLoading, setPersonasLoading] = useState(true)
  const [personasError, setPersonasError] = useState<string | null>(null)
  const [models, setModels] = useState<LlmCatalog | null>(null)
  const [permissionView, setPermissionView] = useState<PermissionView | null>(null)
  const [permissionsSaving, setPermissionsSaving] = useState(false)
  const [permissionsError, setPermissionsError] = useState<string | null>(null)

  const [turns, setTurns] = useState<readonly TranscriptTurn[]>([])
  const [phase, setPhase] = useState<SessionPhase>('closed')
  /** 这一轮正在调用的工具名；没有时为空。 */
  const [activity, setActivity] = useState<string | null>(null)
  const [idleRemainingMs, setIdleRemainingMs] = useState<number | null>(null)
  const [micLevel, setMicLevel] = useState(0)
  const [sessionError, setSessionError] = useState<string | null>(null)
  // 权限已授予时提前开好流和预录，第一次开始也不用等设备。
  useEffect(() => {
    void primeMicrophone()
  }, [])

  // 面板卸载时释放麦克风与播放器，不留后台采集。
  useEffect(() => {
    return () => {
      releaseMicrophone()
    }
  }, [])


  const sequence = useRef(0)
  const catalogSequence = useRef(0)
  const personaSequence = useRef(0)
  /** 最新草稿的同步副本：业务空间改完立刻探测时，state 还没刷新。 */
  const draftRef = useRef<ServiceConfigDraft | null>(null)
  /** 最新角色列表与选中项：识别/生成的异步回调用它们，不吃旧闭包。 */
  const personasRef = useRef<readonly Persona[]>([])
  const personaIdRef = useRef<string | null>(null)
  const sessionRef = useRef<VoiceSession | null>(null)
  const tRef = useRef(t)
  tRef.current = t
  const sessionConfigRef = useRef<SessionConfig>(DEFAULT_SESSION_CONFIG)
  const captureRef = useRef<PcmCaptureImpl | null>(null)
  const provider: CosyProvider | null = draft?.provider ?? null

  const persona = personas.find((entry) => entry.id === personaId) ?? null

  // 打开面板就读一次：上一次结果 + 当前草稿 + 现成提示词，都不触发探测。
  useEffect(() => {
    let live = true
    void data()
      .then((channel) => channel['status.read']())
      .then((envelope) => {
        if (!live) return
        const value = unwrapRemote(envelope)
        setSnapshot(value.snapshot)
        sessionConfigRef.current = value.session
        draftRef.current = value.draft
        setDraft(value.draft)
        setSavedDraft(value.draft)
        setPrompt(value.prompt)
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (!live) return
        setLoadError(errorText(error, t))
      })
    return () => {
      live = false
    }
  }, [data, t])

  // 偏好 + 角色 + LLM 目录：一次并行拉完，谁失败谁自己降级。
  useEffect(() => {
    let live = true
    void data()
      .then(async (channel) => {
        const [preference, list, catalog] = await Promise.all([
          channel['preferences.read']().catch(() => null),
          channel['personas.list']().then(
            (envelope) => ({ ok: true as const, envelope }),
            (error: unknown) => ({ ok: false as const, error }),
          ),
          channel['models.list']().catch(() => null),
        ])
        if (!live) return
        let savedPersonaId: string | null = null
        if (preference !== null) {
          const prefs = unwrapRemote(preference)
          setShowBuiltin(prefs.showBuiltin)
          savedPersonaId = prefs.personaId
        }
        if (!list.ok) {
          setPersonasError(actionErrorText(list.error, t))
        } else {
          const entries = unwrapRemote(list.envelope)
          setPersonas(entries)
          personasRef.current = entries
          const next = entries.find((entry) => entry.id === savedPersonaId) ?? entries[0]
          if (next !== undefined) {
            setPersonaId(next.id)
            personaIdRef.current = next.id
          }
          setPersonasError(null)
        }
        if (catalog !== null) setModels(unwrapRemote(catalog))
        setPersonasLoading(false)
      })
      .catch((error: unknown) => {
        if (!live) return
        setPersonasError(actionErrorText(error, t))
        setPersonasLoading(false)
      })
    return () => {
      live = false
    }
  }, [data, t])

  // 权限档案：读一次即可，改完由保存结果直接顶替，不再回读。
  useEffect(() => {
    let live = true
    void data()
      .then((channel) => channel['permissions.read']())
      .then((envelope) => {
        if (!live) return
        setPermissionView(unwrapRemote(envelope))
        setPermissionsError(null)
      })
      .catch((error: unknown) => {
        if (!live) return
        setPermissionsError(actionErrorText(error, t))
      })
    return () => {
      live = false
    }
  }, [data, t])

  /**
   * 重新读一次 LLM 目录。宿主可能在页面打开后才登录或补齐密钥，
   * 所以进入角色分区、打开编辑器时都要再取一次，而不是只信启动时那份。
   */
  const refreshModels = useCallback(async (): Promise<void> => {
    try {
      const channel = await data()
      setModels(unwrapRemote(await channel['models.list']()))
    } catch {
      // 读不到就保持现状：面板会按 `null` 显示「宿主还没有接入 LLM」。
    }
  }, [data])

  /** 记住首页选中的角色；失败不影响当前对话。 */
  const rememberPersona = useCallback((id: string | null): void => {
    void data()
      .then((channel) => channel['preferences.save']({ personaId: id }))
      .catch(() => {})
  }, [data])

  /** 重新拉角色列表；用于列表增删改之后。 */
  const refreshPersonas = (): Promise<void> => {
    const seq = personaSequence.current + 1
    personaSequence.current = seq
    setPersonasLoading(true)
    return data()
      .then((channel) => channel['personas.list']())
      .then((envelope) => {
        if (seq !== personaSequence.current) return
        const list = unwrapRemote(envelope)
        setPersonas(list)
        personasRef.current = list
        setPersonasError(null)
        const current = personaIdRef.current
        const next = list.find((entry) => entry.id === current) ?? list[0]
        setPersonaId(next?.id ?? null)
        personaIdRef.current = next?.id ?? null
        if (next?.id !== current) rememberPersona(next?.id ?? null)
      })
      .catch((error: unknown) => {
        if (seq !== personaSequence.current) return
        setPersonasError(actionErrorText(error, t))
      })
      .finally(() => {
        if (seq === personaSequence.current) setPersonasLoading(false)
      })
  }

  /**
   * 拉取当前 provider 的真实音色目录；序号保证迟到的响应不覆盖新结果。
   * `quiet` 用于部署状态的自动轮询：不显示加载态，失败也保留旧列表。
   */
  function fetchCatalog(target: CosyProvider, refresh: boolean, quiet = false): Promise<void> {
    const seq = catalogSequence.current + 1
    catalogSequence.current = seq
    if (!quiet) {
      setCatalogLoading(true)
      setCatalogError(null)
    }
    return data()
      .then((channel) => channel['voices.catalog']({ provider: target, refresh }))
      .then((envelope) => {
        if (seq !== catalogSequence.current) return
        setCatalog(unwrapRemote(envelope))
      })
      .catch((error: unknown) => {
        if (seq !== catalogSequence.current || quiet) return
        setCatalog(null)
        setCatalogError(actionErrorText(error, t))
      })
      .finally(() => {
        if (seq === catalogSequence.current && !quiet) setCatalogLoading(false)
      })
  }

  // provider 变了就换数据源：旧列表立刻作废，切回来重新拉取。
  useEffect(() => {
    if (provider === null) return undefined
    setCatalog(null)
    void fetchCatalog(provider, false)
    return undefined
    // fetchCatalog 只依赖 data/t，二者在会话内稳定；provider 是唯一的数据源开关。
  }, [provider, data, t])

  // 云端复刻是异步部署：只要还有「部署中」的音色，就每 8 秒静默刷新一次。
  useEffect(() => {
    if (provider !== 'aliyun' || catalog === null) return undefined
    const deploying = catalog.items.some(
      (item) => item.source === 'cloud' && item.reason === 'deploying',
    )
    if (!deploying) return undefined
    const timer = window.setInterval(() => {
      void fetchCatalog(provider, true, true)
    }, 8_000)
    return () => {
      window.clearInterval(timer)
    }
  }, [provider, catalog, data, t])

  /**
   * 重新读一次宿主存下的结果：只刷新快照与提示词，不覆盖正在编辑的草稿。
   */
  const refreshStatus = (): void => {
    const seq = sequence.current + 1
    sequence.current = seq
    void data()
      .then((channel) => channel['status.read']())
      .then((envelope) => {
        if (seq !== sequence.current) return
        const value = unwrapRemote(envelope)
        setSnapshot(value.snapshot)
        sessionConfigRef.current = value.session
        setPrompt(value.prompt)
        setSavedDraft(value.draft)
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (seq !== sequence.current) return
        setLoadError(errorText(error, t))
      })
  }

  /** 同时更新 sync 副本与 state；业务空间联动探测依赖前者。 */
  function applyDraft(next: ServiceConfigDraft): void {
    draftRef.current = next
    setDraft(next)
  }

  const runProbe = (kind: 'test' | 'save'): void => {
    const current = draftRef.current
    if (current === null) return
    const seq = sequence.current + 1
    sequence.current = seq
    setChecking(true)
    setProbeError(null)
    void (async () => {
      try {
        const channel = await data()
        const envelope =
          kind === 'save'
            ? await channel['config.save'](current)
            : await channel['config.test'](current)
        const value = unwrapRemote(envelope)
        if (seq !== sequence.current) return
        setSnapshot(value.snapshot)
        setPrompt(value.prompt)
        if (kind === 'save') setSavedDraft(current)
      } catch (error: unknown) {
        if (seq !== sequence.current) return
        setProbeError(errorText(error, t))
      } finally {
        if (seq === sequence.current) setChecking(false)
      }
    })()
  }

  /** 执行一次音色写操作；成功后重新拉目录，失败把原因抛给管理面板。 */
  async function mutate<T>(
    action: (channel: AssistantRemote) => Promise<RemoteEnvelope<T>>,
  ): Promise<T> {
    const channel = await data()
    const value = unwrapRemote(await action(channel))
    if (provider !== null) await fetchCatalog(provider, true)
    return value
  }

  /** 重新拉一次目录；失败只落到目录错误态，不阻塞页面。 */
  const refreshCatalog = (refresh: boolean): void => {
    if (provider !== null) void fetchCatalog(provider, refresh)
  }

  /** 识别一段 WAV；控制器只关心文本。 */
  const recognizeAudio = useCallback(
    async (audio: RecordedAudio): Promise<string> => {
      const channel = await data()
      return unwrapRemote(
        await channel['speech.recognize']({
          audioBase64: audio.base64,
          mimeType: audio.mimeType,
          sampleRate: 16_000,
        }),
      ).text
    },
    [data],
  )

  /** 当前这段对话的 agent 会话；换角色就丢弃，让宿主新开一段。 */
  const conversationRef = useRef<{ readonly personaId: string; readonly id: string } | null>(null)

  /**
   * 生成一轮回复：把最后一句交给宿主 agent loop，再轮询到这一轮结束。
   *
   * 历史由宿主会话维护，这里只传新的一句话；语音控制器仍然只看见一个
   * `Promise<string>`，所以识别 → 思考 → 合成 → 播放的顺序不变。
   */
  const replyFor = useCallback(
    async (personaIdToReply: string, history: readonly ChatTurn[]): Promise<string> => {
      const text = history.at(-1)?.text.trim() ?? ''
      if (text === '') return ''
      const channel = await data()
      const existing = conversationRef.current
      const reuse = existing !== null && existing.personaId === personaIdToReply
      const started = unwrapRemote(
        await channel['turn.start']({
          personaId: personaIdToReply,
          text,
          ...(reuse ? { conversationId: existing.id } : {}),
        }),
      )
      conversationRef.current = { personaId: personaIdToReply, id: started.conversationId }
      setActivity(null)
      const deadline = Date.now() + TURN_TIMEOUT_MS
      for (;;) {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, TURN_POLL_MS)
        })
        const snapshot = unwrapRemote(await channel['turn.poll']({ turnId: started.turnId }))
        setActivity(snapshot.activity?.name ?? null)
        if (snapshot.status === 'done') {
          setActivity(null)
          return snapshot.text
        }
        if (snapshot.status === 'cancelled') {
          setActivity(null)
          throw new Error(tRef.current('assistant.turn.cancelled'))
        }
        if (snapshot.status === 'failed') {
          setActivity(null)
          throw new Error(snapshot.error ?? tRef.current('assistant.turn.failed'))
        }
        if (Date.now() > deadline) {
          setActivity(null)
          void channel['turn.cancel']({ turnId: started.turnId })
          throw new Error(tRef.current('assistant.turn.timeout'))
        }
      }
    },
    [data],
  )

  /** 用角色绑定音色合成一段话。 */
  const synthesizeFor = useCallback(
    async (target: Persona, text: string): Promise<RecordedAudio> => {
      const channel = await data()
      const result = unwrapRemote(
        await channel['voice.audition']({
          provider: target.voiceProvider,
          voiceId: target.voiceId,
          ...(target.voiceModel === '' ? {} : { model: target.voiceModel }),
          text,
        }),
      )
      return { base64: result.audioBase64, mimeType: result.mimeType }
    },
    [data],
  )

  // 会话控制器只在面板生命周期内建一次；配置与角色用 ref 读，避免异步加载后重建。
  const greetingRef = useRef<LruGreetingCache | null>(null)
  useEffect(() => {
    const capture = new PcmCaptureImpl()
    const playback = new BrowserPlayback()
    const greeting = new LruGreetingCache()
    captureRef.current = capture
    greetingRef.current = greeting
    const session = createVoiceSession({
      getConfig: () => sessionConfigRef.current,
      getPersona: () => {
        const wanted = personaIdRef.current
        return personasRef.current.find((entry) => entry.id === wanted) ?? null
      },
      capture,
      recognize: recognizeAudio,
      reply: replyFor,
      synthesize: synthesizeFor,
      playback,
      greeting,
      now: () => performance.now(),
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (id) => {
        window.clearTimeout(id)
      },
      messages: {
        needPersona: tRef.current('assistant.home.needPersona'),
        needVoice: tRef.current('assistant.home.needVoice'),
        micDenied: tRef.current('assistant.session.micDenied'),
        greetingFailed: tRef.current('assistant.session.greetingFailed'),
        playbackBlocked: tRef.current('assistant.session.playbackBlocked'),
        noVoiceNote: tRef.current('assistant.home.noVoiceNote'),
        ttsFailedNote: tRef.current('assistant.session.ttsFailedNote'),
        nothingHeard: tRef.current('assistant.home.nothingHeard'),
      },
      describeError: (error) => actionErrorText(error, tRef.current),
      onSnapshot: (next: SessionSnapshot) => {
        setPhase(next.phase)
        setIdleRemainingMs(next.idleRemainingMs)
        setSessionError(next.error)
      },
      onTurn: (turn) => {
        setTurns((current) =>
          current.some((entry) => entry.id === turn.id) ? current : [...current, turn],
        )
      },
      onEnd: () => {
        setTurns([])
      },
      onAssistantInterrupted: () => {
        setTurns((current) => {
          let index = -1
          for (let i = current.length - 1; i >= 0; i -= 1) {
            if (current[i]?.role === 'assistant') {
              index = i
              break
            }
          }
          if (index < 0) return current
          const next = [...current]
          const target = next[index]
          if (target === undefined) return current
          next[index] = { ...target, interrupted: true }
          return next
        })
      },
    })
    sessionRef.current = session
    return () => {
      session.dispose()
      sessionRef.current = null
      captureRef.current = null
      greetingRef.current = null
    }
  }, [recognizeAudio, replyFor, synthesizeFor])

  // 选中角色或语音变化时预热欢迎词；失败不影响开始。
  useEffect(() => {
    if (persona === null || persona.voiceId === '') return
    const cache = greetingRef.current
    if (cache === null) return
    cache.prewarm(persona, () => synthesizeFor(persona, persona.greeting))
  }, [persona, synthesizeFor])

  // 电平环每 100ms 取一次，不走会话快照。
  useEffect(() => {
    if (phase === 'closed' || phase === 'paused') {
      setMicLevel(0)
      return undefined
    }
    const timer = window.setInterval(() => {
      setMicLevel(captureRef.current?.level() ?? 0)
    }, 100)
    return () => {
      window.clearInterval(timer)
    }
  }, [phase])

  // 页面隐藏只暂停；回到前台恢复采集。真正结束仍走按钮/结束意图/切页。
  useEffect(() => {
    const onChange = (): void => {
      const session = sessionRef.current
      if (session === null) return
      if (document.visibilityState === 'hidden') {
        session.pause('hidden')
      } else {
        session.resume('hidden')
      }
    }
    document.addEventListener('visibilitychange', onChange)
    return () => {
      document.removeEventListener('visibilitychange', onChange)
    }
  }, [])

  const startVoiceSession = (): void => {
    sessionRef.current?.start()
  }

  const endVoiceSession = (): void => {
    sessionRef.current?.end('button')
  }

  const pauseForHistory = (): void => {
    sessionRef.current?.pause('history')
  }

  const resumeFromHistory = (): void => {
    sessionRef.current?.resume('history')
  }

  const openSettings = (next: SectionId): void => {
    sessionRef.current?.end('navigate')
    setSection(next)
    setView('settings')
  }

  const selectPersona = (id: string): void => {
    if (personaIdRef.current !== id) {
      // 换角色等于换一段对话：结束旧会话，旧上下文不再带进新角色。
      sessionRef.current?.end('persona')
    }
    personaIdRef.current = id
    setPersonaId(id)
    setSessionError(null)
    rememberPersona(id)
  }

  const canPauseSession =
    phase === 'greeting' || phase === 'listening' || phase === 'speaking' || phase === 'paused'

  const voicesState: VoicesState = {
    catalog,
    loading: catalogLoading,
    error: catalogError,
    provider: draft?.provider ?? 'aliyun',
    defaultModel: draft?.aliyun.ttsModel ?? '',
    showBuiltin,
    onRefresh: () => {
      refreshCatalog(true)
    },
    onToggleBuiltin: (next) => {
      setShowBuiltin(next)
      void data()
        .then((channel) => channel['preferences.save']({ showBuiltin: next }))
        .then((envelope) => {
          setShowBuiltin(unwrapRemote(envelope).showBuiltin)
        })
        .catch((error: unknown) => {
          setCatalogError(actionErrorText(error, t))
        })
    },
    onCreateLocal: async (payload: LocalVoiceCreatePayload) => {
      await mutate((channel) => channel['voices.local.create'](payload))
    },
    onUpdateLocal: async (payload: LocalVoiceUpdatePayload) => {
      await mutate((channel) => channel['voices.local.update'](payload))
    },
    onDeleteLocal: async (id: string) => {
      await mutate((channel) => channel['voices.local.delete']({ id }))
    },
    onCreateCloud: async (payload: CloudVoiceCreatePayload) => {
      await mutate((channel) => channel['voices.cloud.create'](payload))
    },
    onDeleteCloud: async (voiceIdToDelete: string) => {
      await mutate((channel) => channel['voices.cloud.delete']({ voiceId: voiceIdToDelete }))
    },
    onRenameCloud: async (voiceIdToRename: string, name: string) => {
      const payload: CloudVoiceUpdatePayload = { voiceId: voiceIdToRename, name }
      await mutate((channel) => channel['voices.cloud.update'](payload))
    },
    onRedeployCloud: async (voiceIdToDeploy: string, targetModel: string) => {
      const payload: CloudVoiceRedeployPayload = { voiceId: voiceIdToDeploy, targetModel }
      await mutate((channel) => channel['voices.cloud.redeploy'](payload))
    },
    onAudition: async (payload: AuditionPayload): Promise<AuditionResult> => {
      const channel = await data()
      return unwrapRemote(await channel['voice.audition'](payload))
    },
  }

  const personasState: PersonasState = {
    items: personas,
    loading: personasLoading,
    error: personasError,
    catalog,
    models,
    showBuiltin,
    onRefresh: () => {
      void refreshPersonas()
    },
    onRefreshModels: refreshModels,
    onCreate: async (input: PersonaInput) => {
      const channel = await data()
      const created = unwrapRemote(await channel['personas.create'](input))
      await refreshPersonas()
      selectPersona(created.id)
    },
    onUpdate: async (next: Persona) => {
      const channel = await data()
      unwrapRemote(await channel['personas.update']({ ...next }))
      await refreshPersonas()
    },
    onDelete: async (id: string) => {
      const channel = await data()
      unwrapRemote(await channel['personas.delete']({ id }))
      await refreshPersonas()
    },
  }

  /** 提交一次权限改动；成功后用返回的视图顶替本地状态。 */
  const updatePermissions = async (patch: PermissionPatch): Promise<void> => {
    setPermissionsSaving(true)
    setPermissionsError(null)
    try {
      const channel = await data()
      setPermissionView(unwrapRemote(await channel['permissions.save'](patch)))
    } catch (error: unknown) {
      setPermissionsError(actionErrorText(error, tRef.current))
    } finally {
      setPermissionsSaving(false)
    }
  }

  /** 清空拦截记录。 */
  const clearDenials = async (): Promise<void> => {
    setPermissionsSaving(true)
    setPermissionsError(null)
    try {
      const channel = await data()
      setPermissionView(unwrapRemote(await channel['permissions.clearDenials']()))
    } catch (error: unknown) {
      setPermissionsError(actionErrorText(error, tRef.current))
    } finally {
      setPermissionsSaving(false)
    }
  }

  const permissionsState: PermissionsState =
    permissionView === null
      ? permissionsError === null
        ? { kind: 'loading' }
        : { kind: 'error', message: permissionsError }
      : {
          kind: 'ready',
          view: permissionView,
          saving: permissionsSaving,
          error: permissionsError,
          onSelectTier: (tier: PermissionTier) => {
            void updatePermissions({ tier })
          },
          onToggleGroup: (id: PermissionGroupId, next: boolean) => {
            const groups: Partial<Record<PermissionGroupId, boolean>> = { [id]: next }
            void updatePermissions({ groups })
          },
          onSelectSandbox: (sandbox: PermissionSandbox) => {
            void updatePermissions({ sandbox })
          },
          onClearDenials: () => {
            void clearDenials()
          },
        }

  return (
    <div className="assistant-root">
      <style>{STYLES}</style>
      {view === 'home' ? (
        <Home
          t={t}
          snapshot={snapshot}
          personas={personas}
          persona={persona}
          personasLoading={personasLoading}
          personasError={personasError}
          turns={turns}
          phase={phase}
          activity={activity}
          idleRemainingMs={idleRemainingMs}
          micLevel={micLevel}
          canPauseSession={canPauseSession}
          error={sessionError}
          onOpenSettings={() => {
            openSettings('cosyvoice')
          }}
          onManagePersonas={() => {
            openSettings('persona')
          }}
          onRefreshPersonas={() => {
            void refreshPersonas()
          }}
          onSelectPersona={selectPersona}
          onStart={startVoiceSession}
          onEnd={endVoiceSession}
          onPauseHistory={pauseForHistory}
          onResumeHistory={resumeFromHistory}
        />
      ) : (
        <Settings
          t={t}
          section={section}
          onSelectSection={setSection}
          voices={voicesState}
          personas={personasState}
          permissions={permissionsState}
          onBack={() => setView('home')}
          onRefresh={refreshStatus}
          cosy={
            draft === null || snapshot === null
              ? loadError === null
                ? { kind: 'loading' }
                : { kind: 'error', message: loadError }
              : {
                  kind: 'ready',
                  draft,
                  savedDraft: savedDraft ?? draft,
                  snapshot,
                  prompt,
                  checking,
                  error: probeError,
                  canHandoff,
                  handoffReason: canHandoff
                    ? null
                    : startSession === undefined
                      ? t('assistant.cosyvoice.assistant.needsWorkspace')
                      : t('assistant.cosyvoice.assistant.noPermission'),
                  onDraftChange: applyDraft,
                  onTest: () => {
                    runProbe('test')
                  },
                  onSave: () => {
                    runProbe('save')
                  },
                  onHandoff: () => {
                    startSession?.(prompt)
                  },
                }
          }
        />
      )}
    </div>
  )
}
