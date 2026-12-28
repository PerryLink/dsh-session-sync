// types.d.ts — dsh-session-sync 类型契约（会话事件声明合并 + 消息 source 声明合并
// + 配置类型）。

/**
 * 消息 source 的声明合并（宿主 0.1.7 起 `MessageSourceMap` 是 producer-owned 的
 * 可合并扩展联合，没有共享兜底 `plugin` kind）。
 *
 * 为什么必须有这一段：`index.mjs` 里写的是**对象字面量里的字符串**
 * （`source: { kind: 'dsh-session-sync', … }`），只有把本插件的 kind 合进
 * `MessageSourceMap`，`kind` 才落在联合内 ⇒ 改回退役的 `'plugin'` 会触发
 * excess-property/联合不匹配的 `TS2322`。缺了这段，门禁对那一行是**失明**的
 * （`'plugin'` 只是"又一个字符串"）。
 *
 * `ContextFormed` 提供 `form: 'notice'` + `summary` 的分支，语义与原
 * `{ form: 'notice', summary }` 完全一致（行为不变，仅换 kind）。
 * @see test/source-readback.test.mjs —— 运行期读回闸（类型门禁之外的唯一判据）。
 */
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-session-sync': { kind: 'dsh-session-sync' } & import('@deepseek-ai/dsh-llm').ContextFormed
  }
}

// DSH 0.4.0-alpha.3 / 0.4.0-rc.1 将 MessageSourceMap 合并声明来源移至 '@deepseek-ai/dsh-llm/types'。
declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'dsh-session-sync': { kind: 'dsh-session-sync' } & import('@deepseek-ai/dsh-llm').ContextFormed
  }
}

interface SessionSyncEventMap {
    /**
     * 一次推送结果（log-only）。auto 模式（turn/end）与 /sync push、
     * sync_push 工具共用；ok=false 携带结构化错误。
     * 注意：当前宿主构建（KNOWN_SESSION_EVENT_TYPES）尚未收录 sync/*，
     * 运行时经自适应门跳过 append；宿主收录后自动开启（见 README「会话事件」）。
     */
    'sync/push': {
      sessionId: string
      ok: boolean
      error?: string
      pushed?: boolean
      mirrored?: number
      deleted?: number
      head?: string
    }
    /**
     * 一次拉取结果（log-only）。conflict 语义（append-only、keep-both +
     * fork）的关键字段：adopted（仅远端追加，本地未变）、appended（双边
     * 追加）、diverged（非追加分歧）；forks 为留存远端版本的 fork 文件。
     */
    'sync/pull': {
      sessionId: string
      ok: boolean
      error?: string
      pulled?: boolean
      merged?: boolean
      adopted?: number
      appended?: number
      diverged?: number
      forks?: string[]
      restored?: number
      archivedSkipped?: number
      head?: string
    }
    /**
     * 冲突裁决（log-only）：fork 文件路径 + 可选会话级 fork 子会话 id。
     * 会话级 fork 仅在目标会话 live 且无开放轮次时发生（轮次中跳过，
     * 文件级两边保留恒成立）。
     */
    'sync/conflict': {
      sessionId: string
      forkPaths: string[]
      childSessionId?: string
      diverged?: number
    }
}

declare module '@deepseek-ai/dsh-session' {
  interface SessionEventMap extends SessionSyncEventMap {}
}

// T（0.2.3）把 SessionEventMap 定义在 `/types` 子路径并在根 index 里 re-export；
// 根模块的声明合并不会落到 re-export 的接口上，必须同时增强实际定义模块。
declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap extends SessionSyncEventMap {}
}

