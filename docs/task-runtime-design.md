# 任务运行时设计（v1）

状态：**设计已确认，尚未实现**。本文是实现的唯一依据；与旧文档冲突时以本文为准。

这是一次**破坏性更新**：`docs/voice-session-design.md` 的非目标（「不持久化对话」「不新增数据库表」）
正式作废，风险清单第 6 条（R19 破例）随之删除。语音会话仍然是它描述的那个状态机，
但"对话只在内存里"这个前提不再成立。

---

## 1. 目标

把插件的通讯拆成三块互相异步的部分：

| 块 | 职责 | 形态 |
| --- | --- | --- |
| 对话 | 实时响应用户、可被打断、可连续接受新想法 | 现有 `AssistantRuntime` + `turn.start/poll/cancel` |
| 派活与执行 | 把确定下来的复杂任务交给子 Agent，前端不阻塞 | 新 task service + `ctx.subagents.startActivation` |
| 账本 | 任务状态、结果、关注项；UI 的唯一状态源 | SQLite `assistant_tasks` |

三块的耦合只有一处：**账本**。对话与执行之间不直接调用，都通过任务行交汇。

---

## 2. 非目标

- 不做跨进程 actor / 独立 worker 进程。跨进程会把取消、恢复、权限全部变成分布式问题，收益为零。
- 不复用 `ctx.agentTeams`。它是 agent 之间的协作黑板（绑定 Team 根会话、需要开 Team 模式），
  不是给用户看的账本。
- 不做向量记忆、事实库。历史检索复用宿主 `sessionQuery`。
- 不做全量会话监听（任何会话的任何 turn 结束都通知）。
- 不新增服务端推送通道。`@Remote({ mode: 'stream' })` 存在，但任务列表用轮询足够，
  引入流就要处理重连、断点、乱序与快照合并，复杂度不划算。
- 不承诺宿主进程重启后任务继续执行（见 §9）。

---

## 3. 数据模型

### 3.1 表 `assistant_tasks`

一表两用，`kind` 区分来源：`dispatch`（派活）与 `watch`（关注会话）。
UI 上是同一个列表，同一套"完成未确认"展示。

```
id              TEXT PK        -- 任务 id
kind            TEXT NOT NULL  -- 'dispatch' 派活 | 'watch' 关注会话
title           TEXT NOT NULL  -- 卡片标题，来自派活时的 title
intent          TEXT NOT NULL  -- 用户原话/任务简报，给人看
prompt          TEXT           -- 真正发给子 Agent 的提示词；重试时复用
cwd             TEXT           -- 任务工作目录
status          TEXT NOT NULL  -- queued|running|succeeded|failed|cancelled
session_id      TEXT           -- 子会话 id（dispatch）/ 被关注的会话 id（watch）
conversation_id TEXT           -- 派活的那段对话
parent_task_id  TEXT           -- 重试来源
superseded_by   TEXT           -- 被哪条新任务取代
summary         TEXT           -- 一句话结论（播报用）
error_code      TEXT
error_detail    TEXT
revision        INTEGER NOT NULL DEFAULT 0 -- CAS
watch_baseline  INTEGER        -- watch 建立时的最后 turn 序号
created_at      INTEGER NOT NULL
updated_at      INTEGER NOT NULL
started_at      INTEGER
finished_at     INTEGER
acknowledged_at INTEGER        -- 用户确认时间；NULL = 未确认
```

索引：`(status, updated_at)`、`(session_id)`、`(kind, created_at)`。

约定：

- `acknowledged_at` **不是状态机状态**。绿色 = `status='succeeded' AND acknowledged_at IS NULL`。
- `revision` 每次写都 +1；所有更新走 CAS（`WHERE id=? AND revision=?`），复用 `agentTeams` 的思路。
- 时间戳统一用毫秒整数，和现有 `assistant_*` 表一致。

### 3.2 迁移

- 新迁移 **v7**，只追加；`TARGET_SCHEMA_VERSION` 抬到 7。旧迁移函数一个字符都不改（R12）。
- 列注释写在 `CREATE TABLE` 语句内部，并同步进 `SCHEMA_COMMENTS`；`test/store.test.ts` 的双向校验必须绿（R14）。
- 多语句写入包 `withTransaction`（R15）。

---

## 4. 状态机

```
queued ──→ running ──→ succeeded
   │          │     └→ failed
   │          └──────→ cancelled
   └──────────────────→ cancelled
failed ──→ 新建一行（parent_task_id 指回）──→ queued
```

合法迁移只有上表这些；**终态不可变**，重试必须新建行。
理由：终态可变会让"语音已经念过完成"和"卡片又变回进行中"同时成立。

