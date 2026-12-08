# 语音会话设计（已实现）

> 状态：**已实现**。状态机、接口与取舍保留在本文，实际代码见 `src/client/voice-session.ts` 与 `src/client/audio/`；`pnpm run verify` 的 86 个测试全绿。
> 产品目标来自 m00001 的 5 条；交互决策来自 m00173；闭环结论来自 m00176；m00288 修正了会话上限、结束保留和空格三项。

## 1. 目标与非目标

### 目标

把首页的「按住空格说一句」升级成一次**有始有终的语音会话**：

1. 空格开始会话，播放角色欢迎词，同时开麦。
2. 用户说完后静音 3 秒 → 识别 → 角色回复 → 合成 → 播放。
3. 播放结束后重新进入 15 秒等待；15 秒没有语音就结束会话。
4. 连续对话保持同一段上下文；会话结束后再按空格，创建全新上下文。
5. 界面结束按钮或明确的语音结束意图，立刻停止录音并结束会话。

### 非目标

- 不创建 DSH 宿主会话（不调用 `uiWorkspace.startSession`）。
- 不做流式 ASR / 流式 TTS，不改 `speech.recognize` / `voice.audition` 的契约。
- 不做全双工；TTS 播放期间只做「打断」，不做「同时说话」。
- 不持久化对话，不新增数据库表。
- 不保留旧的「按住说话」交互作为并行模式。

## 2. 已确认的决策

| 问题 | 决策 |
| --- | --- |
| 说话结束的判定 | 静音 **3 秒**（不是 15 秒；15 秒只用于会话空闲） |
| 播放中用户说话 | 立即打断 TTS，立即进入采集 |
| 「全新对话」 | 只清空本插件上下文，不创建 DSH 会话 |
| 明确结束 | 界面结束按钮；或语音表达不需要继续（「没事了」「退下吧」「我没有问题了」等） |
| 会话结束后的聊天记录 | **完全删除**：清空 `turns`，没有分隔线、没有历史回看；下次会话从空开始 |
| 单次连续说话上限 | **3 分钟**（180000ms），到点强制端点送 ASR |
| 整段会话总时长 | **不设上限**；只由 15 秒空闲或用户结束关闭 |
| 会话进行中按空格 | 忽略；空格只负责「从关闭状态开始会话」 |
| 结束时的告别语 | 不播「好的」之类；只显示状态提示 |

## 3. 状态机

### 3.1 状态

| 状态 | 含义 | 主要动作 |
| --- | --- | --- |
| `closed` | 没有会话 | 可预热麦克风；不采集 |
| `opening` | 正在开麦、取欢迎词 | 并行 `getUserMedia` + 欢迎词合成/缓存读取 |
| `greeting` | 欢迎词播放中 | 可被 barge-in 打断；欢迎词播完进入 `listening` |
| `listening` | 等待用户说话 | 持续采集 + VAD；15 秒空闲计时 |
| `capturing` | 已检测到语音，正在录这一句 | 记录样本；3 秒静音端点；180 秒单段上限 |
| `transcribing` | ASR 进行中 | 继续采集；新语音作废本轮 |
| `thinking` | LLM 进行中 | 继续采集；新语音作废本轮 |
| `synthesizing` | TTS 进行中 | 继续采集；新语音作废本轮 |
| `speaking` | 回复播放中 | barge-in；播完进入 `listening` |
| `paused` | 聊天记录打开或页面隐藏 | 停采集、停播放、清计时器；保留 `turns`，不结束会话 |
| `closing` | 正在收尾 | 停采集、停播放、清计时器、释放麦克风、清空 `turns` |

### 3.2 迁移

