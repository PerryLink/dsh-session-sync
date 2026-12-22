# dsh-session-sync 完整配置参考

所有可调项均为 Schemastery `Config` 字段，可在 profile patch 中按插件 `id` 覆盖（按 `id` 覆盖会替换整行，请重述所有需要的键）。

| 配置键 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关；`false` 卸载命令、工具、监听器与自动模式 |
| `backend` | `git` | 同步后端：`git`（明文镜像）或 `encrypted`（age 加密镜像内容） |
| `sessionRoot` | `''` | 会话存储根；留空默认 `$DSH_HOME/sessions`（两者皆缺加载失败） |
| `repoDir` | `''` | 同步工作树根；留空默认 `$DSH_HOME/dsh-session-sync/repo` |
| `remote` | `''` | 远端 git 仓库地址（`pull`/`push` 前必须非空；`status`/`diff` 无需） |
| `branch` | `main` | 远端分支名 |
| `gitBin` | `git` | git 可执行文件路径 |
| `ageBin` | `age` | age 可执行路径（`backend: encrypted` 时探测；缺失时告警并降级明文） |
| `ageRecipient` | `''` | age 收件人（公钥/身份串）；留空时无法加密并降级明文 |
| `ageIdentity` | `''` | 无口令 age 私钥文件路径（用于解密）；留空时无法解密并降级明文 |
| `autoPullOnStart` | `false` | 插件挂载时自动拉取一次（配置即授权，不再确认） |
| `autoPushOnTurnEnd` | `false` | 每个关闭轮次后自动推送 |
| `durabilityTimeoutMs` | `2000` | 自动推送前调用 `ctx.sessions.flush` 等待落盘的上限（毫秒）；`0` 表示不等待 |
| `pullIntervalMinutes` | `0` | 每 N 分钟周期拉取（`0` 为关闭，最大 `10080`） |
| `cwdMap` | `[]` | 恢复期 cwd 投影表 `[{from, to}]`（最长前缀优先；未命中跨平台 cwd 归一到 `<sessionRoot>/--unmapped--`） |
| `followSessionSymlinks` | `false` | 是否跟随 realpath 仍在 `sessionRoot` 内的符号链接 |
| `importMode` | `all` | 下行导入过滤：`all` 恢复全部会话；`non-archived` 跳过归档会话（上行始终完整） |
| `forkRetentionDays` | `0` | fork 保留窗口（天）：`0` 保留全部；`N` 在每次推送前清理超过 `N` 天的已提交 fork |
| `confirmVia` | `auto` | 确认通道：`auto`（优先 `userQuestions`，其次 `approval`）、`userQuestions`、`approval` |
| `graceMs` | `10000` | git 进程终止宽限时间（毫秒） |
| `commandTimeoutMs` | `120000` | 单条 git 命令超时上限（毫秒） |
| `maxOutputBytes` | `262144` | 单流收集输出上限（字节） |
| `commitName` | `dsh-session-sync` | 同步提交的 author/committer 名称 |
| `commitEmail` | `dsh-session-sync@localhost` | 同步提交的 author/committer 邮箱 |
| `registerCommand` | `true` | 是否注册 `/sync` 斜杠命令 |
| `registerTools` | `true` | `tools` 服务存在时是否注册 `sync_*` 工具 |
| `repairAfterPull` | `true` | 拉取后补齐派生缓存（标题投影与 workspace 分组），避免新会话显示未命名 |
