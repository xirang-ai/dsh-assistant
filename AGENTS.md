# AGENTS.md — dsh-assistant 开发约束

本文件是本仓库的**唯一开发约束入口**。动手前先读完「快速命令」「硬规则」「发布前检查」三节；
新增功能时先找一条既有规则，别另起一套。

权威顺序：**官方文档 > 本文件 > 历史代码**。两者冲突时停下来问，不要猜。

- 官方文档：`dsh` 安装目录下的 `docs/`（`tool.md`、`config.md`、`publish.md`、`events.md`、`service.md`、`slots.md`、`packages/client/AGENTS.md`），以及 `dsh --help` / `dsh plugin --help`。
- 官方 UI 控件：`node_modules/@deepseek-ai/dsh-client-ui-primitives/README.zh.md`（「组件目录」一节，
  每个控件的尺寸、token 与主题行为都在里面）。UI 需求先查这里，再决定要不要自己写。
- 本项目是从 `dsh-db-qa` 与 `teamflow` 两个成品插件复制骨架而来，规则取舍见文末「溯源」。

---

## 1. 定位

`@xirang-ai/dsh-assistant`（息壤助手）是一个 DSH bundle 插件：一半是宿主侧（Node ESM），
一半是 Web 侧（浏览器模块）。插件拥有自己的元数据库、自己的配置、自己的侧栏面板。

- bundle 名 = 浏览器模块 id = **包名** `@xirang-ai/dsh-assistant`
- patch 行 id = 服务键 = `assistant`
- 工具前缀 = `assistant_`
- 数据目录 = `$DSH_HOME/xirang-ai/dsh-assistant`
- 基准 DSH 版本 = `0.2.2-rc.5`

不是本项目的职责：不代替宿主做会话存储、不接管模型调用、不改宿主的 `cordis.yml`、不写用户工作区。

---

## 2. 快速命令

```bash
pnpm install
pnpm run verify            # typecheck → lint → build → test，提交前必须全绿
```

真实 Host 冒烟（每次都从头来，profile 状态在 `.devhome/`，已被 gitignore）：

```bash
export DSH_HOME=$PWD/.devhome
dsh --profile dev --from-default-profile web --dump-config > /dev/null   # 首次：造 profile
dsh plugin --profile dev add .                                          # 把当前目录装进 profile
dsh --profile dev --port 3091 --no-open                                  # 起 Host，看日志与 token URL
```

- `dsh --profile <p>` 后面**不要**再写 app 名，会报 `too many arguments`。
- 每次 `dsh plugin` 增删都会重写 `cordis.yml`，手改该文件不算数。
- 改完代码必须 `pnpm run build` 后**重启** 3091 进程，再刷新页面；不重启等于没改。

单元测试单跑：

```bash
node --test "test/store.test.ts"
```

---

## 3. 目录结构

```
src/
  index.ts              插件入口：name / inject / apply，只做装配
  config.ts             Config 接口 + Schemastery schema
  errors.ts             AssistantError、错误码、路径与密钥脱敏
  i18n.ts               宿主侧翻译（与 locale/*.json 同一份字典）
  version.ts            运行时读 package.json 取版本
  store/
    paths.ts            数据目录解析与创建（mode 0o700）
    db.ts               打开数据库 + 结构/插件版本双对账
    schema.ts           DDL、中文列注释、MIGRATIONS、TARGET_SCHEMA_VERSION
    transaction.ts      withTransaction（BEGIN IMMEDIATE / ROLLBACK）
    versions.ts         semver 解析与比较
    upgrades.ts         插件版本升级步骤表（只追加）
  remote/
    contract.ts         descriptor 表 + manifest + 纯 JSON 类型
    service.ts          TypertRemoteService 实现
  client/
    index.tsx           浏览器入口：locale / main / sidebar.panellist / remote
    context.ts          客户端上下文契约（纯 props）
    remote.ts           信封拆包 + Remote 方法签名
    page.tsx            主面板组件
    icon.tsx            侧栏图标
    styles.ts           样式字符串（只用宿主 token）
    globals.d.ts        构建期注入的 __ASSISTANT_VERSION__
locale/{en,zh}.json     双语字典，键集必须一致
test/                   node:test，直接跑 .ts
scripts/build.mjs       tsc（宿主）+ esbuild（浏览器）双构建链
cordis.patch.yml        bundle 默认行与默认配置
```