```text
closed --START--> opening
opening --MIC_READY + GREETING_READY--> greeting
opening --MIC_READY + 无欢迎词--> listening
opening --MIC_READY + GREETING_FAILED--> listening（提示 greetingFailed，会话继续）
opening --MIC_ERROR--> closing
opening --用户先说话--> capturing（放弃欢迎词）

greeting --PLAYBACK_ENDED--> listening
greeting --PLAYBACK_ERROR--> listening（提示 playbackBlocked）
greeting --SPEECH_START--> capturing（停 TTS）
greeting --PAUSE--> paused（停 TTS；历史弹窗/页面隐藏）

listening --SPEECH_START--> capturing
listening --IDLE_TIMEOUT--> closing
listening --PAUSE--> paused（历史弹窗/页面隐藏）
listening --END--> closing

capturing --ENDPOINT（3s 静音）--> transcribing
capturing --MAX_UTTERANCE（180s）--> transcribing
capturing --END--> closing

transcribing --ASR_OK(非空)--> 结束意图判断
transcribing --ASR_OK(非空，非结束)--> thinking
transcribing --ASR_OK(结束)--> closing
transcribing --ASR_EMPTY--> listening
transcribing --ASR_ERROR--> listening（保留会话，显示错误）
transcribing --SPEECH_START--> capturing（epoch++，丢弃旧 ASR 结果）

thinking --REPLY_OK(普通文本)--> synthesizing
thinking --REPLY_OK([[END]])--> closing
thinking --REPLY_ERROR--> listening（显示错误）
thinking --SPEECH_START--> capturing（epoch++，丢弃未播回复）

synthesizing --TTS_OK--> speaking（先把待定助手回合写进 turns）
synthesizing --TTS_ERROR--> listening（助手文字以 note 形式保留）
synthesizing --SPEECH_START--> capturing（epoch++，丢弃 TTS 结果）

speaking --PLAYBACK_ENDED--> listening（启动 15s 空闲计时）
speaking --PLAYBACK_ERROR--> listening（提示 playbackBlocked）
speaking --SPEECH_START--> capturing（打断 TTS）
speaking --PAUSE--> paused（停 TTS；历史弹窗/页面隐藏）

paused --RESUME--> listening（重开采集，重启 15s 空闲）
paused --END--> closing

任意非 closed 状态 --END--> closing
closing --DONE--> closed
```

`PAUSE` 只允许从 `greeting` / `listening` / `speaking` 进入。`opening`、`transcribing`、`thinking`、`synthesizing` 时聊天记录按钮禁用，避免把飞行中的 ASR/LLM/TTS 请求挂起。`history` 与 `hidden` 两个暂停原因可以叠加；只有两个都 `RESUME` 后才真正重开采集。

### 3.3 两层 epoch

异步链路有三个可能迟到的返回：ASR、LLM、TTS。会话又可能在任意时刻结束或重开。

- **session epoch**：每次 `start()` 递增。关闭后回来的结果直接丢弃，避免写进下一次会话。
- **turn epoch**：每次「新的一句话」递增；`transcribing` / `thinking` / `synthesizing` 期间检测到新语音也递增。旧 turn 的 ASR/LLM/TTS 回来时比对，不匹配就丢弃。

`converse` 现在没有这两层，是必须补的。

### 3.4 待定助手回合（pendingAssistant）

LLM 返回后**不要立刻**写进 `turns`，先放在 `pendingAssistant`：

- TTS 成功、即将 `playAudio` 时，才把助手回合写进 `turns` 并开始播放。
- `thinking` / `synthesizing` 阶段被新语音作废：直接丢弃 `pendingAssistant`，用户不会在记录里看到一句从未播出的回复。
- TTS 失败：把助手文字写进 `turns`，带 `note`（「语音合成失败，这条只有文字」），然后回 `listening`。
- 播放中被 barge-in：助手回合已经在 `turns` 里，保留；可加 `interrupted: true` 供 UI 标注「被打断」。

## 4. 计时器与阈值

| 计时器 | 默认 | 作用 | 何时启动/重置 |
| --- | --- | --- | --- |
| 端点静音 | 3000 ms | 判定用户这一句说完 | 最后一个语音帧之后；检测到新语音帧就取消 |
| 会话空闲 | 15000 ms | 结束整段会话 | 欢迎词播完、回复播完、或 barge-in 停止播放后 |
| barge-in 确认 | 300 ms | 播放中连续有声才打断 | 播放开始且超过 guard 后；中途静音则取消 |
| barge-in guard | 250 ms | 躲开 TTS 起播的爆音/AEC 收敛 | 每次播放开始后 |
| 单段上限 | 180000 ms | 防止一直说；到点强制端点 | 进入 `capturing` |

补充规则：

- 15 秒从「播放结束」算，不从「开始播放」算；欢迎词很长也不会被 idle 计时打断。
- 端点计时按「最后一个语音帧的时间 + 3000ms」算，而不是 VAD 判定静音后再加 3000ms，避免多等一段 VAD 静音确认。
- 3 秒内用户重新开口，端点取消，继续录同一句。
- 同一时刻既收到 `PLAYBACK_RESULT` 又收到 `SPEECH_START` 时，`SPEECH_START` 优先：先停播放、进 `capturing`，不要把播放结束当成「进入倾听」再被 15 秒计时。
- 180 秒到上限时强制切片送 ASR；用户如果还在说，下一句重新开始。3 分钟是「连续不断句」的安全上限，不是会话总时长。
- 会话总时长不设上限；只要 15 秒内有新语音，就可以一直对话。长时间运行的内存增长由「只保留当前会话的 turns」和宿主 12 轮截断控制。
- `paused` 期间所有计时器停止；`RESUME` 后重新从 15 秒空闲开始。

## 5. 接口草图

### 5.1 会话类型

