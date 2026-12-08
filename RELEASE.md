# 发布检查清单

发版是把已经验证过的东西推出去，不是一次性把所有检查补上。下面的顺序不能颠倒：
**准备 → 升版本 → 打包自检 → 发布并验证 → 打 tag 与写说明**。

## 0. 前提

- 只在 `main` 上发版，工作区干净（`git status --short` 无输出）。
- `pnpm run verify` 全绿。**不许**用 `--no-verify`、不许跳过 lint。
- 版本号只由发版指令变更（AGENTS.md R34）。功能分支合并前不许自己改 `package.json` 的 `version`。

## 1. 准备：这次要发的东西都补齐了吗

1. **配置项同步四处**：`src/config.ts`、`cordis.patch.yml` 默认块、`README.md` 配置表、
   `README.en.md` 配置表。任一漏改，装了包的人看到的默认值就是假的。
2. **文案双语**：`locale/en.json` 与 `locale/zh.json` 键集一致；新增文案两边都有。
   `pnpm test` 的 `test/locale.test.ts` 会拦，但语义是否通顺要人看。
3. **结构变更只追加**：新迁移条目 + 抬高 `TARGET_SCHEMA_VERSION` + 登记 `SCHEMA_COMMENTS`；
   旧迁移一个字都不能改（AGENTS.md R12）。
4. **升级步骤**：这一版需要修补老数据的话，`PLUGIN_UPGRADES` 追加一条，
   说明写清「从哪个版本起做什么」，不许改动已有条目。

## 2. 升版本

按语义化版本判断这次改动的性质：

| 改动 | 版本位 |
| --- | --- |
| 新增工具、新增面板、新增 Remote 方法 | minor |
| 修 bug、改文案、内部重构 | patch |
| 破坏 bundle 契约（改 `dsh.client`、改 `exports`、改 patch 行 id、改数据目录） | major |
| 预发布 | 追加 `-alpha.N` / `-rc.N` |

```bash
# 手动改 package.json 的 version，然后：
pnpm run build
```

改完重新在真实 Host 上冒烟一次（`.devhome/` profile，端口 3091），确认装上的是新版本：

```bash
export DSH_HOME=$PWD/.devhome
dsh --profile dev --port 3091 --no-open
```

日志里应有 `built …`、`created metadata database …` 或 `… schema upgraded to vN` 之类的行，
面板上的版本徽章应等于 `package.json` 的 `version`。

## 3. 打包自检

```bash
npm pack --dry-run
```

必须成立：

- **包含**：`lib/`（含 `lib/client.js` 与 `.d.ts`）、`locale/`、`cordis.patch.yml`、
  `README.md`、`README.en.md`、`RELEASE.md`、`LICENSE`、`package.json`。
- **不包含**：`src/`、`test/`、`scripts/`、`node_modules/`、`.devhome/`、`*.sqlite`、`*.tgz`、`AGENTS.md`。
- `lib/client.js` **第一行**是 `window.__ModuleLoader__.load({`，并且第二行的 `id` 等于包名
  （AGENTS.md R30）；用 `head -3 lib/client.js` 眼过一遍。
- `package.json` 里 `main` / `types` / `exports` / `dsh.bundle.patch` / `files` 都指向真实存在的路径。
- `engines.dsh` 与本次验证过的 Host 版本一致（`>=0.2.2-rc.5 <0.3.0`）。

## 4. 发布并验证

```bash
pnpm publish --access public
```

然后用**干净 profile** 验证「别人装得上、跑得起来」——不要复用开发用的 `dev` profile：

```bash
export DSH_HOME=$(mktemp -d)/dsh-verify
dsh plugin --profile verify --from-default-profile web add @xirang-ai/dsh-assistant@<version>
dsh --profile verify --port 3092 --no-open
```

要看到：

- 侧栏出现「助手」入口，点开是面板而不是报错；
- 面板上的插件版本等于刚发布的版本；
- 首次启动是「新建」，重启一次变「已是最新」；
- 日志里没有未捕获异常、没有绝对家目录路径。

验证脚本外的 `$DSH_HOME` 记得 `unset`，别把验证 profile 留给下一个人。

## 5. 打 tag 与写说明

```bash
git tag v<version>
git push --tags
```

在 GitHub Releases 里写：

1. 一句话说这版解决什么；
2. 「新增 / 变更 / 修复」三节，每条对应一个可验证的行为，不写「优化了体验」这种空话；
3. **结构变更单独一节**：改了 schema 或数据目录的版本，要写明「升级前请备份
   `$DSH_HOME/xirang-ai/dsh-assistant`」——迁移只向前，回退旧版本会禁写；
4. 验证过的 DSH 版本范围。

## 6. 发不出去怎么办

- `npm pack --dry-run` 里缺文件 → 九成是 `files` 少了条目，别用 `.npmignore` 打补丁。
- 干净 profile 上面板空白 → 先看 `lib/client.js` 首行是否被 banner 顶掉，
  再看 `cordis.patch.yml` 的 `name` 是否是包根名（R31/R32）。
- 装了没反应、日志干净 → 检查 patch 行是否漏了 `insert:`。
- 发布后才发现要回滚 → **不要**发一个「降低 schema 版本」的版本；正解是把数据目录备份说明写进
  Release，然后出一个只修 bug 的补丁版。
