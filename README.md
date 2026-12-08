# dsh-assistant

息壤助手：DeepSeek Harness 的管家插件。首页是一条占满屏幕的波形，设置页里管理音色、
角色与权限，并把「插件装没装上、数据写在哪、版本对不对」这类运行时事实直接摊开给你看。

> 当前版本已接上 Cosy Voice 与语音对话：两条互斥链路（阿里云百炼经 Python SDK 桥接，私有
> 部署走内置 `fetch` / `WebSocket`）、三盏状态灯、角色列表，以及空格开始/结束的语音会话
> （欢迎词 → 连续录音 → 3 秒静音识别 → 角色 LLM → 合成播放 → 15 秒空闲结束）。权限分区可以设三档
（助手 / 管家 / 自定义）与九组能力开关；改档位即改执行链，下一轮按新档位放行工具，被挡下的调用
会记进「最近被拦截」。

## 要点

- **启动自检**：每次启动对两笔账——数据库结构版本（`user_version`）与插件版本
  （`assistant_meta`）。库比插件新时只告警、禁写，绝不降级。
- **数据在自己家里**：所有状态落在 `$DSH_HOME/xirang-ai/dsh-assistant`，
  不碰工作区、不碰宿主的会话库。
- **双语界面**：中英文文案同源，跟随宿主语言，也可用配置固定。
- **可观测**：设置页 Cosy Voice 里的每一条都是启动时算出来的事实，不是「应该没问题」。
- **两条链路互斥**：阿里云走 Python + `dashscope`（宿主 spawn 解释器，stdin/stdout 传 JSON），
  私有部署走 Node 内置 `fetch` / `WebSocket`；插件自己不装 CosyVoice、不装模型、不管进程。
- **交接而不是代劳**：插件只生成提示词，由标准模式 Agent 去修；不建对话面板、不直接调模型。

## 环境要求

| 项 | 要求 |
| --- | --- |
| Node.js | `>= 24.9.0` |
| DeepSeek Harness | `>= 0.2.2-rc.5 < 0.3.0` |
| pnpm（仅开发） | `12.x` |

## 安装

```bash
dsh plugin add @xirang-ai/dsh-assistant
dsh web
```

装好后侧栏会出现「助手」入口。首次打开是波形首页；设置页的 Cosy Voice 会显示元数据库刚建好。

## 快速开始

1. 打开侧栏「助手」，首页是一条波形：会话中显示麦克风电平环，播放回复时随声音起伏。
2. 左下角是角色下拉：选中哪个角色，就由它（用它绑定的音色与模型）回话。
3. 按空格（或点底部按钮）开始会话：先播放角色欢迎词，同时开麦。说完后静音 3 秒自动识别，
   回复合成语音播放；播放完重新等 15 秒，15 秒没有语音就结束。
4. 会话中再按空格不会打断、暂停或结束；要结束请点「结束对话」，或说「没事了，结束吧」这类明确结束语。
5. 在「Cosy Voice → 运行时状态」核对：
   - **插件版本** 应等于你安装的版本；
   - **启动结果** 首次是「新建」，之后是「已是最新」；
   - **结构版本** 形如 `v1（启动时为 v1）`，括号里是这次启动前的版本；
   - **允许写入** 为「否」时，说明这个库是被更高版本的插件写过的。
6. 点「刷新」重新读一次；这条链路走的是 Remote，不是页面本地状态。

## 首页与设置页

首页只保留三样东西：左上角三盏灯（悬停只报「服务：连接成功 / 异常」）、左下角角色下拉
（右侧的聊天记录按钮打开当前会话的记录）、底部「开始对话 / 结束对话」。波形用 Canvas 2D 绘制，颜色全部取自宿主 token，浅色与深色主题下都
成立：中间高、两端收口，顶点是锐角。它只跟随真实播放的音频——没有接入 `AnalyserNode` 时是一条静态中线，播放开始时调用
`attachWaveAnalyser(node)`，暂停或结束传 `null`。页面尊重「减少动态效果」偏好。