```ts
export type SessionPhase =
  | 'closed'
  | 'opening'
  | 'greeting'
  | 'listening'
  | 'capturing'
  | 'transcribing'
  | 'thinking'
  | 'synthesizing'
  | 'speaking'
  | 'paused'
  | 'closing'

export type PauseReason = 'history' | 'hidden'

export type EndReason =
  | 'idle'
  | 'button'
  | 'voice'
  | 'navigate'
  | 'persona'
  | 'micError'

export interface SessionSnapshot {
  readonly phase: SessionPhase
  readonly personaId: string | null
  readonly sessionId: string | null
  readonly idleRemainingMs: number | null
  readonly error: string | null
  readonly lastEndReason: EndReason | null
}
```

### 5.2 采集与 VAD

```ts
export interface RecordedAudio {
  readonly base64: string
  readonly mimeType: string
}

export interface CaptureFrame {
  /** performance.now() 时间戳。 */
  readonly at: number
  /** 20ms 帧的 RMS。 */
  readonly rms: number
}

export interface PcmCapture {
  start(): Promise<void>
  stop(): void
  /** 订阅 20ms 帧；返回取消订阅函数。 */
  onFrame(listener: (frame: CaptureFrame) => void): () => void
  /** 从环形缓冲取 [startAt, endAt) 的 16k 单声道 WAV。 */
  slice(startAt: number, endAt: number): Promise<RecordedAudio>
  /** 0..1，给界面电平环用；不走 React state。 */
  level(): number
}

export interface VadConfig {
  readonly speechRms: number
  readonly silenceRms: number
  readonly speechFrames: number
  readonly bargeInMs: number
}

export type VadEvent =
  | { readonly type: 'speech-start'; readonly at: number }
  | { readonly type: 'speech-end'; readonly at: number }
```

实现要点：

- `AudioContext` 以设备默认采样率创建，避免部分设备 / 蓝牙耳机在强制 16k 时静音；`toWav` 负责重采样到 16k。
- `AudioWorklet` 优先，把 128 样本块累积成 20ms 帧，`postMessage` 到主线程；`addModule` 失败（CSP）时回退 `ScriptProcessorNode`。
- Worklet 挂载后等待首帧；1 秒内没有帧就回退 `ScriptProcessorNode` 再等 1.5 秒；仍无帧则抛 `micError`。启动 2 秒内如果全是零样本，也自动回退一次。
- 主线程算 RMS、自适应噪声底、双阈值滞回；播放期间冻结噪声底，避免把 TTS 当成环境噪声。
- 环形缓冲保留最近 5 秒；当前 utterance 的样本单独累积，上限 180 秒。
- 切片起点 = 检测到语音的时间 − 300~500ms（预录）；终点 = 最后一个语音帧 + 200ms。
- 16k 重采样 + PCM16 WAV 编码复用现有 `encodeWav` 的思路，搬到 `audio/wav.ts`，做成纯函数以便测试。
- VAD 的绝对阈值（`speechRms` / `silenceRms` / 连续帧数）先作为 `audio/vad.ts` 的内部常量，不进 `Config`；它们是调参值，等真机数据稳定后再决定是否暴露。`bargeInMs` 因为直接影响交互，进 `Config`。

### 5.3 播放

```ts
export type PlaybackResult =
  | { readonly kind: 'ended' }
  | { readonly kind: 'interrupted' }
  | { readonly kind: 'error'; readonly error: unknown }

export interface PlaybackHandle {
  readonly done: Promise<PlaybackResult>
  stop(): void
}

export interface Playback {
  /** 在用户手势里同步创建/恢复 AudioContext，避免后续自动播放被拦。 */
  unlock(): void
  play(audio: RecordedAudio): PlaybackHandle
  stop(): void
}
```

`stop()` 必须先 resolve `done` 为 `interrupted`；`ended` 和 `error` 也都要 resolve。这样第 3 条「播放结束后等 15 秒」才有可靠起点。现在的 `playAudio` 在 `audio.play()` 就返回，`stopPlayback` 又不触发回调，必须改。

### 5.4 欢迎词缓存

```ts
export interface GreetingCache {
  get(persona: Persona): RecordedAudio | null
  put(persona: Persona, audio: RecordedAudio): void
  prewarm(persona: Persona, synth: () => Promise<RecordedAudio>): void
}
```

- key：`personaId | voiceProvider | voiceId | voiceModel | greeting`。
- 角色选中、音色变更时异步预热；`start()` 命中缓存就直接播，没命中才请求。
- 缓存上限 8 条，超出按最久未用淘汰；只在内存。
- 预热失败静默；`start()` 时再失败就跳过欢迎词，直接进 `listening`。

### 5.5 结束意图

```ts
export type EndIntent = 'end' | 'continue'

export function matchLocalEndIntent(text: string): EndIntent
export function parseReplyEnd(
  text: string,
): { readonly kind: 'end' } | { readonly kind: 'text'; readonly text: string }
```