---

## 4. 硬规则

标「必须」的条目违反即打回；标「应当」的可以论证后偏离，但要在 PR 说明里写清理由。

### 4.1 入口与生命周期

**R1 入口只导出 `name` / `inject` / `apply` / `Config`，模块顶层不做任何有副作用的事。**
`src/index.ts` 被 import 时不能建目录、读文件、连数据库、注册监听。

**R2 一切副作用进 `ctx.effect`，并在返回的 disposer 里按相反顺序清理。**
有先后顺序要求的清理必须写在**同一个** disposer 里串行执行——多个 disposer 之间没有顺序保证。

**R3 服务必须 `ctx.provide` 在插件自己的上下文上。** Gateway 从描述表所属上下文解析实现，
挂到 `ctx.root` 上会导致面板拿到 404。

**R4 `inject` 必须与实现一致。** 可选能力（如 `typert`）不进静态 `inject`，用
`ctx.inject(['typert'], (c) => …)` 探测后按需注册；静态 `inject` 里声明了却不用，等于给插件加了一道假门禁。

**R5 用 `ctx.logger('assistant')`，不要 `console.*`。** 日志第一段带插件名，便于 `dsh` 归并。

### 4.2 配置

**R6 可调项一律进 `Config`，不读 `process.env`。** 空串表示「跟随宿主默认」。

**R7 写法固定**：`export interface Config { … }` + `export const Config: Schema<Config> = Schema.object({…})`，
每项都有 `.default()` 与 `.description()`（英文，写给 `dsh config` 的文档用）。

**R8 配置错误在加载期大声失败。** `dataDir` 指向一个普通文件、路径含 NUL 字节这类情况直接抛错，
不要静默回退到默认目录——用户会以为数据写进去了。

**R9 配置项改动要同步四处**：`src/config.ts`、`cordis.patch.yml` 的默认块、`README.md` 配置表、
`README.en.md` 配置表。

### 4.3 数据

**R10 元数据只写 `$DSH_HOME/xirang-ai/dsh-assistant`（或 `dataDir`），不写用户工作区。**

**R11 每个连接固定四条 PRAGMA**：`journal_mode = WAL`、`synchronous = NORMAL`、
`foreign_keys = ON`、`busy_timeout = 5000`。走 `configure()`，不要各处自己写。

**R12 结构迁移只追加。** 已发布的迁移函数不得修改；新变更写新的 `Migration` 条目并抬高
`TARGET_SCHEMA_VERSION`。库版本高于本构建时：`writable = false` + 告警，**绝不降级**。

**R13 插件版本对账**（与结构版本是两条独立的账）：`assistant_meta.plugin_version` 记录上次运行版本。
相等 → `unchanged`；存储更低 → 在**同一个事务**里跑 `(from, to]` 的 `PLUGIN_UPGRADES` 并写新版本；
存储更高 → `downgraded`，只告警不写、不跑升级。

**R14 一表一列一行中文 `--` 注释，且必须写在 `CREATE TABLE` 语句内部**——只有在语句里的注释才会被
`sqlite_master.sql` 保留。同一份说明同时登记进 `SCHEMA_COMMENTS`；测试用 `sqlite_master` +
`PRAGMA table_info` 双向校验，漏一个就红。

**R15 多语句写入包 `withTransaction`。** 迁移、升级、批量写都必须；单条 upsert 可以不包。

**R16 测试要覆盖启动四条路径**：`initialized`、`unchanged`、`upgraded`、`ahead`；
外加「外来结构 → `rebuilt`」与「配置指向文件 → 抛错」。测试只许用 `mkdtemp` 临时目录，
**绝不允许**读写真实 `$DSH_HOME`。

### 4.4 工具与 Remote

**R17 工具用 `defineTool` 注册**，必须给 `parameters` 与 `output.schema`；
`execute` 返回**一个可 JSON 序列化的值**，不要返回 content blocks，不要把错误塞进返回值——
业务失败抛 `Error`，框架负责翻成模型可见的失败。

