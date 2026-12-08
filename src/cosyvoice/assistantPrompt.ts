/**
 * 提示词装配：把「当前配置 + 三盏灯 + 环境事实」写成交接给标准模式 Agent 的
 * 一段话。
 *
 * 这段话是产品内容而不是界面文案（R26 约束的是界面标签），所以直接写中文；
 * 但它必须如实表达详设 §7 里那些「做不到的事」，否则 Agent 会替用户装不该装
 * 的东西（AC13 / AC14 / AC15 / AC16）。
 *
 * @module
 */
import { BEIJING_GATEWAY, describeGateway, normalizeBaseUrl, providerLabel } from './draft.ts'
import type { ProbeCode, ServiceConfigDraft, ServiceId, ServiceStatusSnapshot } from './types.ts'

/** 提示词需要的外部事实。 */
export interface PromptFacts {
  readonly draft: ServiceConfigDraft
  readonly snapshot: ServiceStatusSnapshot
  readonly platform: string
  readonly arch: string
}

/** 三盏灯的中文名。 */
const SERVICE_LABELS: Record<ServiceId, string> = {
  synthesis: '语音合成',
  asr: '语音识别',
  timbre: '音色管理',
}

/** 红灯光的中文解释；与界面文案同源，但这里是给 Agent 读的。 */
const CODE_LABELS: Record<ProbeCode, string> = {
  'not-configured': '还没填必填项',
  'not-checked': '配置改过但还没检查',
  'missing-credential': '环境变量里没有 API Key',
  'missing-runtime': '本机 Python 环境没准备好',
  'bridge-error': 'Python 桥接没有返回结果',
  unreachable: '端口连不上',
  dns: '域名解析失败',
  timeout: '请求超时',
  'wrong-service': '端口上跑的不是预期的服务',
  unauthorized: '鉴权失败或权限不足',
  'region-unsupported': '该模型不在所选地域提供',
  'server-error': '服务端返回错误',
}

function lightLine(id: ServiceId, snapshot: ServiceStatusSnapshot): string {
  const probe = snapshot.services[id]
  if (probe.state === 'green') return `- ${SERVICE_LABELS[id]}：通过`
  const code = probe.code ?? 'server-error'
  return `- ${SERVICE_LABELS[id]}：未通过（${code} ${CODE_LABELS[code]}）${probe.detail === '' ? '' : `；细节：${probe.detail}`}`
}

function topModels(snapshot: ServiceStatusSnapshot, kind: 'tts' | 'asr'): string {
  const ids = snapshot.models
    .filter((model) => model.kind === kind)
    .slice(0, 10)
    .map((model) => model.id)
  return ids.length === 0 ? '（当前没有取到候选模型）' : ids.join('、')
}

function topVoices(snapshot: ServiceStatusSnapshot): string {
  const ids = snapshot.voices.slice(0, 10).map((voice) => voice.id)
  return ids.length === 0 ? '（当前没有取到候选音色）' : ids.join('、')
}

function header(facts: PromptFacts): string {
  const { draft, snapshot, platform, arch } = facts
  const gateway =
    draft.provider === 'aliyun'
      ? normalizeBaseUrl(draft.aliyun.baseUrl) || `https://${BEIJING_GATEWAY}/api/v1（北京默认）`
      : describeGateway(draft)
  return [
    `我在用 DSH 的「Cosy Voice」面板接入语音服务，现在需要你接手把这条链路跑通。`,
    '',
    '## 现状',
    `- 接入方式：${providerLabel(draft.provider)}`,
    `- 目标地址：${gateway}`,
    `- 检查时间：${snapshot.checkedAt ?? '从未检查'}`,
    `- 运行平台：${platform} / ${arch}`,
    ...(['synthesis', 'timbre', 'asr'] as const).map((id) => lightLine(id, snapshot)),
  ].join('\n')
}

function aliyunBody(facts: PromptFacts): string {
  const { draft, snapshot } = facts
  const runtime = snapshot.runtime
  return [
    '',
    '## 阿里云链路的事实',
    `- 网关（只影响 HTTP）：${normalizeBaseUrl(draft.aliyun.baseUrl) || `https://${BEIJING_GATEWAY}/api/v1（北京默认）`}`,
    `- 业务空间 ID：${draft.aliyun.workspaceId === '' ? '（默认空间）' : draft.aliyun.workspaceId}`,
    `- API Key：${draft.aliyun.apiKey.trim() === '' ? '还没填' : '已保存在本机（不写进提示词、不写进任何文件）'}；需要真实调用时请向用户索取，或让用户自己 export DASHSCOPE_API_KEY=…。`,
    `- 合成模型：${draft.aliyun.ttsModel}`,
    `- 识别模型：${draft.aliyun.asrModel}`,
    `- 音色：${draft.aliyun.voice}`,
    `- 本机 Python：${runtime?.pythonVersion ?? '未知'}，dashscope：${runtime?.dashscopeVersion ?? '未知'}`,
    `- 可见的合成/识别候选模型：${topModels(snapshot, 'tts')} / ${topModels(snapshot, 'asr')}`,
    `- 可见的复刻音色：${topVoices(snapshot)}`,
    '',
    '## 这条链路的硬约束',
    '- 只用 Python + dashscope SDK 调百炼；不要装 CosyVoice、FunASR、SenseVoice 本体或模型权重，也不要改用 Node SDK 或手写 WebSocket。',
    '- Python 需要 3.10 或更高；缺 dashscope 时用 `pip install -U dashscope`。',
    '- 初始化：`Client(api_key=<用户提供的 Key>, base_url=..., workspace=...)`；base_url 必须带 `/api/v1`。',
    '- base_url 只影响 HTTP；走 WebSocket 的接口要另外设 `dashscope.base_websocket_base_url` 或显式传 `ws_url`。',
    '- `models.list(page_no=1, page_size=100)`、`audio.voices.list(page_index=…)`、`audio.voices.create/get`、`tts.synthesize`、`asr.recognize_file` 都用 SDK 现成方法；鉴权错误读 `APIStatusError.status_code`。',
    '- 合成模型和音色必须属于同一套：复刻音色的 `target_model` 要与合成模型一致；模型名只从上面可见列表里挑。',
    '- 默认网关是北京 cn-beijing；`region` 参数只有固定的 6 个枚举值，不要自己造。',
    '- 如果只有「音色管理」这盏灯是 unauthorized，通常是 RAM 里缺少音色复刻相关权限，不是 Key 错。',
    '- 不要修改用户仓库里的文件；只在临时目录里写脚本。',
  ].join('\n')
}