两级：

1. **本地快速路径**：归一化（去标点/空格、英文小写），短句（≤30 字），先判否定，再匹配短语。
   - 中文：`没事了`、`没事啦`、`退下吧`、`先这样`、`就这样吧`、`我没有问题了`、`没有问题了`、`不用了`、`结束吧`。
   - 英文：`that's all`、`that's it`、`nothing else`、`no more questions`、`you can go`、`you may go`、`goodbye`、`bye`。
   - 否定优先：包含 `还有问题`、`别结束`、`先别`、`不要结束`、`不是没事`、`但是`、`不过`、`but`、`however` 时判 `continue`。
   - 不把单独的 `没问题`、`stop` 当结束，避免误判。
2. **语义路径**：本地没命中，正常走 `chat.reply`。系统提示加一条：用户明确表示不需要继续时**只输出** `[[END]]`。客户端先 `trim()`、去掉尾部标点，再与 `END_SENTINEL` 严格比较；命中就结束，不追加助手回合、不 TTS。

`END_SENTINEL` 放在 `src/shared/end-sentinel.ts`，宿主提示词与客户端解析共用同一个常量，避免两边写死不一致。

### 5.6 控制器

```ts
export interface VoiceSessionDeps {
  readonly getPersona: () => Persona | null
  readonly capture: PcmCapture
  readonly recognize: (audio: RecordedAudio) => Promise<string>
  readonly reply: (personaId: string, history: readonly ChatTurn[]) => Promise<string>
  readonly synthesize: (persona: Persona, text: string) => Promise<RecordedAudio>
  readonly playback: Playback
  readonly greeting: GreetingCache
  readonly now: () => number
  readonly setTimer: (fn: () => void, ms: number) => number
  readonly clearTimer: (id: number) => void
  readonly onSnapshot: (snapshot: SessionSnapshot) => void
  readonly onTurn: (turn: TranscriptTurn) => void
  readonly onEnd: (reason: EndReason) => void
}

export interface VoiceSession {
  start(): void
  pause(reason: PauseReason): void
  resume(reason: PauseReason): void
  end(reason: EndReason): void
  dispose(): void
}
```

内部用 `reduce(state, event) -> { state, effects }`，副作用由控制器执行。这样状态机可以在 Node 测试里用假时钟、假采集、假播放驱动，不需要浏览器。

控制器还要保留 `lastSpokenText`：barge-in 的 ASR 结果如果与刚播放的 TTS 文本高度重合（归一化后互相包含，或编辑距离很小），按「TTS 自触发」丢弃，回 `listening`，不送 LLM。这个守卫只用于打断后的第一段，不拦截后续正常对话。

`SessionEvent` 至少包含：

```ts
type SessionEvent =
  | { type: 'START' }
  | { type: 'MIC_READY' }
  | { type: 'MIC_ERROR'; error: unknown }
  | { type: 'GREETING_OK'; audio: RecordedAudio }
  | { type: 'GREETING_FAILED'; error: unknown }
  | { type: 'PLAYBACK_RESULT'; result: PlaybackResult }
  | { type: 'SPEECH_START'; at: number }
  | { type: 'SPEECH_END'; at: number }
  | { type: 'ASR_OK'; text: string; epoch: number }
  | { type: 'ASR_EMPTY'; epoch: number }
  | { type: 'ASR_ERROR'; error: unknown; epoch: number }
  | { type: 'REPLY_OK'; text: string; epoch: number }
  | { type: 'REPLY_ERROR'; error: unknown; epoch: number }
  | { type: 'TTS_OK'; audio: RecordedAudio; epoch: number }
  | { type: 'TTS_ERROR'; error: unknown; epoch: number }
  | { type: 'ENDPOINT' }
  | { type: 'IDLE_TIMEOUT' }
  | { type: 'MAX_UTTERANCE' }
  | { type: 'PAUSE'; reason: PauseReason }
  | { type: 'RESUME'; reason: PauseReason }
  | { type: 'END'; reason: EndReason }
```

## 6. 上下文与回合

### 6.1 数据结构

`TranscriptTurn` 增加：

```ts
export interface TranscriptTurn extends ChatTurn {
  readonly id: string
  readonly sessionId: string
  readonly note?: string
  readonly interrupted?: boolean
}
```

- `sessionId`：只用于迟到回合的并发保护；界面不再按会话分组，也不做分隔线。
- `interrupted`：barge-in 打断的助手回合，UI 可标「被打断」。
- `note`：保留现有「没有音色」和新增「合成失败」的说明。

### 6.2 上下文