**R18 长输出必须截断并分页**，并在返回值里说明被截断了多少。模型上下文比磁盘贵得多。

**R19 模型可见即可回放。** 凡是被写进模型上下文的内容，必须能从磁盘重新渲染出来；
只存在内存里的中间态不许进模型上下文。

**R20 Remote 方法只传纯 JSON。** 契约写在 `src/remote/contract.ts`，一个方法一条 descriptor；
参数与结果类型必须能 `JSON.stringify`。加方法只改这一处，客户端签名跟着改 `src/client/remote.ts`。

**R21 密钥不落盘、不进日志。** 必须存引用（环境变量名）而不是值；出境前一律过
`redactSecrets()`；路径过 `toDisplayPath()`。

### 4.5 客户端与 UI

**R22 客户端组件是纯 props。** 不 import 宿主实现、不直接开数据库、不在渲染期发请求以外的副作用。
数据从 `inject()` 给的 loader 拿。

**R23 侧栏入口与 `main` 面板必须成对注册。** 两者共用同一个 id（`assistant.workbench`）；
只注册 `main` 会在点击侧栏时抛 `layout.selectPanel: main panel "<id>" is not registered`。

**R24 界面必须长在官方基础组件之上、两个主题都成立；美化是在这两条之上才能谈的事。**
顺序是固定的：先复用官方控件 → 再保证浅色与深色两套主题 → 最后才谈好不好看。
前两步没做到，界面再有设计感也不算完成。

**R24.1 先查官方控件，再考虑自己写。**
Web 侧唯一的共享控件库是 `@deepseek-ai/dsh-client-ui-primitives`：`Button`、`Input`、`Switch`、
`Checkbox`、`SegmentedControl`、`SegmentedTabs`、`Pill`、`Tag`、`StateDot`、`DisclosureRow`、
`AnimatedRows`、`TextShimmer`、`Tooltip`、`Toast`、`Modal`、`Menu`、`HoverCard`、`PathLabel`、
`MarkdownText`、`CodeBlock`、`TerminalBlock`、`SettingsForm` 等（完整清单见该包
`README.zh.md` 的「组件目录」，写控件前先查那张表）。

- 插件之间不能互相 import 组件，所以这个包是控件**唯一**可以共享的地方：合适的直接复用，
  **不复制一份自己的**。
- 有意的视觉差异做成 `variant` / `tone` / `className` 这类 prop，或在本包里包一层，
  **不要另起一个平行控件**。
- 需求确实特殊（本插件独有的版式）时可以在自己包里写组件；但不能复制上面已有的控件——
  当第二个包也需要同一个控件时，它应该进 primitives。
- 引入方式固定：`import { Button } from '@deepseek-ai/dsh-client-ui-primitives'`，
  构建时保持 external（R25），不要自己打包一份。

**R24.2 两个官方主题（浅色 / 深色）都必须成立。**

- 颜色、描边、背景、阴影一律取自 `var(--dsw-alias-*)`；主题切换由宿主完成，token 会换成另一套值，
  **业务代码不判断、不记忆、不覆盖主题**。只有必须区分主题的极少数场景（例如给原生控件定
  `color-scheme`）才读 `body[data-ds-dark-theme]`，不要自己发明属性。
- 禁止写死十六进制/RGB 颜色、禁止「白底黑字」这类隐含假设、禁止用 `!important` 改官方控件。
- 两套外观都要**实际打开看过**：浅色一遍、深色一遍；切换后不能出现看不见的文字、错位、双边框、
  刺眼的高饱和色块。
- 状态色只表达语义（成功 / 警告 / 错误），不当装饰色用。

**R24.3 在合规之上做设计美化。**

- 版式靠间距与层级，不靠加框加阴影：一致的 4/8 间距节奏、同类元素同一栅格、长文本可换行不撑破布局。
- 字号字重有节奏：标题 15/600、正文 13/400、辅助说明 12/400、区块小标题 12/600 + `letter-spacing`；
  数字用 `font-variant-numeric: tabular-nums` 对齐。