麦克风在第一次开始会话时申请权限，之后复用同一条流；最后一次会话结束约两分钟后自动释放，下一次开始无需重新打开设备。采集用 AudioWorklet（不可用时回退 ScriptProcessor）直接拿 20ms PCM 帧，保留约 500ms 预录，所以开口的第一个字也不会丢。播放中检测到 300ms 连续语音会立即打断 TTS 进入识别；起播后有 250ms 回声保护窗口。会话记录只存在内存里，结束即清空。

设置页左侧是四个分区，右侧是当前分区的内容：

- **Cosy Voice**：接入方式与实时探测结果；阿里云只配置识别模型、业务空间与 API Key；
- **音色管理**：浏览、试听、复刻与删除音色；「显示内置音色」的开关会被记住；
- **角色设定**：新增 / 编辑 / 删除角色，字段包括昵称、自称、头像、音色、LLM 服务与模型、
  角色描述、性格、能力、说话风格与开场白；
- **权限管理**：三档（助手 / 管家 / 自定义）、九组能力开关、写入范围与最近拦截记录；助手的一轮
  对话走宿主的 agent loop，工具调用按当轮快照放行或拒绝。

窄面板下四个分区会从左侧列表改为顶部横向标签。

### Cosy Voice 的运行时字段

| 字段 | 含义 |
| --- | --- |
| 插件版本 | 当前构建的 `package.json` 版本，由宿主读清单得到 |
| 记录的版本 | 库 `assistant_meta.plugin_version` 里的值；首次启动写完后等于插件版本 |
| 版本对账 | 首次启动记录 / 无变化 / 已执行升级 / 数据库更新（跳过升级） |
| 结构版本 | `PRAGMA user_version`，括号里是本次启动前的值 |
| 启动结果 | 新建 / 已是最新 / 结构已升级 / 因结构不符已重建 / 数据库比本构建更新 |
| 允许写入 | 结构版本高于本构建时为「否」 |
| 界面语言 | 配置了 `defaultLocale` 时显示该值，否则「跟随宿主」 |
| 数据目录 | 元数据库所在目录的绝对路径 |

## 模型工具

这一版还没有注册工具。加工具的位置与写法见 `AGENTS.md` R17（`defineTool` + 参数/输出 schema +
截断分页），工具名前缀固定 `assistant_`。

## 数据与文件

```
$DSH_HOME/xirang-ai/dsh-assistant/
├── assistant.sqlite        元数据库（WAL）
├── assistant.sqlite-wal
├── assistant.sqlite-shm
└── voices/                 本地音色参考音频（仅 WAV）
```

- `assistant.sqlite` 有 `assistant_meta`（键 / 值 / 更新时间，存版本对账、Cosy Voice 配置
  与复刻音色的本地展示名）、
  `assistant_cosyvoice_status`（每个服务一行：provider、target、结论、候选、上次检查时间）
  与 `assistant_voices`（本地音色记录：元数据、绑定服务、音频测量值与校验和）。
- `PRAGMA user_version` 是结构版本，当前为 `3`；旧版库在启动时自动加表，不重建、不丢数据。
- 参考音频只写 `voices/` 子目录，不写用户工作区；删除音色时同步删文件，文件缺失会在列表里标红。
- 数据库比插件新时不会被降级：写入被关闭，面板给出提示；升级插件后自动恢复。
- 文件里出现**别的结构**（不是本插件的表）时，旧文件会被改名成
  `assistant.sqlite.bak-<ISO 时间>` 保留下来，然后重建一个新库——不会丢你的数据，也不会误读它。
- 备份就是把这个目录整体复制走。