- 每次 `start()` 生成新的 `sessionId`，并先清空 `turns` / `pendingAssistant`；`history` 只取 `turn.sessionId === 当前 sessionId`。
- 会话结束（`closing`）立即清空 `turns` 和 `pendingAssistant`；下一次会话从空开始，界面不保留上一段记录。
- `onTurn` 带 `sessionId`，page 侧与当前值比对；`onEnd` 先作废当前 `sessionId`，再 `setTurns([])`，防止迟到回合把记录写回来。
- `chat.reply` 现有的「最后 12 轮」截断保持不变；这是宿主侧行为，不在本次改。
- 切换角色：先 `end('persona')`（结束即清空），再切人。
- 面板卸载 / 去设置页：`end('navigate')`，停麦停播并清空。
- 聊天记录弹窗打开：`PAUSE`，停麦停播但**不结束、不清空**；关闭弹窗 `RESUME`，回到 `listening`。
- 页面隐藏：`PAUSE`，停麦停播；回到前台 `RESUME`。这不是用户结束，所以不删记录。

### 6.3 回合写入时机

| 事件 | 写入 `turns` | 说明 |
| --- | --- | --- |
| ASR 得到非空文本 | 用户回合 | 若随后判定结束，这句会随 `turns` 一起清空 |
| ASR 空/失败 | 不写 | 显示提示，回 `listening` |
| LLM 返回普通文本 | 先放 `pendingAssistant` | 不立即写，避免未播先入上下文 |
| TTS 成功、开始播放 | 助手回合 | 这时用户才真正听到 |
| TTS 失败 | 助手回合 + `note` | 文字仍然可见 |
| LLM 返回 `[[END]]` | 不写助手回合 | 直接结束 |
| 本地结束意图 | 不写助手回合 | 直接结束 |
| barge-in | 助手回合保留 | 可加 `interrupted` |
| 会话结束 | 清空全部回合 | 包括 `pendingAssistant`；界面回到空态 |

### 6.4 R19 说明

AGENTS.md R19 要求「模型可见即可回放」。本次会话的 `turns` 只存在内存，会话结束即从内存和界面一起删除，严格说是有意破例：

- 产品决策是「结束即删除」，且 README 已明确「没有对话历史持久化」。
- 语音会话是一次性交互，不落盘、不保留是特性，不是遗漏。
- 如果以后要保留，需要新增 `assistant_sessions` / `assistant_turns` 两张表 + 迁移；本次不做。

建议在 README 与 PR 说明里写清这条破例，避免评审时被当成漏项。

## 7. UI 变化

### 7.1 首页 props

`Home` 的 `TalkStatus` 替换为 `SessionPhase`，新增：

```ts
readonly sessionActive: boolean
readonly canPauseSession: boolean
readonly idleRemainingMs: number | null
readonly micLevel: () => number
readonly onStartSession: () => void
readonly onEndSession: () => void
readonly onPauseSession: () => void
readonly onResumeSession: () => void
```

删除 `onTalkStart` / `onTalkEnd`。`canPauseSession` 只在 `greeting` / `listening` / `speaking` / `paused` 为 true；`opening` / `transcribing` / `thinking` / `synthesizing` 为 false，聊天记录按钮禁用。

### 7.2 底部按钮

- `closed`：按钮文案「开始对话」，`onClick = onStartSession`；没有角色/音色时禁用并显示原因。
- 活跃：按钮文案「结束对话」，`onClick = onEndSession`；`aria-pressed=true`；按 phase 加 `is-listening` / `is-speaking` / `is-busy`。
- 不再有 pointerdown/up/leave 的按住语义。
- 中央按钮点击后 `blur()`，减少焦点残留。
- 空格只在 `closed` 时开始；活跃时在 window capture 阶段拦截并 `preventDefault()`（`input` / `textarea` / `contentEditable` 除外），**不打断、不暂停、不结束**，也不会误触当前聚焦的按钮。按钮仍可用 Enter 或点击操作。
- `window.blur` 不再结束会话；改用 `document.visibilitychange`：页面隐藏时 `PAUSE`（停麦停播、保留记录），回到前台 `RESUME`（重开采集、重启 15 秒空闲）。
- 聊天记录按钮：`canPauseSession` 为 true 时点击先 `PAUSE` 再打开弹窗；弹窗关闭 `RESUME`。为 false 时按钮禁用并显示原因，不能把飞行中的请求挂起。

### 7.3 状态提示

| phase | 中文 | 英文 |
| --- | --- | --- |
| `opening` | 正在准备… | Getting ready… |
| `greeting` | 正在欢迎… | Greeting… |
| `listening` | 正在听… | Listening… |
| `listening` + 剩余 | 还在听…（{seconds} 秒后结束） | Still listening… ({seconds}s left) |
| `capturing` | 正在听… | Listening… |
| `transcribing` | 正在识别… | Transcribing… |
| `thinking` | 正在想… | Thinking… |
| `synthesizing` | 正在准备声音… | Preparing voice… |
| `speaking` | 正在说…（可以直接打断） | Speaking… (you can interrupt) |
| `paused` | 已暂停（聊天记录打开/页面切走） | Paused (history open or tab hidden) |
| `closing` | 正在结束… | Ending… |
| `closed` + idle 结束 | 会话已结束（15 秒没有说话） | Session ended (15s of silence) |
| `closed` + 按钮 | 会话已结束 | Session ended |
| `closed` + 语音 | 好的，先到这里。 | Okay, let's stop here. |