- 必须同时有加载态、空态、错误态、禁用态，并且都用文字说清状态与原因——不能只靠颜色区分。
- 动效尊重「减少动态效果」偏好，优先用 primitives 自带的 `AnimatedRows` / `TextShimmer`，
  不要自己写 `transition` 满天飞。
- 不引入 CSS 框架、不加载外部字体、不写全局选择器；样式只作用于本包类名前缀（`assistant-`）下的节点。

**R25 浏览器侧不许 `require()` 宿主实现包。** 除 `react` / `react-dom` / `react/jsx-runtime` /
`@deepseek-ai/dsh-client-ui-primitives`（由 Web shell 预置）之外的依赖必须打进来。

### 4.6 文案

**R26 文案一律走字典，不写死中英文串。** `locale/en.json` 与 `locale/zh.json` 键集必须一致；
英文用句子式大小写（Sentence case），中文用全角标点。

**R27 错误码是契约。** `AssistantErrorCode` 的每个成员必须有 `assistant.error.<CODE>` 译文；
新增码 = 改类型 + 改两本字典 + 跑 `pnpm test`（`test/locale.test.ts` 会拦）。

**R28 模板占位符用 `{name}`**，替换逻辑在 `src/i18n.ts`；不要在调用点自己拼字符串。

### 4.7 构建与发布

**R29 双构建链**：宿主半边 `tsc`（`tsconfig.build.json`，产物带 `.d.ts`），浏览器半边 esbuild
bundle 成 `window.__ModuleLoader__.load({ id, factory })`。产物只进 `lib/`。

**R30 `lib/client.js` 的第一行必须是 `window.__ModuleLoader__.load`。** Web loader 会嗅探文件前缀，
任何 banner 放在调用之前都会让浏览器半边消失。

**R31 `cordis.patch.yml` 的 `insert:` 不能省。** 顶层 `- id:` 是「替换已有行」，目标不存在时
Loader 会**静默跳过**——插件装上了但什么也没发生。

**R32 patch 行的 `name` 必须是包根名。** Web module composer 解析 `<entry name>/package.json`
读 `dsh.client`；写成子路径则该清单解析不到，浏览器半边永远不会被发现。

**R33 `lib/`、`.devhome/`、`*.sqlite` 不提交**（已在 `.gitignore`）。

**R34 版本号只由发版指令变更。** 功能 PR 不许顺手改 `package.json` 的 `version`。

**R35 `pnpm-workspace.yaml` 用映射形式** `allowBuilds: { esbuild: true }`——pnpm 12 不接受数组形式。

---

## 5. 提交前检查

一条命令覆盖机械部分：

```bash
pnpm run verify
```

再人工过一遍这些机器查不出来的：

- [ ] 新配置项：`config.ts` / `cordis.patch.yml` / `README.md` / `README.en.md` 四处都改了
- [ ] 新用户可见文案：`locale/en.json` 与 `locale/zh.json` 都加了，键名一致
- [ ] 新错误码：类型 + 两本字典都加了
- [ ] 改了 schema：新迁移条目 + `TARGET_SCHEMA_VERSION` + `SCHEMA_COMMENTS`，**没有**改动旧迁移
- [ ] 需要数据修补的新版本：`PLUGIN_UPGRADES` 追加一条，不动已有条目
- [ ] 新副作用：都在 `ctx.effect` 里，disposer 真的能清干净（重复注册两次不炸）
- [ ] 新 UI：侧栏 + `main` 成对；控件先查 primitives 再自己写；只用 `--dsw-alias-*`；
      浅色与深色都实际打开看过（R24.1–R24.3）
- [ ] 日志里没有绝对家目录、没有密钥
- [ ] `pnpm run build` 之后重启了 Host 再验证（不重启的验证不算数）

## 6. 发布前后检查

见 `RELEASE.md`：发布前 4 项准备、`npm pack --dry-run` 清单、干净 profile 验证、tag 与 Releases。

## 7. 冲突与求助

- 官方文档与本文冲突 → 以官方文档为准，并回头改本文。
- 两家兄弟项目做法冲突 → 以 `dsh-db-qa` 为准（更新的 DSH 基线、更严的启动对账），
  但若涉及客户端模块打包细节，参考 `teamflow`（它有更完整的 `dsh.client` 契约说明）。