`watch` 行的语义：

- 建立时 `status='queued'`，`watch_baseline` 记录该会话当前最后 turn 序号；
- 观察到 baseline 之后的 `turn/start` → `running`；
- 观察到该会话真正空闲（`turn/end` 之后 agent 无活跃 turn 且 inbox 为空）→ `succeeded`，等确认；
- 用户取消关注 → `cancelled`，不计入已确认。

---

## 5. 派活链路

```
主 Agent ──调用──> assistant_task_dispatch({title,intent,prompt,cwd?})
                        │
                        ├─ 写 queued 行（revision=0）
                        ├─ 并发门：running < concurrency ? 立即 : 排队
                        ├─ ctx.subagents.startActivation({provider:'spawn',label:title,prompt,parent,delivery:'caller'})
                        ├─ 回填 session_id，status=running，started_at
                        └─ 立刻返回 {taskId,status}
                        ⋮
                  后台 await activation.result
                        ├─ completed → succeeded + summary
                        ├─ aborted   → cancelled
                        └─ error|max-tokens|refusal → failed + error_code
                        ⋮
                  写回结果；面板开着→语音播报；同时向主会话追加一条可回放消息（R19）
```

要点：

- 工具**立刻返回**，主 Agent 可以马上继续和用户说话；不要 `await` 到任务完成。
- 并发门在写行之后、派活之前判断，排队中的任务由完成回调触发补位。
- `summary` 由子 Agent 的结构化输出提供；播报文案用模板拼（标题 + 结果 + 一句要点，≤ 约 40 字），
  **不再过一次模型**。
- 结果回写与播报是两件事：消息进主会话（可回放），语音只是通道。

---

## 6. 权限与沙箱

已定：**子 Agent 遵循它自己原有的权限，不继承父会话当前档位，不审批，也不做只读收窄。**

因此：

- 派活时显式 `permissionPresets.set(childSession, <部署默认档>)` 与 `approval.setPolicy(child, 'never')`；
  `dsh-base` 的默认是 `sandbox: workspace-write`（`DSH_PERMISSION_MODE` 可覆盖）、`approval: ask`。
  不显式设 `never`，子 Agent 会在第一个审批点挂死到超时——后台没有人在看。
- `src/permissions/gate.ts` **不扩展**到子 Agent。它继续只管插件自己的托管会话。
- 后果（已向用户确认并接受）：子 Agent 拿到 preset 的全套工具，在 workspace 内可以改文件、跑命令、
  且永远不弹审批。一句话派活就等于授权一次无确认的后台执行。
- 超出沙箱的操作（出 workspace、要网络）在 `never` 下直接失败，任务以"没有这个权限"收场——
  这是设计意图，不是缺陷。

---

## 7. 关注会话

- 复用现有 `assistant_workspaces` / `assistant_sessions` 的列表能力（`src/tools/runtime-tools.ts`）。
- 新增工具 `assistant_task_watch({sessionId})`，写一条 `kind='watch'` 行。
- 判定"正在执行"**不能**用 `SessionRecord.live`：那表示会话还活在宿主进程里，闲着的活会话也是 `true`。
  需要 agent 的真实状态（`ctx.agents.get(id)?.status === 'running'`）或 `observeSession` 投影。
- 通知粒度：一次 busy 周期只通知一次，不是每个 `turn/end`。

---

## 8. UI 与播报

- 面板开着：任务完成即语音播报（模板文本），**同时**更新卡片。
- 面板关着：不播报；重开面板，未确认的完成项标绿，用户确认后消失。
- 卡片同时显示：进行中、排队中（"前面还有 N 个"）、失败原因、被取代关系（"被 #123 取代"）。
- 侧栏可选显示未确认数量；不做系统级通知（Web Notification）在 v1 范围外。
- 控件一律先查 `@deepseek-ai/dsh-client-ui-primitives`，只用 `--dsw-alias-*` token，
  浅色/深色两套都要实际打开看过（R24）。

---

## 9. 失败与恢复

| 场景 | 表现 | 处理 |
| --- | --- | --- |
| 子 Agent 报错 / 超 token / 拒答 | `failed` + `error_code` | 卡片显示原因，可重试（新建行） |
| 用户取消 | `cancelled` | `ctx.subagents.interrupt(sessionId,{kind:'user'})` |
| 语音打断（barge-in） | 不影响任务 | 只打断对话轮次 |
| 关面板 / 关标签页 | 不影响任务 | 重开后从账本恢复展示 |
| 宿主重启 / 插件升级 | 子 Agent 的 activation 随进程消失 | 启动对账：`running` 且找不到活会话的行 → `failed`，`error_code='HOST_RESTARTED'` |