export interface Config {
  /** 总开关；false 时命令、工具、监听器与自动模式全部卸载。 */
  enabled?: boolean
  /** 同步后端词汇；`git` 明文、`encrypted` age 加密的 git；对象存储为预留占位（配置即响亮失败）。 */
  backend?: 'git' | 'encrypted'
  /** 会话存储根；空 = $DSH_HOME/sessions（两者皆缺加载期响亮失败）。 */
  sessionRoot?: string
  /** 同步 git 工作树根；空 = $DSH_HOME/dsh-session-sync/repo。 */
  repoDir?: string
  /** 远端地址（自定义 remote）；pull/push 前必须非空，status/diff 不需要。 */
  remote?: string
  /** 远端分支名（默认 main）。 */
  branch?: string
  /** git 可执行路径（默认 'git'）。 */
  gitBin?: string
  /** age 可执行路径（默认 'age'；backend: encrypted 时探测，缺失降级明文）。 */
  ageBin?: string
  /** age 收件人（公钥/身份串；空 = 无法加密，降级明文）。 */
  ageRecipient?: string
  /** age 身份文件路径（无口令私钥；空 = 无法解密，降级明文）。 */
  ageIdentity?: string
  /** 挂载时自动拉取一次（配置即授权，不再确认）。 */
  autoPullOnStart?: boolean
  /** 每个 turn/end 后自动推送（配置即授权，不再确认）。 */
  autoPushOnTurnEnd?: boolean
  /**
   * 自动推送前等待该会话落盘的上限（ms；默认 2000，0 = 不等待）。
   * 宿主的 JSONL 持久化对 live 事件有 200ms 批量写窗；等待调用公开的
   * `ctx.sessions.flush(session)` 落盘屏障，超时只记日志并照常推送。
   */
  durabilityTimeoutMs?: number
  /** 周期自动拉取间隔分钟（0 = 关闭；上限 10080）。 */
  pullIntervalMinutes?: number
  /** 确认通道：auto（userQuestions 优先，其次 approval）· userQuestions · approval。 */
  confirmVia?: 'auto' | 'userQuestions' | 'approval'
  /**
   * 恢复期 cwd 投影表（issue #28）：`[{ from, to }]`，最长前缀优先，前缀按
   * 路径段边界匹配。命中时恢复出的会话以 `to` 下的本机路径可见；未命中的
   * 跨平台 cwd 归一到 `<sessionRoot>/--unmapped--` 并以只读视图呈现。
   * 同步仓库里的字节始终保留原设备的 cwd。
   */
  cwdMap?: ReadonlyArray<{ from: string, to: string }>
  /**
   * 镜像时是否跟随符号链接（issue #30；默认 false）。只有 realpath 仍落在
   * sessionRoot 内的链接才会被读取/递归；越界链接一律跳过并在 sync_status 里
   * 报告。默认值保持严格的"绝不跟随"。
   */
  followSessionSymlinks?: boolean
  /**
   * 导入模式（默认 'all'）：'all' 恢复镜像里的全部会话（与旧版一致）；
   * 'non-archived' 只导入未被标记归档的会话。归档状态来自各设备的
   * `status/<deviceId>.json` 清单与本机 workspace 注册表的并集；归档会话
   * 仍然被完整备份（sync up 从不按状态过滤），只是不导入到本机。
   */
  importMode?: 'all' | 'non-archived'
  /**
   * fork 保留窗口（天；默认 0 = 关闭）。> 0 时每次推送前删除超过窗口的
   * **已提交** fork 文件；未提交的 fork 永远留给人工。删除的字节留在镜像
   * 历史里。sync up 仍然全量备份每个会话。
   */
  forkRetentionDays?: number
  /** git 子进程终止宽限（ms；默认 10000）。 */
  graceMs?: number
  /** 单条 git 命令超时（ms；默认 120000）。 */
  commandTimeoutMs?: number
  /** git 输出单流收集上限（字节；默认 262144）。 */
  maxOutputBytes?: number
  /** 插件提交者名。 */
  commitName?: string
  /** 插件提交者邮箱。 */
  commitEmail?: string
  /** 注册 /sync 命令（默认 true）。 */
  registerCommand?: boolean
  /** tools 服务存在时注册 sync_* 工具（默认 true）。 */
  registerTools?: boolean
  /**
   * pull 之后补齐宿主的派生缓存（PR #42；默认 true）：会话标题投影
   * （storages/session_projcache）与 workspace 分组（storages/workspace.json）。
   * 两者不在同步范围内，宿主也不会因新文件出现而自动补齐；补齐只增不改，
   * 失败只记警告，绝不让 pull 失败。
   */
  repairAfterPull?: boolean
}