- 拿不准就停：写清「我不确定 X 会怎样」比猜一个能跑的版本更有价值。

---

## 8. 溯源：本项目从兄弟项目复制了什么

| 复制内容 | 来源 | 说明 |
| --- | --- | --- |
| `tsconfig.json` / `tsconfig.build.json` / `eslint.config.js` | 两家逐字一致 | 严格模式 + flat config，未改动 |
| `scripts/build.mjs` 双构建链 | `dsh-db-qa` | 采用其「banner 放在 `__ModuleLoader__.load` 之后」的顺序 |
| `package.json` 的 `dsh.bundle` / `dsh.client` / `exports` / `files` / `engines` 契约 | `dsh-db-qa` | 基线版本对齐 0.2.2-rc.5 |
| `cordis.patch.yml` 的三段注释与 `insert:` 用法 | `dsh-db-qa` | 保留原始告警文案 |
| `pnpm-workspace.yaml`（`allowBuilds` + `minimumReleaseAgeExclude`） | `dsh-db-qa` | 只保留本插件实际用到的包 |
| `.gitignore` 追加块 | `dsh-db-qa` | 项目名换成 `dsh-assistant` |
| `store/paths.ts`（`resolveDataDir` / `ensureDataDir` / `databaseFile`） | `dsh-db-qa` | 目录段与文件名换成 assistant |
| `store/transaction.ts`（`withTransaction`） | `dsh-db-qa` | 原样，含 `AggregateError` 的 rollback 失败处理 |
| `store/db.ts` 启动对账骨架（PRAGMA、迁移、`ahead` 禁写、`quarantine` 重建） | `dsh-db-qa` | 追加了插件版本对账 |
| `store/schema.ts` 的三段契约（DDL 内联注释 / `SCHEMA_COMMENTS` / `MIGRATIONS`） | `dsh-db-qa` | 表结构换成 assistant 自己的 |
| `store/versions.ts`（semver 解析比较） | `teamflow` | 原样 |
| `store/upgrades.ts`（`PLUGIN_UPGRADES` + `runUpgrades`） | `teamflow` | 额外加了可注入的 `steps` 参数以便测试 |
| 插件版本对账（`meta.plugin_version` 一族键与四种结果） | `teamflow` | 与结构版本对账并存 |
| `errors.ts`（`describeError` / `contextualError` / 错误码类 / `toDisplayPath` / `redactSecrets`） | `dsh-db-qa` | 错误码前缀改为 `ASSISTANT_` |
| `i18n.ts`（`normalizeLocale` / `translate` / `translateBilingual`） | `dsh-db-qa` | 字典键前缀改为 `assistant.` |
| `version.ts`（运行时读 `package.json`） | `teamflow` | 原样 |
| `remote/contract.ts`（`unary` / `nullary` + manifest + `REMOTE_CONTRIBUTION`） | `dsh-db-qa` | 方法精简为两个 |
| `remote/service.ts` 的 `TypertRemoteService` 装配与「不用 `#` 私有字段」的注释 | `dsh-db-qa` | 原样 |
| `client/context.ts` 的纯 props 契约、`client/remote.ts` 的信封拆包 | `dsh-db-qa` | 去掉本插件用不到的部分 |
| `client/index.tsx` 的槽位成对注册 + 惰性 `$mount` | `dsh-db-qa` | 面板 id 换成 `assistant.workbench` |
| `client/styles.ts` 的 token 用法与主题切换手法 | `dsh-db-qa` | 样式表按本面板重写 |
| `test/locale.test.ts` 的三重校验思路 | `dsh-db-qa` | 键集 / 字面量键 / 错误码，加了枚举族校验 |
| `test/store.test.ts` 的启动路径覆盖思路 | `dsh-db-qa` | 加了插件版本对账的三条路径 |
| `RELEASE.md` 的发布清单结构 | `dsh-db-qa` | 删掉 preset 相关步骤 |
| `README.md` 的章节顺序 | `dsh-db-qa` | 内容按 assistant 重写 |
| 「官方文档 > AGENTS.md > 其他」的冲突裁决 | `teamflow` | 原样 |