`idleRemainingMs` 建议每秒更新一次，不要每帧；电平环单独用 rAF。

### 7.4 波形与电平

- 大波形仍然只跟播放走（`attachWaveAnalyser`），避免用户把麦克风输入误认为 TTS。
- 底部按钮外圈加一个细电平环，读 `micLevel()`，用 CSS 变量 + rAF 更新，不走 React state。
- 播放中波形动、电平环静；倾听时波形静、电平环动。两个信号不混。

### 7.5 聊天记录

- **不分组、不加「新会话」分隔线**；`turns` 只有当前会话。
- 空态仍然显示角色欢迎词文本（现有 `home.tsx:427-428`）。
- 会话结束（`closing`）立即清空 `turns`；界面回到空态，没有历史回看、没有下一次会话的旧记录。
- 聊天记录弹窗只在当前会话内可用：打开时 `PAUSE`，关闭时 `RESUME`；弹窗里看到的就是当前 `turns`。
- 结束会话时如果弹窗还开着，先关弹窗再清空，避免留下一个空弹窗。
- 不设「保留最近 N 个会话」的内存上限；会话结束即清空，长会话的显示量由用户主动结束控制。

## 8. 配置与文案

### 8.1 配置

`src/config.ts` 新增 `session`：

```ts
export interface SessionConfig {
  endpointSilenceMs: number
  idleTimeoutMs: number
  bargeInSpeechMs: number
  bargeInGuardMs: number
  maxUtteranceMs: number
}
```

默认值：`3000 / 15000 / 300 / 250 / 180000`。`maxUtteranceMs` 是「连续不断句」的安全上限，不是会话总时长；不设会话总时长配置，多轮对话总时长无上限。

3 分钟 16k 单声道 PCM16 约 5.8MB，低于 `speech.recognize` 的 `MAX_AUDIO_BYTES = 16MB`；但阿里云 ASR 的 `runChild` 超时仍用 `toolTimeoutMs`（默认 120000ms）。3 分钟音频的实际识别耗时需要实测；若超时，优先调高 `toolTimeoutMs` 或把长段按 60 秒切片，不要在默认配置里假装它一定够。

按 R6 / R9，同步四处：

1. `src/config.ts`（Schema + default + description）
2. `cordis.patch.yml`（`session:` 块）
3. `README.md`（配置表）
4. `README.en.md`（配置表）

### 8.2 文案

新增 locale 键（中英键集一致，R26）：

- `assistant.session.start` / `.end` / `.ending`
- `assistant.session.opening` / `.greeting` / `.listening` / `.listeningIdle`
- `assistant.session.transcribing` / `.thinking` / `.synthesizing` / `.speaking`
- `assistant.session.endedIdle` / `.endedButton` / `.endedVoice`
- `assistant.session.micDenied` / `.playbackBlocked` / `.greetingFailed`
- `assistant.session.ttsFailedNote` / `.interrupted`
- `assistant.session.paused`

麦克风拒绝是客户端本地状态，不新增 `AssistantErrorCode`；用 locale 文案即可。宿主侧 ASR/LLM/TTS 错误继续走现有 `actionErrorText`。

### 8.3 系统提示

`src/personas/service.ts:301-315` 增加第 5 条：

> 5. 如果用户明确表示不需要继续对话（例如「没事了」「退下吧」「我没有问题了」），只输出 `[[END]]`，不要输出任何其他内容。

宿主提示与客户端解析共用 `END_SENTINEL`。

## 9. 改动清单

### 9.1 新增

| 文件 | 内容 | 量 |
| --- | --- | --- |
| `docs/voice-session-design.md` | 本文 | — |
| `src/shared/end-sentinel.ts` | `END_SENTINEL` 常量 | S |
| `src/client/audio/types.ts` | `RecordedAudio` / `CaptureFrame` / `PlaybackResult` | S |
| `src/client/audio/mic.ts` | `getUserMedia` 复用、权限预热、释放 | M |
| `src/client/audio/pcm-capture.ts` | AudioWorklet / ScriptProcessor、环形缓冲、切片 | L |
| `src/client/audio/vad.ts` | RMS、自适应噪声底、双阈值、barge-in 确认 | M |
| `src/client/audio/wav.ts` | 16k 重采样、PCM16 WAV 编码（纯函数） | S |
| `src/client/audio/playback.ts` | `unlock` / `play` / `stop`、可中断 Promise、淡出 | M |
| `src/client/voice-session.ts` | 状态机、epoch、计时器、编排 | L |
| `src/client/end-intent.ts` | 本地短语匹配 + `[[END]]` 解析 | S |
| `src/client/greeting-cache.ts` | 欢迎词预热与 LRU | S |
| `test/vad.test.ts` | 合成帧测试 | M |
| `test/wav.test.ts` | 编码/重采样测试 | S |
| `test/end-intent.test.ts` | 中英/否定/边界 | S |
| `test/voice-session.test.ts` | 假时钟驱动全状态机 | L |