/** sync_status 工具规范结果。 */
export interface StatusValue {
  ok: boolean
  branch: string
  remote: string
  head?: string
  remoteHead?: string
  ahead: number
  behind: number
  dirty: string[]
  forks: string[]
  diffStat: string
  mergeInProgress: boolean
  lastCommits: string[]
  lastPullAt?: number
  lastPushAt?: number
  lastError?: string
  error?: string
  /** 本次镜像跳过的符号链接数（未镜像；default 严格模式）。 */
  skippedSymlinks?: number
  /** 跳过的符号链接路径样本（最多 20 条）。 */
  skippedSymlinkPaths?: string[]
  /** 本次镜像跟随的根内符号链接数（followSessionSymlinks: true 时）。 */
  followedSymlinks?: number
  /** 恢复期投影到本机 cwd 的会话数。 */
  cwdMapped?: number
  /** 无 cwdMap 命中的跨平台会话数（占位只读视图）。 */
  cwdUnmapped?: number
  /** 无法投影的会话文件数（header 不可解析/旧布局）。 */
  cwdProjectionSkipped?: number
  /** 占位只读视图的目录（`<sessionRoot>/--unmapped--`）。 */
  cwdPlaceholder?: string
  /** 是否开启符号链接跟随（诊断用）。 */
  followSessionSymlinks?: boolean
  /** 当前导入模式（all | non-archived）。 */
  importMode?: string
  /** 合并后标记为归档的会话数（本机集合 + 各设备清单）。 */
  archivedFlagged?: number
  /** fork 保留窗口（天）；0 表示自动清理关闭。 */
  forkRetentionDays?: number
  warnings?: string[]
}

/** sync_pull 工具规范结果。 */
export interface PullValue {
  ok: boolean
  pulled?: boolean
  merged?: boolean
  adopted?: number
  appended?: number
  diverged?: number
  forks?: string[]
  head?: string
  /** 本次写回本机会话库的镜像文件数；远端没有新提交的空闲 pull 也会恢复（#36）。 */
  restored?: number
  /** importMode: non-archived 时因标记归档而未导入的会话文件数。 */
  archivedSkipped?: number
  cwdMapped?: number
  cwdUnmapped?: number
  /** 宿主持有、因此本次未重写的会话文件数（#35；活日志绝不在底下重写）。 */
  liveSkipped?: number
  /** pull 后补齐标题投影缓存的统计（PR #42；repairAfterPull: false 时缺席）。 */
  titlesRepaired?: { created: number, filled: number, skipped: number, failures: string[] }
  /** pull 后补齐 workspace 分组的统计（PR #42；宿主未暴露 registry 时 supported: false）。 */
  groupsRepaired?: { supported: boolean, created: number, attached: number, skipped: number, failures: string[] }
  /** 因会话仍被宿主持有而保留的本机副本路径（#39；活会话日志绝不删除）。 */
  keptLive?: string[]
  error?: string
  warnings?: string[]
}

/** sync_push 工具规范结果。 */
export interface PushValue {
  ok: boolean
  pushed?: boolean
  head?: string
  mirrored?: number
  deleted?: number
  /** 远端已删除、因此本次没有镜像回去的本地文件数（#39 push 侧；不会复活远端删除）。 */
  resurrectSkipped?: number
  /** 上述文件在镜像中的路径样本（≤20）。 */
  resurrectSkippedPaths?: string[]
  remote?: string
  skippedSymlinks?: number
  skippedSymlinkPaths?: string[]
  /** 本次推送前由保留策略自动清理的 fork 文件数。 */
  forkPruned?: number
  error?: string
  warnings?: string[]
}

/** sync_prune 工具规范结果。 */
export interface PruneValue {
  ok: boolean
  /** false = 预演（默认）；true = 已删除并提交。 */
  apply?: boolean
  /** 本次使用的年龄窗口（天）。 */
  olderThanDays?: number
  /** 镜像里的 fork 文件总数。 */
  total?: number
  /** 符合窗口且已提交、将被/已被删除的路径。 */
  candidates?: string[]
  /** 超过窗口但从未提交，因此原样保留的路径。 */
  uncommitted?: string[]
  /** 未超过窗口、保留的路径。 */
  tooNew?: string[]
  bytes?: number
  /** 删除前的 HEAD：恢复点。 */
  head?: string
  deleted?: number
  failed?: string[]
  /** apply 时删后提交的提交 sha。 */
  committed?: string
  error?: string
}