最后一行是硬要求：账本不能出现永远 `running` 的僵尸行。对账放在插件启动路径里，
与结构版本、插件版本对账并列（R13 同一处汇报）。

---

## 10. 并发与成本

- `Config` 新增 `tasks.concurrency`，默认 **2**，并 clamp 到宿主的 `maxActiveSubagents`（当前 8）。
- 超限不拒绝，进 `queued`，卡片显示排队位置。
- `maxDepth = 1`：子 Agent 不能再派生，别指望它自己拆活。

---

## 11. Remote 契约

只改 `src/remote/contract.ts`，客户端签名跟 `src/client/remote.ts`（R20）：

| 方法 | 用途 |
| --- | --- |
| `tasks.list` | 分页列任务（含 watch 行），带筛选（状态/未确认） |
| `tasks.poll` | 轻量增量：`updated_since` + 当前未确认数 |
| `tasks.cancel` | 取消 running/queued |
| `tasks.retry` | 以旧行新建一次 |
| `tasks.ack` | 确认，写 `acknowledged_at` |
| `watches.add` / `watches.remove` | 关注/取消关注某个会话 |

参数与返回值必须是纯 JSON。

---

## 12. 落地顺序

1. **v7 迁移 + `assistant_tasks` 仓储层 + 启动对账**（无 UI，测试覆盖 `initialized/unchanged/upgraded/ahead` 与僵尸行回收）。
2. **task service + `assistant_task_dispatch` 工具**（可只读跑通一个"查代码并出报告"的任务）。
3. **Remote 六个方法 + 面板任务列表**（绿点、确认、取消、重试、排队位置）。
4. **播报接入**（模板拼文本 → 现有 TTS 通道）。
5. **watch 工具 + 关注列表**。
6. **文档收尾**：改 `docs/voice-session-design.md` 的非目标与风险清单；修 `README.md` /
   `README.en.md` 四处陈旧声明（"没有注册工具"、"schema v3"、"三张表"、"不建对话面板"）；
   补 `AGENTS.md` §3 目录树；新增配置项按 R9 同步四处。

---

## 13. 待验证（实现前必须用真实 Host 验一次）

- `ctx.subagents.sendMessage` 投递到子会话的时机：插进当前轮，还是排到下一轮。Q13 的"主 Agent 判断
  steer 还是取消重来"依赖它。
- `ctx.agents.get(childId).status` 在子会话上的可用性，以及它能否作为"正在执行"的依据。
- spawn 子会话的 cwd 与 `sandbox-policy` 的 `workspaceRoot`（= dsh 进程 cwd）是否一致；
  不一致时跨工作区派活会被沙箱挡在 cwd 里。
- 子 Agent 结构化输出的实际形状（`SubagentResult.structured`），以及它能否稳定承载 `summary`。

---

## 14. 决定记录

| # | 决定 | 理由 |
| --- | --- | --- |
| 1 | 工作边界跟随子 Agent 自身权限，不做只读收窄 | 用户确认：原来有什么就是什么 |
| 2 | 打断承诺限于 barge-in / 切页 / 关标签页 | 宿主进程重启会让 activation 消失，那是另一层问题 |
| 3 | 一个宿主进程三个模块，SQLite 为唯一状态源 | 跨进程收益为零 |
| 4 | 自建 `assistant_tasks`，不用 `agentTeams` | 账本 ≠ 协作黑板 |
| 5 | 主 Agent 决定派活，走插件工具 | UI 状态来自运行时事实，不是模型自述 |
| 6 | 记忆 = 任务账本 + 对话落库，检索复用 `sessionQuery` | 先让 a+c 被用起来 |
| 7 | 子 Agent 固定部署默认权限 + 不审批 | 无人值守时审批 = 死锁 |
| 8 | 关注单位 = 宿主会话，通知 = 一次空闲边沿 | 全量监听是噪音灾难 |
| 9 | 面板关不播报，靠列表兜底 | 浏览器关了就没有播放器，别造假承诺 |
| 10 | 播报只念一句话，详情在卡片 | TTS 上限 + 用户注意力 |
| 11 | 终态不可变，重试新建行 | 防止"已完成"与"进行中"同时成立 |
| 12 | 改主意交给主 Agent 判断，护栏在工具层 | 模型判断可错，但必须留下 `superseded_by` |
| 13 | 并发默认 2，可配置，clamp 到宿主上限 | 8 是安全上限，不是产品体验 |
