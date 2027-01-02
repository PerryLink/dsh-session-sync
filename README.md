# dsh-session-sync

> 把会话存储镜像成你自己控制的 git 仓库——跨设备同步，冲突两边都留，绝不丢一轮。

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

[![npm](https://img.shields.io/npm/v/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync) [![CI](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-session-sync/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-session-sync/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE) [![npm downloads](https://img.shields.io/npm/dm/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync) [![dshfind](https://dshfind.com/api/badge/PerryLink/dsh-session-sync?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-session-sync?ref=badge)

```sh
dsh plugin --profile web add dsh-session-sync
```

> 社区插件，与 DeepSeek 官方无关。唯一上游仓库：[PerryLink/dsh-session-sync](https://github.com/PerryLink/dsh-session-sync)（[Gitee 镜像](https://gitee.com/perrylink/dsh-session-sync)）。

![dsh-session-sync 真实 DSH Web UI 截图：Plugins → Installed 插件详情页，显示 Session Sync 与组件状态 1 total · 1 running](docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*真实 DSH Web UI 截图（2026-12-13，DSH `dsh-v0.3.0-rc.1`）：Plugins → Installed 插件详情页与组件运行状态。*

<!-- automd:npm-downloads -->
> npm 累计下载量：**22,500**（2026-08-16 至 2026-12-21，[官方 API 核验](https://api.npmjs.org/downloads/point/2026-08-16:2026-12-21/dsh-session-sync)；npm 官方口径，含 CI/镜像/爬虫）
<!-- /automd:npm-downloads -->


### 装完后第一句试试

> 输入 `/sync status` 查看当前会话镜像分支、远端同步状态与未提交变更，或调用 `sync_status` 工具获取结构化同步摘要。

## 简介

`dsh-session-sync` 是面向 DeepSeek Harness 的纯主机端跨设备会话同步插件。它将 `$DSH_HOME/sessions` 按不透明字节镜像到专用 git 工作树并同步至你自己控制的私有 git 远端，无需第三方云服务；发生分歧时采用 append-only 三方合并保留双方版本（远端版本存为 fork 文件），支持可选 `age` 端到端远端加密与跨平台 `cwdMap` 路径投影。

## 快速上手

1. 安装插件到目标 profile：

```sh
dsh plugin --profile web add dsh-session-sync
```

2. 在 profile patch 中指向你的私有 git 远端：

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
```

3. 重启 profile 后，在会话中使用 `/sync status` 检查镜像状态，随后按需执行 `/sync pull` 或 `/sync push`。

> **前置认证提示**：由于底层 git 子进程以 `GIT_TERMINAL_PROMPT=0` 非交互模式运行，执行 `/sync pull` 或 `/sync push` 前请先在本机终端确认已配置好免交互 SSH Key（如 `ssh -T git@github.com`）或 Git Credential Manager，且已在配置中填写 `remote`。


### 从 DSH Desktop 市场安装

所有 PerryLink 插件均可在 DSH Desktop 内置市场中浏览：**市场 → 来源 → 添加来源 → 粘贴** `https://perrylink-dsh-catalog.perrylink.workers.dev/catalog-source.json` **→ 选中**。安装仍需通过市场的 npm 身份校验与你的确认。

## 核心能力

- **不透明字节镜像与零解析**：直接搬运会话物理字节，不解析 JSONL/zstd 内容，兼容宿主后续格式演进，零额外模型调用开销。
- **append-only 三方合并（Keep-Both + Fork）**：分歧时本地版本保留原路径，远端版本存为 `<basename>.remote-fork-<UTC>-<device8>` 并触发会话级 fork 通知，绝不静默覆盖或 `force-push`。
- **可选 `age` 远端加密**：启用 `backend: encrypted` 后在提交前将镜像字节加密为 `encrypted/**/*.age`，拉取合并前本地解密；若 `age` 或密钥缺失则显式告警并降级为明文 git。
- **跨平台 `cwdMap` 投影与自动模式**：支持 Windows ↔ Linux 路径前缀投影恢复，并可按需开启启动拉取、每轮结束自动推送（带 `ctx.sessions.flush` 落盘屏障）与定时拉取。

## 工作原理

![dsh-session-sync 工作流：设备 A 将会话镜像提交并经确认门推送至自有 git 远端，设备 B 拉取后逐文件三方合并并保留分歧 fork 文件](docs/assets/dsh-session-sync-flow-v5-light.svg)

每次写入同步（`pull` / `push` / `prune --apply`）均先经过确认门（`userQuestions` 或 `approval`，无应答者时 fail-closed）；本地专用工作树独立初始化，不污染外层仓库，git 子进程以 `GIT_TERMINAL_PROMPT=0` 与超时边界运行。

## 命令、工具与界面

| 入口 | 只读 | 需确认 | 作用说明 |
|---|---|---|---|
| `/sync` (`status` / `diff` / `log`) | 是 | 否 | 查看分支、脱敏远端、领先/落后、未提交变更、fork 列表与提交日志 |
| `/sync` (`pull` / `push` / `prune`) | 否 | 是 | 拉取合并（keep-both）、镜像提交推送、预演或清理已提交旧 fork |
| `sync_status` | 是 | 否 | 模型可调用的镜像状态查询工具 |
| `sync_pull` / `sync_push` / `sync_prune` | 否 | 是 | 模型在轮次内可调用的拉取、推送与 fork 清理工具 |

## 配置

以下列出最常用的 8 个核心配置键；全部 27 个配置键、默认值与加密/投影说明见 [docs/configuration.md](docs/configuration.md)。

| 配置键 | 默认值 | 说明 |
|---|---|---|
| `remote` | `''` | 私有 git 远端地址（`pull`/`push` 前必填） |
| `backend` | `'git'` | 同步后端：`git`（明文镜像）或 `encrypted`（`age` 加密） |
| `branch` | `'main'` | 远端分支名 |
| `autoPushOnTurnEnd` | `false` | 每个关闭轮次后自动推送 |
| `pullIntervalMinutes` | `0` | 每 N 分钟周期拉取（`0` 为关闭，最大 `10080`） |
| `cwdMap` | `[]` | 恢复期跨平台 cwd 前缀投影表 `[{from, to}]` |
| `forkRetentionDays` | `0` | 已提交旧 fork 保留天数（`0` 为永久保留） |
| `confirmVia` | `'auto'` | 确认通道：`auto` / `userQuestions` / `approval` |

## 安全边界、权限与已知限制

- **声明权限**：`filesystem:read`、`filesystem:write`、`session-log:read`、`network:git-remote`、`subprocess:git`、`credentials:none`。
- **凭据与脱敏**：插件不保存 git 或 `age` 密钥；输出至模型与日志的远端 URL 凭据与密钥字段全部脱敏，且严格执行路径收容校验（拒绝符号链接与根外路径）。
- **加密边界**：`backend: encrypted` 保护远端会话内容，但 git 元数据（提交时间、路径结构、`encrypted/.enc-manifest.json` 哈希）仍对远端可见，请始终使用私有仓库。
- **确认门前提**：`/sync` 命令在两轮之间运行，若无开放轮次请使用 `confirmVia: userQuestions`，或在轮次内调用 `sync_*` 工具。

## 兼容性

<!-- automd:compat -->
DSH `>=0.4.0-rc.1 <0.5.0-0`（已对齐 `0.4.1-alpha.1` PTC 默认模式：只读 `sync_status` 标注 `isConcurrencySafe`）· Node `^24.22.3 || >=26.13.1` · 协议 `harness-profile` · 许可证 `Apache-2.0` · 最近核验 `dsh-v0.4.1-alpha.1`（2026-12-29）
<!-- /automd:compat -->

## 扩展与进阶

- **跨系统协作**：通过 `cwdMap` 将 `C:\Users\me` 映射为 `/home/me/win`，拉取时自动在本地副本投影路径，推送时还原源首帧字节，不产生多余分叉。
- **定期收敛旧 fork**：设置 `forkRetentionDays: 30` 或运行 `/sync prune --older-than 30 --apply` 清理已提交的旧 fork 文件，历史字节仍保留在 git 提交记录中。

## FAQ

**Q：双端同时修改同一会话会覆盖丢失吗？**
不会。append-only 三方合并会保留本地原路径并将远端版本保存为 `.remote-fork-*` 文件，绝不执行 `force-push`、`reset` 或 `rebase`。

**Q：`backend: encrypted` 缺少 `age` 时会静默明文上传吗？**
插件会显式告警并降级为明文 git，绝不假装已加密；请先通过 `/sync status` 确认无告警再启用推送。

## 生态与互操作

`dsh-session-sync` 是 PerryLink DSH 插件家族成员，可与记忆、备份与工作流插件协同使用。完整 99 个插件目录见 [docs/family.md](docs/family.md)。

## 开发与许可证

```sh
pnpm install
pnpm run check
```

基于 [Apache-2.0](LICENSE) 许可证开源。

<!-- automd:footer -->
<!-- /automd:footer -->