### 9.2 修改

| 文件 | 改什么 | 量 |
| --- | --- | --- |
| `src/client/page.tsx` | 删除 `converse` / `talkStart` / `talkEnd`；在 `useEffect` 里创建控制器并在卸载时 `dispose()`（不在渲染期开麦）；传 phase/level/onStart/onEnd/onPause/onResume；`end` 时清 `turns`；离开首页/切角色/卸载时结束；聊天记录打开暂停、关闭恢复 | L |
| `src/client/home.tsx` | 空格改「关闭态开始」；按钮改开始/结束；状态提示；`paused` 提示；聊天记录打开/关闭回调；电平环；去掉分组与分隔线 | M |
| `src/client/styles.ts` | 结束态、电平环、`paused` 态、忙碌态；去掉分隔线；浅色/深色都过 | M |
| `src/client/speech.ts` | 播放/采集拆到 `audio/`；`speech.ts` 删除或只留 re-export | M |
| `src/client/waveform.tsx` | 如电平环复用其动画，加 `level` 入口；否则不动 | S |
| `src/personas/service.ts` | 系统提示第 5 条 | S |
| `src/config.ts` | `session` 配置块 | S |
| `cordis.patch.yml` | `session:` 默认值 | S |
| `README.md` / `README.en.md` | 新流程说明 + 配置表；改掉「按住空格」描述（`README.md:41-43`） | S |
| `locale/zh.json` / `locale/en.json` | 新键 | M |

### 9.3 不动

- `src/remote/contract.ts`：不新增 Remote 方法，欢迎词/回复都复用 `voice.audition`。
- `src/store/schema.ts`：不新增表，不迁移。
- `src/llm/service.ts`：不改调用；只改系统提示的来源。
- `src/client/context.ts` / `src/client/index.tsx`：入口和槽位不变。
- `package.json`：不加依赖，不改版本（R34）。

## 10. 边界情况

| 情况 | 行为 |
| --- | --- |
| 没有角色 | 不开始，显示 `needPersona` |
| 角色没有音色 | 不开始，显示 `needVoice` |
| 欢迎词为空 | 跳过 `greeting`，直接 `listening` |
| 欢迎词合成失败 | 显示提示，直接 `listening`，会话继续 |
| 麦克风权限被拒 | `closing`，显示 `micDenied`；不自动重试 |
| 用户先说话、欢迎词还没回来 | 放弃欢迎词，直接 `capturing` |
| ASR 空结果 | 回 `listening`，不关会话 |
| ASR 失败 | 回 `listening`，显示错误 |
| LLM 失败 | 回 `listening`，显示错误；不写助手回合 |
| TTS 失败 | 写助手文字 + note，回 `listening` |
| 欢迎词播放中被说话 | 停 TTS，`capturing` |
| 回复播放中被说话 | 停 TTS，`capturing`；助手回合标 `interrupted` |
| `transcribing` / `thinking` / `synthesizing` 时说话 | `epoch++`，丢弃当前 turn，进入 `capturing` |
| 结束按钮在 ASR/LLM/TTS 途中 | `closing`；迟到结果按 epoch 丢弃 |
| 语音结束意图 | 本地命中直接关；否则 LLM `[[END]]` 关 |
| 结束短语出现在长句里 | 本地要求短句 + 否定优先；长句交给 LLM |
| 页面隐藏 | `PAUSE`，停麦停播；保留记录，回前台 `RESUME` |
| 切到设置页 | `end('navigate')`，停麦停播并清空 `turns` |
| 会话中打开聊天记录 | `PAUSE` 后打开，避免弹窗期间后台采集；关闭 `RESUME`，记录不丢 |
| 会话中切换角色 | `end('persona')`（结束即清空），再切 |
| 连续说满 180 秒 | 强制切片送 ASR；下一句重新开始 |
| 会话结束（任意原因） | 清空 `turns` 和 `pendingAssistant`；无分隔线、无历史回看 |
| 网络断开 | 当前步骤失败 → 回 `listening` + 错误；会话不崩 |
| 页面刷新 | 会话丢失；不做恢复 |
| 上下文超过 12 轮 | 沿用 `chat.reply` 的截断 |
| 自动播放被拦 | `playbackBlocked`；提示用户点一下开始按钮；助手回合保留并加 note |
| AudioWorklet 被 CSP 拦 | 回退 `ScriptProcessor`；仍失败则 `micError` |