function privateBody(facts: PromptFacts): string {
  const { draft } = facts
  const cosy = draft.private.cosyVoice
  const asr = draft.private.asr
  return [
    '',
    '## 私有部署链路的事实',
    `- Cosy Voice：${cosy.address === '' ? '未填写' : `${cosy.address}:${cosy.port}`}`,
    `- 识别服务：${asr.address === '' ? '未填写' : `${asr.address}:${asr.port}（${asr.protocol.toUpperCase()}）`}`,
    `- 音色：${draft.private.voice === '' ? '（留空，由你根据服务端 model_dir 判断）' : draft.private.voice}`,
    '',
    '## 这条链路的硬约束',
    '- 先评估这台机器的硬件（显存 / 内存 / 磁盘）。**不够就先说「不要在本地装」，建议改为配置一台远程服务**，不要开始下载或安装。',
    '- 安装路径必须先由我给出；拿到路径之前不要建目录、不要下载权重。',
    '- 没有 SDK、也没有健康检查接口：用 `curl http://<host>:<port>/openapi.json` 看路径，再用 `/inference_sft`、`/inference_zero_shot`、`/inference_cross_lingual`、`/api/v1/asr` 这些推理接口实测。',
    '- 面板里的绿灯只证明「端口在听」，不证明模型真的能跑；合成、识别、音色三条真实调用都必须成功，缺一条就继续修。',
    '- 除了安装路径，其余步骤你可以直接做；但不要修改用户仓库里的文件。',
  ].join('\n')
}

/**
 * 生成交接给 Agent 的提示词。
 *
 * 分类（体检 / 起服务 / 装环境 / 排错）由三盏灯的组合决定，写进最后一段，
 * 让 Agent 一上来就知道该做哪类事（AC13）。
 */
export function buildAssistantPrompt(facts: PromptFacts): string {
  const { draft, snapshot } = facts
  const reds = (['synthesis', 'timbre', 'asr'] as const).filter(
    (id) => snapshot.services[id].state === 'red',
  )
  const codes = new Set(reds.map((id) => snapshot.services[id].code))
  const installish =
    codes.has('missing-runtime') || codes.has('missing-credential') || codes.has('not-configured')
  const startish = codes.has('unreachable') || codes.has('dns') || codes.has('timeout')
  const classification =
    reds.length === 0
      ? '体检'
      : installish
        ? '装环境'
        : startish
          ? '起服务'
          : '排错'

  const scenes: Record<string, string[]> = {
    体检: [
      '- 三盏灯都是绿的：请用一次真实的合成、一次真实的识别、一次音色查询确认它们真的能用；',
      '- 然后告诉我推荐的最短演示命令，以及每次调用的字符数 / 音频秒数，方便我估算用量。',
    ],
    '装环境': [
      '- 先判断缺的是 Python、dashscope 还是环境变量，只补缺的那一项；',
      '- 装完以后请回到本面板点「测试」，以面板的结论为准；',
      '- 如果本机装不了，直接告诉我应该改成哪种方案，不要硬装。',
    ],
    '起服务': [
      '- 先确认目标端口上到底是什么进程（是否在听、是否是预期的服务）；',
      '- 再看 `/openapi.json` 的路径清单是否包含所需接口；',
      '- 起完服务之后请回到本面板点「测试」，以面板的结论为准。',
    ],
    排错: [
      '- 按红灯的先后顺序逐个定位，先解决鉴权与地域问题，再看服务端错误；',
      '- 每修一处就回面板点「测试」确认，不要一次改很多地方；',
      '- `wrong-service` 通常意味着端口被别的程序占用，先确认进程身份。',
    ],
  }

  return [
    header(facts),
    draft.provider === 'aliyun' ? aliyunBody(facts) : privateBody(facts),
    '',
    `## 这一轮要你做的事（${classification}）`,
    ...(scenes[classification] ?? []),
    '',
    '## 交付要求',
    '- 报告里写清：改了哪里、用了什么命令、每一步的结论；',
    '- 不要把 API Key 写进任何文件、日志或提交；',
    '- 面板只负责检查连通性与鉴权，模型是否已开通、配额是否足够由你核对；',
    '- 你不需要新建对话面板，直接把结论回给我即可。',
  ].join('\n')
}
