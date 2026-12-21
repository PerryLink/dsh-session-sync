<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/PerryLink/dsh-session-sync/main/docs/assets/dsh-session-sync-hero-zh-dark.webp">
  <img src="https://raw.githubusercontent.com/PerryLink/dsh-session-sync/main/docs/assets/dsh-session-sync-hero-zh-light.webp" width="100%" alt="dsh-session-sync：两台设备把 $DSH_HOME/sessions 按不透明字节镜像进 git 工作树并提交，推送到你自己的远端；拉取时逐文件三方合并，分歧两边都留（远端版本存为 fork 文件），绝不 force-push。">
</picture>

# dsh-session-sync

当前版本 `0.3.22`。

**把会话存储镜像成你自己控制的 git 仓库——跨设备同步，冲突两边都留，绝不丢一轮。**

面向 DeepSeek Harness 的纯主机端同步插件：会话文件按不透明字节复制，append-only 三方合并，远端由你选（默认明文 git，可选 age 加密），无云服务、无第三方存储。

最近一次核验：DeepSeek Harness `dsh-v0.3.0-rc.4`（2026-12-18）。

[安装](#三步上手) · [配置](#配置) · [FAQ](#faq) · [简体中文](README.md) · [English](README-en.md) · [Español](README-es.md) · [Português](README-pt.md) · [हिन्दी](README-hi.md)

[![License](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%E2%89%A50.2.0%20%3C0.4.0-4B67B4?style=flat-square&labelColor=2B3245)](#兼容性)
[![npm](https://img.shields.io/npm/v/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync)
[![CI](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-session-sync/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-session-sync/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%5E22.19%20%7C%7C%20%3E%3D24.9-339933?style=flat-square&labelColor=2B3245)](#兼容性)

[![Stars](https://img.shields.io/github/stars/PerryLink/dsh-session-sync?style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-session-sync/stargazers)
[![npm downloads](https://img.shields.io/npm/dm/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync)
[![dshfind](https://dshfind.com/api/badge/PerryLink/dsh-session-sync?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-session-sync?ref=badge)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/PerryLink/dsh-session-sync/badge)](https://securityscorecards.dev/viewer/?uri=github.com/PerryLink/dsh-session-sync)
[![DSH Market](https://img.shields.io/badge/DSH_Market-listed-4B67B4?style=flat-square&labelColor=2B3245)](https://dsh.market/)
[![Gitee](https://img.shields.io/badge/Gitee-mirror-C71D23?style=flat-square&labelColor=2B3245&logo=gitee)](https://gitee.com/perrylink/dsh-session-sync)

```sh
dsh plugin --profile <name> add dsh-session-sync
```

</div>

<sub>社区插件，与 DeepSeek 官方无关。本仓库是唯一官方仓库，由 PerryLink 维护；其他账号下的同名仓库与本项目无关。Gitee 为镜像。</sub>

## 它是什么

![dsh-session-sync 终端输出示意渲染](https://raw.githubusercontent.com/PerryLink/dsh-session-sync/main/docs/assets/dsh-session-sync-demo.gif)

*示意动图（Illustrative mockup）：由本仓库真实命令输出渲染的示意帧，不是真实截图。*

**真实 DSH Web UI 截图**（2026-12-13 在隔离的 `DSH_HOME` 中用 `dsh plugin --profile web add` 安装本包后由 `dsh web` 捕获：Plugins → Installed 插件详情页，显示名称、版本与组件状态 `1 total · 1 running`）：

![dsh-session-sync 的真实 DSH Web UI 截图：Plugins → Installed 插件详情页，显示名称 Session Sync、版本 v0.3.17 与组件状态 1 total · 1 running](https://raw.githubusercontent.com/PerryLink/dsh-session-sync/main/docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*本图是真实 DSH Web UI 截图，不是渲染图；上方旧图仍标注为 Illustrative mockup 示意渲染。*

`dsh-session-sync` 把 DSH 会话存储（`$DSH_HOME/sessions`）镜像到一个专用 git 工作树，再同步到**你自己**控制的远端：没有云服务，没有第三方存储。会话文件按不透明字节复制，插件从不解析 JSONL/zstd——物理编码属于 harness，插件的职责只是搬运字节、合并 append-only 历史并报告状态。发生分歧时走 append-only 三方合并：**两边都保留**，远端版本留存为 fork 文件，绝不静默覆盖。默认 `backend: git` 是明文镜像；`backend: encrypted` 在镜像之上加一层 age 加密；自动模式全部可配置、可逆。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/PerryLink/dsh-session-sync/main/docs/assets/dsh-session-sync-flow-v5-dark.svg">
    <img src="https://raw.githubusercontent.com/PerryLink/dsh-session-sync/main/docs/assets/dsh-session-sync-flow-v5-light.svg" width="100%" alt="dsh-session-sync 结构图：设备 A 的 $DSH_HOME/sessions 经字节镜像与提交，越过确认门推送到你自己的 git 远端；设备 B 拉取后逐文件三方合并（base/ours/theirs），再把会话恢复到本机，分歧时本地保留原路径、远端字节存为 fork 文件；fork 文件永不被删除或覆盖。">
  </picture>
</p>

## 三步上手

1. **安装**（三选一）：

   ```sh
   # git 通道（最新 main；等价于 git+https://github.com/PerryLink/dsh-session-sync.git）
   dsh plugin --profile web add github:PerryLink/dsh-session-sync
   # npm 通道（已发布版本）
   dsh plugin --profile web add dsh-session-sync
   # tarball 通道：本仓库 pnpm pack 后
   dsh plugin --profile web add ./dsh-session-sync-<version>.tgz
   ```

   无构建步骤——`index.mjs` 与 `lib/` 即发布产物。

2. **最小配置**（在你的 profile patch 里指向一个**私有** git 远端）：

   ```yaml
   - insert:
       - id: session-sync
         name: dsh-session-sync
         config:
           remote: git@github.com:you/your-dsh-sessions.git
   ```

3. **验证已生效**：

   ```sh
   dsh --profile web --dump-config | grep -A2 'id: session-sync'
   ```

   ```
   > /sync status
   > /sync pull
   > /sync push
   ```

**卸载**：`dsh plugin --profile web remove dsh-session-sync`（或从 profile patch 删掉该行）。

### 运行时开销与权限速览

| 维度 | 声明与边界 |
|---|---|
| **挂载组件** | `/sync` 命令（`status`/`diff`/`log`/`pull`/`push`/`help`）与 3 个工具（`sync_status`、`sync_pull`、`sync_push`），纯主机侧运行 |
| **权限与隔离** | `filesystem:read/write`、`session-log:read`、`network:git-remote`、`subprocess:git`、`credentials:none`；所有写操作经确认门（无应答者 fail-closed），冲突采用 append-only 两边保留策略，绝不 force-push |
| **外联与网络** | 仅与用户显式配置的私有 git 远端通信（默认明文镜像，可选 `backend: encrypted` 开启 age 加密），无第三方云服务 |
| **模型与上下文开销** | 0 模型调用；会话文件按不透明字节搬运，不解析 JSONL/zstd 内容，自动推拉默认可配置且可逆 |

## 核心能力

`dsh-session-sync` 在主机侧把会话存储变成可版本化的 git 镜像，并把同步动作交给你的远端：

- **`/sync` 命令** —— `status`（分支、脱敏后的远端、领先/落后、未提交文件、fork 文件）、`diff`、`log`、`pull`、`push`、`help`。
- **`sync_status` / `sync_pull` / `sync_push` 工具** —— 在轮次内为模型提供同样的能力。
- **append-only 冲突裁决** —— 会话日志是 append-only；任何分歧都会**两边都保留**（本地版本保留、远端版本留存为 fork 文件），绝不静默覆盖。分歧的会话还可在会话层面 fork。
- **自动模式** —— 启动时拉取、每个关闭轮次后推送、周期拉取，全部可配置且可逆。
- **写操作走确认门** —— `pull`/`push` 会先询问（经 `userQuestions` 或 `approval`）；只读界面从不询问；没有回答者时操作失败关闭。

```text
设备 A                              远端（你的 git 仓库）                  设备 B
$DSH_HOME/sessions ──镜像──▶ 提交 ──推送──▶ [sessions] ──拉取──▶ 合并（两边保留 + fork）
```

### 命令与工具面

| 界面 | 只读 | 需要确认 | 说明 |
|---|---|---|---|
| `/sync status` | ✅ | — | 分支、脱敏远端、领先/落后、未提交文件、fork 文件、最近推/拉 |
| `/sync diff` | ✅ | — | 未提交变更 + `HEAD..remote` 统计（只读） |
| `/sync log` | ✅ | — | 同步仓库最近提交 |
| `/sync pull` | | ✅ | fetch + 合并（两边保留语义；本地保留、远端留存为 fork），并把镜像里本机缺失的会话补回（即使远端无新提交） |
| `/sync push` | | ✅ | 镜像 + 提交 + 推送；绝不强推，被拒时拉取调和后重试一次 |
| `/sync prune` | | ✅（`--apply` 时） | 列出或删除已提交的旧 fork：`--older-than <days> [--apply]`（默认预演；`--apply` 需确认，删除后提交，字节仍可从镜像历史恢复） |
| `sync_status` | ✅ | — | 为模型提供 `/sync status` 同样的信息 |
| `sync_pull` | | ✅ | 模型可调用的拉取 |
| `sync_push` | | ✅ | 模型可调用的推送 |
| `sync_prune` | | ✅（`--apply` 时） | 模型可调用的 fork 清理（默认预演） |

### 示例

以下为插件真实入口；安装后调用一个即可。

**详细示例** —— 命令 `/sync help`：

```text
sync: usage — /sync [status | pull | push | diff | prune | log | help]
  status  show mirror state (default): branch, remote, ahead/behind, dirty, forks
  pull    fetch + merge remote changes (keep-both; confirms first)
  push    mirror + commit + push local changes (confirms first)
  diff    uncommitted changes + HEAD..remote stat (read-only)
  prune   list or delete fork files: --older-than <days> [--apply] (dry run without --apply)
  log     last commits in the sync repository
```

*Observed from `index.mjs:754-765 (registered /sync handler)`*

**失败分支** —— 输入 `/sync push`：

```text
sync: cancelled: approval requires an open turn; /sync commands run between turns — mount userQuestions or set confirmVia: userQuestions
```

*Observed from `plugins/dsh-session-sync/lib/gate.mjs:134-137; plugins/dsh-session-sync/index.mjs:792-794; plugins/dsh-session-sync/test/gate.test.mjs:80-88; plugins/dsh-session-sync/README.md:246`*

**简短示例**：`/sync diff` · `/sync pull`

## 配置

所有可调项都是 Schemastery `Config` 字段（可从 cordis.yml 覆盖）。按 id 覆盖会替换整行——请重述所有需要的键。`cordis.patch.yml` 逐键内联注释。

最常用键：

| 键 | 默认值 | 含义 |
|---|---|---|
| `remote` | `''` | 远端地址（pull/push 前必须非空；status/diff 无需） |
| `backend` | `git` | 同步后端：`git`（明文镜像）或 `encrypted`（age 加密镜像内容） |
| `sessionRoot` | `''` | 会话存储根；空 = `$DSH_HOME/sessions`（两者皆缺加载失败） |
| `repoDir` | `''` | 同步工作树根；空 = `$DSH_HOME/dsh-session-sync/repo` |
| `branch` | `main` | 远端分支名 |
| `autoPushOnTurnEnd` | `false` | 每个关闭轮次后推送 |
| `pullIntervalMinutes` | `0` | 每 N 分钟周期拉取（`0` = 关闭，最大 `10080`） |
| `cwdMap` | `[]` | 恢复期 cwd 投影表 `[{from, to}]`（最长前缀优先；未命中的跨平台 cwd 归一到 `<sessionRoot>/--unmapped--`，只读） |
| `followSessionSymlinks` | `false` | 是否跟随 realpath 仍在 `sessionRoot` 内的符号链接（Android/proot 诊断） |
| `importMode` | `all` | 下行导入过滤：`all` 恢复镜像里全部会话；`non-archived` 跳过标记归档的会话（上行永远完整；取消后下一次拉取补全完整列表） |
| `forkRetentionDays` | `0` | fork 保留窗口（天）：`0`（默认）保留全部 fork；`N` 表示每次推送前清理超过 `N` 天的已提交 fork（`30` 即按月策略）。未提交的 fork 永不触碰；删除的字节仍留在镜像历史里 |
| `confirmVia` | `auto` | 确认通道：`auto`（优先 userQuestions，其次 approval）、`userQuestions`、`approval` |

<details>
<summary>完整配置表（27 个键）</summary>

| 键 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关；`false` 卸载命令、工具、监听器与自动模式 |
| `backend` | `git` | 同步后端：`git`（明文镜像）或 `encrypted`（age 加密镜像内容） |
| `sessionRoot` | `''` | 会话存储根；空 = `$DSH_HOME/sessions`（两者皆缺加载失败） |
| `repoDir` | `''` | 同步工作树根；空 = `$DSH_HOME/dsh-session-sync/repo` |
| `remote` | `''` | 远端地址（pull/push 前必须非空；status/diff 无需） |
| `branch` | `main` | 远端分支名 |
| `gitBin` | `git` | git 可执行路径 |
| `ageBin` | `age` | age 可执行路径（`backend: encrypted` 时探测；缺失降级明文） |
| `ageRecipient` | `''` | age 收件人（公钥/身份串）；空 = 无法加密、降级明文 |
| `ageIdentity` | `''` | 无口令 age 私钥文件路径（用于解密）；空 = 无法解密、降级明文 |
| `autoPullOnStart` | `false` | 插件挂载时拉取一次（配置即授权，不再确认） |
| `autoPushOnTurnEnd` | `false` | 每个关闭轮次后推送 |
| `durabilityTimeoutMs` | `2000` | 自动推送前等待该会话落盘的上限：宿主 JSONL 对 live 事件有 200ms 批量写窗，这里调用公开的 `ctx.sessions.flush` 落盘屏障；超时只记日志并照常推送；`0` = 不等待 |
| `pullIntervalMinutes` | `0` | 每 N 分钟周期拉取（`0` = 关闭，最大 `10080`） |
| `cwdMap` | `[]` | 恢复期 cwd 投影表 `[{from, to}]`（最长前缀优先；未命中的跨平台 cwd 归一到 `<sessionRoot>/--unmapped--`，只读） |
| `followSessionSymlinks` | `false` | 是否跟随 realpath 仍在 `sessionRoot` 内的符号链接（Android/proot 诊断） |
| `importMode` | `all` | 下行导入过滤：`all` 恢复镜像里全部会话；`non-archived` 跳过标记归档的会话（上行永远完整；取消后下一次拉取补全完整列表） |
| `forkRetentionDays` | `0` | fork 保留窗口（天）：`0`（默认）保留全部 fork；`N` 表示每次推送前清理超过 `N` 天的已提交 fork（`30` 即按月策略）。未提交的 fork 永不触碰；删除的字节仍留在镜像历史里 |
| `confirmVia` | `auto` | 确认通道：`auto`（优先 userQuestions，其次 approval）、`userQuestions`、`approval` |
| `graceMs` | `10000` | git 终止宽限（毫秒） |
| `commandTimeoutMs` | `120000` | 单条命令超时（毫秒） |
| `maxOutputBytes` | `262144` | 单流收集输出上限（字节） |
| `commitName` | `dsh-session-sync` | 提交者名 |
| `commitEmail` | `dsh-session-sync@localhost` | 提交者邮箱 |
| `registerCommand` | `true` | 注册 `/sync` 命令 |
| `registerTools` | `true` | tools 服务存在时注册 `sync_*` 工具 |
| `repairAfterPull` | `true` | pull 后补齐派生缓存（标题投影 + workspace 分组），避免新会话显示"未命名/未分组" |

</details>

在你的 profile patch 中的覆盖示例：

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
        branch: main
        autoPushOnTurnEnd: true
        pullIntervalMinutes: 30
        confirmVia: userQuestions
```

## FAQ

<details>
<summary>数据到底存在哪？会上传到云端吗？</summary>

没有云服务，也没有第三方存储。本机有两份副本：`$DSH_HOME/sessions`（harness 的会话存储）与你配置的 `repoDir` 工作树（默认 `$DSH_HOME/dsh-session-sync/repo`）；远端是**你自己的** git 仓库。`backend: encrypted` 只把推送/远端的副本变成 age 密文，本地镜像仍是明文。

</details>

<details>
<summary>冲突会覆盖或丢掉会话吗？</summary>

不会静默覆盖。会话日志是 append-only，三方合并在任何分歧时都保留两边：本地版本保留，远端版本存成 `<basename>.remote-fork-<UTC 14 位时间戳>-<device8>` 的 fork 文件；fork 文件永不被删除或覆盖，git 绝不强推、reset、rebase 或切换分支。分歧的会话还会在会话层面 fork，并向子会话注入一条持久通知。

</details>

<details>
<summary>加密是默认开启的吗？age 缺失会怎样？</summary>

不是，默认 `backend: git`，会话字节以未加密形式存放在你的远端——请使用私有仓库。`backend: encrypted` 需要 `age` 以及非空的 `ageRecipient`/`ageIdentity`；任一缺失时插件显式告警并降级为明文 git，绝不假装已经加密。把远端当作已加密之前，先检查 `/sync status` 中的告警。

</details>

<details>
<summary>没有 git、或者没有确认回答者会怎样？</summary>

缺少 `git` 可执行文件或 `subprocess` 服务时，同步操作以明确原因失败（profile 仍可启动）。`/sync` 在两轮之间运行，`approval` 通道没有开放轮次可挂靠：请用 `confirmVia: userQuestions`，或在轮次内经 `sync_*` 工具同步；完全没有回答者时操作失败关闭。

</details>

<details>
<summary>性能开销多大？自动模式会一直跑吗？</summary>

会话文件按不透明字节复制，不解析内容；每条 git 命令都有超时、终止宽限与单流输出上限。自动推送默认关闭，周期拉取默认关闭（`pullIntervalMinutes: 0`），启动拉取默认关闭——开启后才由配置授权、不再逐次确认。开销取决于会话存储体积与远端延迟；本仓库没有基准数据，不给出编造的数字。

</details>

## 安全边界

- **绝不静默覆盖。** append-only 三方合并在任何分歧时都保留两边，包括 delete/modify（修改后的字节保留、删除意图被尊重）；fork 文件永不被删除，git 绝不强推、reset、rebase 或切换分支。
- **独立仓库。** `repoDir` 必须是自身 git 工作树的根：它若只是外层仓库的子目录，插件会在 `repoDir` 初始化独立镜像仓库，绝不把配置、origin 或提交写进外层仓库。
- **路径收容。** 文件按不透明字节镜像、拒绝符号链接，每次路径拼接都做收容校验（`PATH_UNSAFE` 响亮失败）。
- **脱敏输出。** 远端 URL 凭据、令牌与 `key=value` 密钥在进入模型或日志前被打码；路径展示拒绝根外路径。
- **不存凭据。** 插件自身不存凭据；git 凭据由你常规的 git credential helper 管理。age 身份/接收方文件由你管理，密钥绝不进入同步仓库。
- **git 加固。** git 以 `GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0` 运行，带截止时间与信号边界，输出按流封顶。
- **失败关闭。** 缺少确认回答者、缺少远端或不安全路径都会响亮拒绝操作。

## 权限与数据

- **权限**：写操作走确认门（`confirmVia`）；插件从不重新实现或绕过 harness 的 `userQuestions`/`approval` 服务。自动模式由配置授权覆盖，不再确认。
- **数据**：同步元数据（设备 id、最近推/拉、最近推送头、最近错误）存于 `session-sync` 存储领域。会话文件按不透明字节复制——插件从不解析它们。设备 id 也写入同步仓库的 `device.txt`，用于跨设备 fork 归属。
- **会话日志**：`sync/push`、`sync/pull`、`sync/conflict` 在 `types.d.ts` 中声明；仅当宿主收录这些类型时才追加（见已知限制）。所有写入与展示的内容都经过脱敏。插件写入的唯一持久消息——冲突 fork 通知——携带插件自有的 producer-owned source kind（`dsh-session-sync`）；宿主已退役共享的 `plugin` kind，读回会话时一律拒收。

## 加密与威胁模型

`backend: encrypted` 在镜像之上增加一层可选的 **age** 加密：会话字节在提交与推送前加密为 `encrypted/**/*.age` 文件，合并前再解密回本地明文镜像。三方合并始终在本地明文上进行，因此追加式保留双方语义不变。

加密**保护**什么：

- **远端中的镜像内容。** 你推送的会话文件是 age 密文；远端主机、其运维者以及任何克隆该仓库的人，没有私钥都看不到明文的会话字节。

加密**不**保护什么（边界）：

- **密钥与 age 身份由你管理。** 接收方/身份文件从不由插件随包分发、存储或轮换。密钥泄露会使它保护的镜像内容暴露。请使用无口令身份并把它放在仓库之外。
- **远端实际仍是私有仓库。** git 元数据——提交信息、`.gitignore`、`encrypted/` 路径结构、分支名与推拉活动——对远端主机依然可见。加密隐藏的是*内容*，不是你在同步这个事实，也不是会话树的形态。
- **增量清单会暴露内容哈希。** `encrypted/.enc-manifest.json` 随密文树提交，记录每个明文文件的相对路径与明文 SHA-256（用于跳过重加密）。它不含会话字节，路径本已由 `.age` 文件名暴露，但哈希可用于确认已知候选内容；请始终把远端当作私有仓库。
- **明文仍存在于本地。** `<repoDir>/sessions/` 的镜像在磁盘上是明文；加密保护的是传输中/远端的那份，而非本地磁盘加密或正在使用的会话存储。
- **优雅降级意味着明文。** 使用 `backend: encrypted` 时，若 `age` 缺失，或 `ageRecipient`/`ageIdentity` 为空，插件会回退到明文 git 路径**并在状态/日志中显式告警**——它绝不假装已经加密。在把远端当作已加密之前，先检查 `/sync status` 中的告警。

基线：`backend: git`（默认）下，会话字节以未加密形式存放在**你的** git 远端——请使用私有仓库。

### 跨平台会话与 cwd 投影

Windows ↔ Linux 会话的 `header.cwd` 在另一台机器上不是本机绝对路径：宿主 `dsh-workspace` 按 `realpath(header.cwd)` 建索引，`session-persistence-jsonl` 更是 header 解析失败就完全看不到会话。用 `cwdMap` 把源设备前缀映射到本机路径：

```yaml
cwdMap:
  - from: 'C:\Users\me'
    to: /home/me/win
```

- 最长前缀优先，前缀必须结束在路径段边界上（`C:\Users\me2` 不匹配 `C:\Users\me`）。
- 恢复时只投影**本地副本**：首帧 cwd 改写为本机路径、文件落到宿主布局的项目目录，因此会话出现在 workspace 列表里。同步仓库里的字节始终是源设备的 cwd；推送时把原首帧接回，对端看到的仍是逐字节 append，不会产生无意义分叉。
- 没有命中的跨平台 cwd 归一到 `<sessionRoot>/--unmapped--`：会话**可见但只读**，`sync_status` 的 `cwdUnmapped` 会计数，本地改动不会推送。给它补一条 `cwdMap` 后重新 pull 即可变成可继续的本地会话。

### 符号链接（Android/proot）

默认**绝不跟随符号链接**（安全边界）。Android/proot 的 `link2symlink` 会把宿主写入的会话文件报成符号链接（`readdir` 说是链接、`readlink` 为空、内容可读），导致手机自己的会话永远不进镜像。诊断与可选跟随：

- `sync_status` 新增 `skippedSymlinks` / `skippedSymlinkPaths`（数量与路径样本）、`followedSymlinks`，push 结果也会带同类 warning；
- `followSessionSymlinks: true`（默认 `false`）只跟随 `realpath` 仍落在 `sessionRoot` 内的链接，越界链接一律跳过并计数。

### 归档状态与导入过滤

上行（sync up）永远完整：归档与否，所有会话都镜像并推送；每台使用明文 git 后端的设备还会把自己的归档集合发布到 `status/<deviceId>.json`（按会话取 `at` 最新者；取消归档写一条墓碑）。下行可选：`importMode: non-archived` 时，拉取只导入未被标记归档的会话，其余留在镜像里、不会删除本地副本。导入步骤在每次拉取时都会执行（即使远端没有新提交），因此取消勾选后下一次拉取就会补全整个列表。归档状态读自宿主的 workspace 注册表（已打开的 `workspace` 存储领域，退回会话根目录旁的 `storages/workspace.json`）；本机注册表与远端清单都读不到时按旧行为全量导入，且仅在完全没有任何归档状态可用时于拉取结果中警告一次。归档状态发布与导入过滤仅适用于明文 git 后端；加密后端只合并镜像。

## 已知限制

- **加密可选、age 为外部依赖。** `backend: encrypted` 增加一层 age 加密（见上文「加密与威胁模型」）；`age` 缺失或 `ageRecipient`/`ageIdentity` 为空时显式告警并降级明文，口令保护的 identity 不可用（解密会阻塞在 TTY 提示上，因此失败关闭）。`backend: git`（默认）下，会话字节以未加密形式存放在**你的** git 远端——请使用私有仓库。
- **`object-storage` 后端为预留接口。** 它是接口占位符，加载时响亮失败；只实现了 `git` 与 `encrypted`。
- **依赖 git。** 插件需要 `git` 可执行文件与 `subprocess` 服务；没有它们时同步操作会给出明确原因失败（profile 仍可启动）。
- **一个 `repoDir` 只对应一个 backend。** 在同一个 `repoDir` 上从 `git` 切换到 `encrypted`（或反向）不受支持；每个 backend 使用全新的工作树。
- **`0.1.0-rc.6`/`0.1.0-rc.8`/`0.1.1-rc.2`/`0.1.2-alpha.2`/`0.1.2-alpha.3`/`0.1.2-rc.1`/`0.1.7-alpha.2` 上的会话事件。** harness 尚未收录 `sync/*` 事件类型，因此会话日志追加被跳过（会话仍可加载）；宿主收录类型或 `Session.append` 暴露 `ignorable` 信封后插件会自动开启。
- **轮次间的 `approval`。** `/sync` 在轮次之间运行，`approval` 通道没有开放轮次可挂靠；请对命令式同步使用 `confirmVia: userQuestions`，或在轮次内经工具驱动同步。开放轮次判定读宿主 `turnBoundary` 会话投影：未组合 `@deepseek-ai/dsh-session-projection` 时无法核实轮次状态，按失败关闭并给出该原因。
- **宿主私有产物不进同步。** `session.lock`（宿主会话租约）与 `session.migration.*.tmp`（迁移暂存）永不镜像、永不删除——它们是运行时状态而非可同步内容；会话日志（`session.jsonl`、`session.v[1-9]*.jsonl[.zstd]`）仍是镜像载荷。

## 兼容性

| 项目 | 状态 |
|---|---|
| Harness | DeepSeek Harness `dsh-v0.3.0-rc.4`（2026-12-18 已核验）。`engines.dsh` = `>=0.2.0-0 <0.4.0-0 \|\| >=0.2.3-0 <0.3.0-0`；npm dev/test 钉号 `0.3.0-rc.4`，peer 范围见 `package.json`。冲突 fork 通知携带插件自有的 producer-owned 消息 source kind——宿主已退役共享的 `plugin` kind，读回时一律拒收。 |
| Node | `^22.19.0 \|\| >=24.9.0` |
| 平台 | 任何能运行 `git` 和 DSH 的环境（基于 git 镜像；无平台特定代码） |
| 模型 | 纯文本模型即可完整支持；无需视觉或额外模型能力 |

**跨设备同步需要兼容的 DSH 引擎版本。** 会话日志里的 `subagent/catalog` 事件带版本化 fact；较旧的引擎打开较新引擎（例如 0.2.2-rc.3）写入的 version-3 fact 时，会把整份日志报成 `stored log is corrupt: ... subagent/catalog requires a supported versioned catalog fact`。镜像字节本身是好的，问题在读端；不含 subagent 的会话通常不受影响。请让两端 DSH 版本接近，或先升级旧端再打开这类会话。

## 生态与质量

- [Gitee 镜像](https://gitee.com/perrylink/dsh-session-sync)（同步镜像，以 GitHub 为准）
- [dshfind 插件页](https://dshfind.com/plugins/PerryLink/dsh-session-sync)（安装量与排名）
- [OpenSSF Scorecard 报告](https://securityscorecards.dev/viewer/?uri=github.com/PerryLink/dsh-session-sync)（由 [.github/workflows/scorecard.yml](.github/workflows/scorecard.yml) 驱动）
- [dsh-plugin-doctor 验证报告](https://github.com/PerryLink/dsh-plugin-doctor#verified-徽章)（K10–K13 的历史验证徽章）
- [DSH Market](https://dsh.market/)（已上架）
- **1024 商店渠道**：先 `npm i -g dsh1024`，再 `dsh1024 plugin --profile web add dsh-session-sync`（计入 [deepseek1024.com](https://deepseek1024.com) 安装排行）
- [生态实测知识库](https://perrylink.github.io/dsh-plugin-guide/)：插件开发指南 · 选型实测数据 · 维护取舍判据

## 开发

```sh
pnpm install                                       # node ^22.19 || >=24.9
pnpm run typecheck && pnpm run typecheck:ci        # tsc --checkJs：checkout 面 + 已发布线面
pnpm test                                          # node --test（14 个测试文件；git 引擎套件在无 git 时跳过）
pnpm run verify:self-contained                     # 依赖 spec 均可从 registry 解析
pnpm run verify:artifacts                          # 发布文件齐全 + index.mjs 可 import
pnpm run check:readmes                             # 五语 README 一致性
pnpm pack                                          # 发布 tarball
```

无构建步骤：纯 ESM，`index.mjs` 与 `lib/` 即发布产物。配图由 [`scripts/gen-readme-assets.py`](scripts/gen-readme-assets.py) 程序化生成（Python + Pillow），可重复执行。

Topics：`dsh`, `dsh-plugin`, `deepseek-harness`, `deepseek`, `cordis`, `session-sync`, `session`, `git`, `sync`, `cross-device`

## 家族与致谢

本项目是 [PerryLink](https://github.com/PerryLink) 维护的 DeepSeek Harness 插件家族成员（全部 Apache-2.0）。如果这个插件帮到了你，**给个 star**——它不解锁任何功能，但会让下一个人更容易找到它。

- [@BlakrPander](https://github.com/BlakrPander) —— PAT-as-username 脱敏与 delete/modify 两边保留分析（#14）；两部分随 0.2.27/0.2.28 发布。
- [@PerryLink](https://github.com/PerryLink) —— 创建者与维护者：git 镜像引擎、append-only 两边保留合并、`/sync` 命令与 `sync_*` 工具、自动模式、脱敏器与五语文档。

<details>
<summary>展开全部插件</summary>

| 插件 | 状态 |
|---|---|
| **[dsh-aqua-input-check](https://github.com/PerryLink/dsh-aqua-input-check)** |  |
| **[dsh-archive-check](https://github.com/PerryLink/dsh-archive-check)** |  |
| **[dsh-auto-review](https://github.com/PerryLink/dsh-auto-review)** |  |
| **[dsh-autotier](https://github.com/PerryLink/dsh-autotier)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-background-agents](https://github.com/PerryLink/dsh-background-agents)** | 🚫 已退役 — 见仓库 README |
| **[dsh-bid-ca-precheck](https://github.com/PerryLink/dsh-bid-ca-precheck)** |  |
| **[dsh-bid-qual-check](https://github.com/PerryLink/dsh-bid-qual-check)** |  |
| **[dsh-budget](https://github.com/PerryLink/dsh-budget)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-cert-mcp](https://github.com/PerryLink/dsh-cert-mcp)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-check-pack](https://github.com/PerryLink/dsh-check-pack)** |  |
| **[dsh-checkpoint-rewind](https://github.com/PerryLink/dsh-checkpoint-rewind)** |  |
| **[dsh-claude-move](https://github.com/PerryLink/dsh-claude-move)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-click](https://github.com/PerryLink/dsh-click)** |  |
| **[dsh-clinic](https://github.com/PerryLink/dsh-clinic)** |  |
| **[dsh-codemod](https://github.com/PerryLink/dsh-codemod)** |  |
| **[dsh-community-bench](https://github.com/PerryLink/dsh-community-bench)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-composer-history](https://github.com/PerryLink/dsh-composer-history)** |  |
| **[dsh-contract-stance](https://github.com/PerryLink/dsh-contract-stance)** |  |
| **[dsh-customs-doc-check](https://github.com/PerryLink/dsh-customs-doc-check)** |  |
| **[dsh-data-quality](https://github.com/PerryLink/dsh-data-quality)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-defend](https://github.com/PerryLink/dsh-defend)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-demurrage-ledger](https://github.com/PerryLink/dsh-demurrage-ledger)** |  |
| **[dsh-dida](https://github.com/PerryLink/dsh-dida)** |  |
| **[dsh-doublecheck](https://github.com/PerryLink/dsh-doublecheck)** |  |
| **[dsh-draw](https://github.com/PerryLink/dsh-draw)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-drill-script-check](https://github.com/PerryLink/dsh-drill-script-check)** |  |
| **[dsh-eia-guide-check](https://github.com/PerryLink/dsh-eia-guide-check)** |  |
| **[dsh-emergency-plan](https://github.com/PerryLink/dsh-emergency-plan)** |  |
| **[dsh-essay-rubric-check](https://github.com/PerryLink/dsh-essay-rubric-check)** |  |
| **[dsh-evidence-check](https://github.com/PerryLink/dsh-evidence-check)** |  |
| **[dsh-export-ctl-check](https://github.com/PerryLink/dsh-export-ctl-check)** |  |
| **[dsh-fast](https://github.com/PerryLink/dsh-fast)** |  |
| **[dsh-fmea-table-check](https://github.com/PerryLink/dsh-fmea-table-check)** |  |
| **[dsh-forecast-penalty](https://github.com/PerryLink/dsh-forecast-penalty)** |  |
| **[dsh-fund-research](https://github.com/PerryLink/dsh-fund-research)** |  |
| **[dsh-github-bot](https://github.com/PerryLink/dsh-github-bot)** |  |
| **[dsh-gongwen-flow-check](https://github.com/PerryLink/dsh-gongwen-flow-check)** |  |
| **[dsh-gongwen-word-check](https://github.com/PerryLink/dsh-gongwen-word-check)** |  |
| **[dsh-guard-plan-qc](https://github.com/PerryLink/dsh-guard-plan-qc)** |  |
| **[dsh-hazchem-check](https://github.com/PerryLink/dsh-hazchem-check)** |  |
| **[dsh-hazplan-check](https://github.com/PerryLink/dsh-hazplan-check)** |  |
| **[dsh-hidden-risk-map](https://github.com/PerryLink/dsh-hidden-risk-map)** |  |
| **[dsh-hs-classify](https://github.com/PerryLink/dsh-hs-classify)** |  |
| **[dsh-icd-rule-check](https://github.com/PerryLink/dsh-icd-rule-check)** |  |
| **[dsh-industry-research](https://github.com/PerryLink/dsh-industry-research)** |  |
| **[dsh-lawcite-adapter](https://github.com/PerryLink/dsh-lawcite-adapter)** |  |
| **[dsh-laya](https://github.com/PerryLink/dsh-laya)** |  |
| **[dsh-lc-doc-check](https://github.com/PerryLink/dsh-lc-doc-check)** |  |
| **[dsh-learning-gap-check](https://github.com/PerryLink/dsh-learning-gap-check)** |  |
| **[dsh-library](https://github.com/PerryLink/dsh-library)** |  |
| **[dsh-local-ai](https://github.com/PerryLink/dsh-local-ai)** |  |
| **[dsh-lsp-actions](https://github.com/PerryLink/dsh-lsp-actions)** |  |
| **[dsh-mask](https://github.com/PerryLink/dsh-mask)** |  |
| **[dsh-mcp-panel](https://github.com/PerryLink/dsh-mcp-panel)** |  |
| **[dsh-medrec-qc](https://github.com/PerryLink/dsh-medrec-qc)** |  |
| **[dsh-memento](https://github.com/PerryLink/dsh-memento)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-nsfc-form-check](https://github.com/PerryLink/dsh-nsfc-form-check)** |  |
| **[dsh-nurse-record-check](https://github.com/PerryLink/dsh-nurse-record-check)** |  |
| **[dsh-observe](https://github.com/PerryLink/dsh-observe)** |  |
| **[dsh-origin-rvc-check](https://github.com/PerryLink/dsh-origin-rvc-check)** |  |
| **[dsh-ota-review-check](https://github.com/PerryLink/dsh-ota-review-check)** |  |
| **[dsh-output-styles](https://github.com/PerryLink/dsh-output-styles)** |  |
| **[dsh-paper-doc-adapter](https://github.com/PerryLink/dsh-paper-doc-adapter)** |  |
| **[dsh-param-repair](https://github.com/PerryLink/dsh-param-repair)** |  |
| **[dsh-permission-rules](https://github.com/PerryLink/dsh-permission-rules)** |  |
| **[dsh-permit-report-check](https://github.com/PerryLink/dsh-permit-report-check)** |  |
| **[dsh-phocinae](https://github.com/PerryLink/dsh-phocinae)** |  |
| **[dsh-phone-inbox](https://github.com/PerryLink/dsh-phone-inbox)** |  |
| **[dsh-pipeline-check](https://github.com/PerryLink/dsh-pipeline-check)** |  |
| **[dsh-pleading-draft](https://github.com/PerryLink/dsh-pleading-draft)** |  |
| **[dsh-policy-brief-draft](https://github.com/PerryLink/dsh-policy-brief-draft)** |  |
| **[dsh-power-loss-split](https://github.com/PerryLink/dsh-power-loss-split)** |  |
| **[dsh-power-ticket-check](https://github.com/PerryLink/dsh-power-ticket-check)** |  |
| **[dsh-ppap-check](https://github.com/PerryLink/dsh-ppap-check)** |  |
| **[dsh-primer](https://github.com/PerryLink/dsh-primer)** |  |
| **[dsh-protest-deadline](https://github.com/PerryLink/dsh-protest-deadline)** |  |
| **[dsh-railway-window](https://github.com/PerryLink/dsh-railway-window)** |  |
| **[dsh-reach](https://github.com/PerryLink/dsh-reach)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-repair-order-qc](https://github.com/PerryLink/dsh-repair-order-qc)** |  |
| **[dsh-research-report](https://github.com/PerryLink/dsh-research-report)** |  |
| **[dsh-review-reply-check](https://github.com/PerryLink/dsh-review-reply-check)** |  |
| **[dsh-rulefile-check](https://github.com/PerryLink/dsh-rulefile-check)** |  |
| **[dsh-safety-brief-check](https://github.com/PerryLink/dsh-safety-brief-check)** |  |
| **[dsh-scaffold](https://github.com/PerryLink/dsh-scaffold)** |  |
| **[dsh-score](https://github.com/PerryLink/dsh-score)** | 🧊 已冻结 — 见仓库 README |
| **[dsh-security-pack](https://github.com/PerryLink/dsh-security-pack)** |  |
| **[dsh-session-pin](https://github.com/PerryLink/dsh-session-pin)** | 🚫 已退役 — 见仓库 README |
| **[dsh-session-sync](https://github.com/PerryLink/dsh-session-sync)** |  |
| **[dsh-site-log-check](https://github.com/PerryLink/dsh-site-log-check)** |  |
| **[dsh-soe-decision-check](https://github.com/PerryLink/dsh-soe-decision-check)** |  |
| **[dsh-soilwater-check](https://github.com/PerryLink/dsh-soilwater-check)** |  |
| **[dsh-sop-sync-check](https://github.com/PerryLink/dsh-sop-sync-check)** |  |
| **[dsh-spc-gbt-adapter](https://github.com/PerryLink/dsh-spc-gbt-adapter)** |  |
| **[dsh-talk](https://github.com/PerryLink/dsh-talk)** |  |
| **[dsh-team-rooms](https://github.com/PerryLink/dsh-team-rooms)** | 🚫 已退役 — 见仓库 README |
| **[dsh-tender-extract](https://github.com/PerryLink/dsh-tender-extract)** |  |
| **[dsh-tender-matrix](https://github.com/PerryLink/dsh-tender-matrix)** |  |
| **[dsh-test-drive](https://github.com/PerryLink/dsh-test-drive)** |  |
| **[dsh-warranty-calc](https://github.com/PerryLink/dsh-warranty-calc)** |  |

</details>

## License

[LICENSE](LICENSE)（Apache License 2.0）© 2026 dsh-session-sync contributors

<p align="center"><sub>Apache-2.0 · 社区插件，与 DeepSeek 无关。</sub></p>