## 11. 测试计划

### 单元

- `test/vad.test.ts`：静音、单音、噪声、双阈值滞回、barge-in 连续帧。
- `test/wav.test.ts`：WAV 头、采样数、PCM16 截断、16k 目标。
- `test/end-intent.test.ts`：中英短语、否定、长句、标点、空串。
- `test/voice-session.test.ts`（假时钟 + 假依赖）：
  - `start → greeting → listening → capturing → endpoint → transcribing → thinking → speaking → listening`
  - 欢迎词失败/为空
  - barge-in during greeting/reply
  - ASR 空/错误
  - LLM 错误 / `[[END]]`
  - TTS 错误
  - `thinking` 期间新语音取消
  - 结束按钮在飞行中
  - 15s idle
  - 180s 单段上限（会话总时长无上限）
  - 结束即清空 `turns` / `pendingAssistant`
  - 聊天记录打开 `PAUSE`、关闭 `RESUME`；页面隐藏 `PAUSE`、回前台 `RESUME`
  - session epoch 丢弃旧结果
- `test/locale.test.ts` 现有校验会自动拦新键缺失。

### 手工

- Chrome + 麦克风 + 外放：barge-in 是否被 TTS 自触发。
- 耳机与外放各一遍。
- 3 秒端点、15 秒空闲实际计时。
- 结束按钮、语音结束（中英各 3 句）、否定句不误判。
- 权限拒绝、无角色、无音色。
- ASR/LLM/TTS 各断网一次。
- 切设置页、切标签页、切角色、刷新。
- 连续说 60 秒 / 180 秒；确认 3 分钟音频的 ASR 是否在 `toolTimeoutMs` 内返回。
- 结束按钮 / 语音结束 / 15 秒空闲后，记录是否立即清空；聊天记录弹窗与切标签页是否只暂停、不删。
- 浅色/深色、中文/英文。
- `pnpm run verify`、`pnpm run build`、重启 Host 后复测。

## 12. 风险与未决

1. **AEC 与自触发**：`echoCancellation: true` 不保证外放场景；需要 guard + 高阈值 + ASR 文本重合忽略。外放实测是上线门槛。
2. **3 秒端点**：用户可能觉得回复慢；这是产品决策，配置可调。若实际体验太长，再讨论 2 秒。
3. **`[[END]]` 可靠性**：模型可能不按格式输出。本地短语是主路径，sentinel 是补充；解析要严格。
4. **AudioWorklet CSP**：DSH Web 的 CSP 未实测；必须有 ScriptProcessor 回退。
5. **Safari 自动播放**：首次空格是手势，但 TTS 是异步返回；`Playback.unlock()` 必须在手势里同步建/恢复 AudioContext。
6. **R19 破例**：不落盘是产品决定，但评审可能拦；PR 说明要写清。
7. **宿主调用不可取消**：ASR / LLM / TTS 已经发出后，客户端只能靠 epoch 丢弃结果，不能真正 abort。用户频繁打断时，会浪费一次识别/生成/合成；v1 接受这个成本。
8. **3 分钟单段与 ASR 超时**：`toolTimeoutMs` 默认 120s，3 分钟音频可能来不及；必须实测，必要时按 60 秒分段或调高超时。
9. **结束即清空**：15 秒空闲或语音结束会立即抹掉记录，用户已确认；若实际体验太突然，只能加 toast/短暂提示，不能恢复旧记录。
10. **页面隐藏暂停**：回前台自动重开麦克风可能让用户意外；v1 先自动恢复，若实测不适，改为「回到前台显示继续按钮」。
11. **空格活跃时忽略**：已确认；焦点在按钮上时仍可能触发原生 Space，所以点击结束按钮后必须 `blur()`。
12. **结束短语误判**：本地短语宁少勿多；长句/否定交给 LLM。

## 13. 建议实施顺序

1. 纯函数 + 测试：`wav.ts`、`vad.ts`、`end-intent.ts`。
2. 播放改造：`playback.ts` 的可中断 Promise + `unlock()`。
3. 采集：`mic.ts` + `pcm-capture.ts` + worklet 回退，先手工验证切片 WAV 能被现有 ASR 识别。
4. 控制器：`voice-session.ts` + 假时钟测试。
5. UI：`page.tsx` / `home.tsx` / `styles.ts` / locale。
6. 结束意图：系统提示 + `END_SENTINEL`。
7. 配置四处 + README + `pnpm run verify` + 真机矩阵。

先做 1–3 能最早暴露「3 秒端点 + barge-in」的真实体验；状态机和 UI 可以在采集稳定后再接。
