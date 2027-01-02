# dsh-session-sync

把会话存储镜像成你自己控制的 git 仓库——跨设备同步，冲突两边都留，绝不丢一轮。

![dsh-session-sync 真实 DSH Web UI 截图：Plugins → Installed 插件详情页](assets/dsh-session-sync-plugins-card-2026-12-13.png)

## 一句话能做什么

将 `$DSH_HOME/sessions` 按不透明字节镜像到专用 git 工作树并同步至你自己控制的私有 git 远端，无需第三方云服务；发生分歧时通过 append-only 三方合并保留双方版本（远端版本存为 `.remote-fork-*` 文件），并支持可选 `age` 远端加密与跨平台 `cwdMap` 路径投影。

## 装完后第一句试试

- 输入 `/sync status` 查看镜像分支、脱敏远端、领先/落后计数与未提交变更。
- 在配置好 `remote` 与免交互 SSH Key 后，输入 `/sync pull` 或 `/sync push` 执行双向同步。
- 模型也可在轮次内调用 `sync_status`、`sync_pull`、`sync_push`、`sync_prune` 工具。

## 核心特性

- **不透明字节镜像**：直接搬运会话物理字节，不解析 JSONL/zstd 内容，零额外模型调用开销。
- **Keep-Both + Fork 三方合并**：双端同时修改同一会话时绝不 `force-push` 或静默覆盖，远端版本保存为 `<basename>.remote-fork-<UTC>-<device8>`。
- **可选 `age` 端到端远端加密**：开启 `backend: encrypted` 后在提交前加密为 `encrypted/**/*.age`；缺少 `age` 或密钥时显式告警并降级明文，绝不假装已加密。
- **跨平台 `cwdMap` 与确认门**：支持 Windows ↔ Linux 路径前缀投影恢复；每次写入同步（`pull` / `push` / `prune --apply`）均经确认门（无应答者时 fail-closed）。

## 安装命令

```sh
dsh plugin --profile web add dsh-session-sync
```

## 常用配置项

| 配置键 | 默认值 | 说明 |
|---|---|---|
| `remote` | `''` | 私有 git 远端地址（`pull`/`push` 前必填） |
| `backend` | `'git'` | 同步后端：`git`（明文镜像）或 `encrypted`（`age` 加密） |
| `branch` | `'main'` | 远端分支名 |
| `autoPushOnTurnEnd` | `false` | 每个关闭轮次后自动推送 |
| `pullIntervalMinutes` | `0` | 每 N 分钟周期拉取（`0` 关闭，最大 `10080`） |
| `cwdMap` | `[]` | 恢复期跨平台 cwd 前缀投影表 `[{from, to}]` |
| `forkRetentionDays` | `0` | 已提交旧 fork 保留天数（`0` 永久保留） |
| `confirmVia` | `'auto'` | 确认通道：`auto` / `userQuestions` / `approval` |

完整 27 个配置键说明见 `docs/configuration.md`，开源许可证为 Apache-2.0。