## 配置

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `dataDir` | `''` | 数据目录；空串表示 `$DSH_HOME/xirang-ai/dsh-assistant`，支持 `~` 展开 |
| `defaultLocale` | `''` | 面板语言（`zh` / `en`）；空串表示跟随宿主 |
| `toolTimeoutMs` | `120000` | 一次工具调用的整体上限（毫秒） |
| `provider` | `aliyun` | 互斥的两条链路：`aliyun`（百炼，只对接北京节点）或 `private` |
| `probeTimeoutMs` | `8000` | 单个探测目标的上限（毫秒，含 Python 解释器启动；`2000`–`30000`） |
| `voices.maxAudioBytes` | `10485760` | 单个参考音频的上限（字节，默认 10 MiB） |
| `voices.maxTotalAudioBytes` | `209715200` | 本地音色音频目录的总容量上限（字节，默认 200 MiB） |
| `voices.maxTextChars` | `500` | 一次试听文本的最大字符数（`50`–`5000`） |
| `session.endpointSilenceMs` | `3000` | 一句话结束的静音阈值（毫秒，`500`–`10000`） |
| `session.idleTimeoutMs` | `15000` | 空闲多久关闭会话（毫秒，`3000`–`120000`） |
| `session.bargeInSpeechMs` | `300` | 播放中检测到多久语音就打断（毫秒，`100`–`2000`） |
| `session.bargeInGuardMs` | `250` | 起播后的回声保护窗口（毫秒，`0`–`2000`） |
| `session.maxUtteranceMs` | `180000` | 单句连续说话的硬上限（毫秒，`10000`–`180000`）；到点强制切片 |
| `aliyun.baseUrl` | `''` | 网关域名；空串表示北京默认网关，只影响 HTTP，不改 WebSocket |
| `aliyun.workspaceId` | `''` | 百炼业务空间 ID；空串表示默认空间 |
| `aliyun.apiKey` | `''` | API Key **明文**；保存在本机元数据库、界面按掩码显示，不进日志与提示词 |
| `aliyun.ttsModel` | `''` | 合成模型，例如 `cosyvoice-v2` |
| `aliyun.asrModel` | `''` | 识别模型，例如 `paraformer-realtime-v2` |
| `aliyun.voice` | `''` | 音色 id（复刻音色或系统音色） |
| `aliyun.pythonPath` | `''` | 指定解释器；空串依次尝试 `DSH_ASSISTANT_PYTHON`、`python3`、`python` |
| `private.cosyVoice.address` | `''` | 私有 CosyVoice 的主机名或 IP |
| `private.cosyVoice.port` | `50000` | 私有 CosyVoice 端口 |
| `private.asr.address` | `''` | 私有 FunASR 的主机名或 IP |
| `private.asr.port` | `50000` | 私有 FunASR 端口（FunASR 常用 `10095`，插件不会替你改） |
| `private.asr.protocol` | `http` | `http` 读 `/openapi.json`；`ws` 只验证端口上有 WebSocket 在听 |
| `private.voice` | `''` | 私有部署的音色；空串交给 Agent 判断 |

改法（profile 层覆盖 bundle 默认值）：

```yaml
- id: assistant
  config:
    dataDir: '/absolute/path'
    provider: aliyun
    aliyun:
      apiKey: sk-xxxxxxxxxxxxxxxx
      ttsModel: cosyvoice-v2
      asrModel: paraformer-realtime-v2
      voice: longxiaochun
```

设置页里的「保存」只把这些字段写进 `assistant_meta`（覆盖上面的默认值），
不会改宿主的 `cordis.yml`；密钥值本身无论哪种方式都不会落盘。

## 开发

```bash
pnpm install
pnpm run verify     # typecheck → lint → build → test
```

在本机 Host 里跑起来（profile 状态落在 `.devhome/`，已被 gitignore）：

```bash
export DSH_HOME=$PWD/.devhome
dsh --profile dev --from-default-profile web --dump-config > /dev/null
dsh plugin --profile dev add .
dsh --profile dev --port 3091 --no-open
```

改完代码要 `pnpm run build` 并**重启**这个进程，刷新页面才算验证过。完整约束见 `AGENTS.md`，
发版流程见 `RELEASE.md`。

## 已知边界

- 设置页的运行时事实只读；角色与选择保存在本机数据库里，但没有对话历史持久化。
- 首次启动会写入三个示例角色（小夏 / 阿蓝 / 老周），可以直接删掉或改成自己的。
- 识别与合成依赖本机 Python + dashscope（阿里云）或可用的本地服务；没有可用音色的角色
  只能收到文字回复。
- 「只读」不是隔离：助手档只是不挂写入与命令工具，读文件、读会话本身没有硬边界。
- 权限只管助手自己的对话：普通对话、子代理与其它插件不受这一页影响。
- 只支持 Web 端；`dsh.client.platform` 固定 `web`。
- 结构版本与插件版本都只向前，没有降级路径（这是刻意的）。
- 库版本更高时插件不写任何东西，所以「记录的版本」会停在旧值。

## License

MIT
