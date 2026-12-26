// lib/constants.mjs — 词汇表与协议常量（零依赖）。

// 插件标识、命令名与工具名。
export const PLUGIN_NAME = 'session-sync'
export const COMMAND_NAME = 'sync'
export const TOOL_PUSH = 'sync_push'
export const TOOL_PULL = 'sync_pull'
export const TOOL_STATUS = 'sync_status'
export const TOOL_PRUNE = 'sync_prune'

// ctx.storageDomain 领域名（同步元数据：设备 id、最近推/拉时间与错误）。
// 下划线命名：storage-domain 的域名正则不允许连字符。
export const DOMAIN_NAME = 'session_sync'

// git 工作树内镜像目录：sessionRoot 的相对镜像落在 <repoDir>/<MIRROR_DIR>/…。
export const MIRROR_DIR = 'sessions'

// 仓库根下的设备身份文件（随机 UUID，提交进仓库供跨设备归属 fork）。
export const DEVICE_FILE = 'device.txt'

// 仓库根下的归档状态目录：每设备一个 status/<deviceId>.json，发布该设备当前
// 归档的会话集合（带 at 时间戳；unarchive 写成 false 墓碑）。它只用于"导入时
// 过滤归档会话"，会话字节本身仍然全量备份（sync up 从不按状态过滤）。
export const ARCHIVE_STATUS_DIR = 'status'
export const ARCHIVE_STATUS_VERSION = 1

// 恢复期 cwd 投影：无 cwdMap 命中的跨平台会话归一到 sessionRoot 下的这个占位
// 目录（可见但只读——只出现在本机索引里，永远不作为推送源）。
export const UNMAPPED_DIR = '--unmapped--'

// 存储领域 state 表的单例键。
export const STATE_KEY = 'singleton'

// 后端词汇：git 为明文传输，encrypted 为 age 加密的 git 传输（镜像内容
// 加密后再推，见 lib/backend.mjs 的 seam 契约与 lib/encrypted.mjs）。
export const BACKENDS = Object.freeze({
  GIT: 'git',
  ENCRYPTED: 'encrypted',
})

// 预留后端（接口占位，尚未实现）：配置即加载期响亮失败（backendUnsupported）。
// 与 git/encrypted 共享同一 seam（status/push/pull 三方法），只是传输介质不同。
export const RESERVED_BACKENDS = Object.freeze({
  OBJECT_STORAGE: 'object-storage',
})

// encrypted 后端在 git 工作树内放置密文镜像的目录名与单个密文文件后缀
// （每会话文件一个 .age 密文；明文镜像 sessions/ 只存在于本地、绝不提交）。
export const ENC_DIR = 'encrypted'
export const ENC_EXT = '.age'

// 增量加密清单（#41）：位于密文树根、随仓库提交的小 JSON，记录每个明文文件
// 相对路径 → 明文 SHA-256。下次加密时哈希未变且密文仍在 → 直接复用密文，
// 不再调用 age（age 输出随机，重加密会让整棵树在 git 里全量变化）。
// 它只暴露「相对路径 + 明文哈希」（路径已由 .age 文件名可见），不含会话字节；
// 旧版客户端不认识它，会把它当 stale 文件清理并全量重加密 → 本端下次运行
// 退化为一次全量重建，不会损坏数据。
export const ENC_MANIFEST_FILE = '.enc-manifest.json'
export const ENC_MANIFEST_VERSION = 1

// Config.confirmVia 的取值。
export const CONFIRM_CHANNELS = Object.freeze({
  AUTO: 'auto',
  USER_QUESTIONS: 'userQuestions',
  APPROVAL: 'approval',
})

// Config.importMode 的取值：all = 恢复镜像里的全部会话（默认；与旧版一致）；
// non-archived = 只导入未被标记为归档的会话。
export const IMPORT_MODES = Object.freeze({
  ALL: 'all',
  NON_ARCHIVED: 'non-archived',
})

// 冲突分类（lib/merge.mjs 三分支合并的产物，命令/工具渲染与事件共用）。
export const MERGE_KINDS = Object.freeze({
  IDENTICAL: 'identical',
  OURS_ONLY: 'ours-only',
  THEIRS_ONLY: 'theirs-only',
  APPEND_BOTH: 'append-both',
  DIVERGED: 'diverged',
})

// 会话事件类型（插件自有；运行时是否 append 取决于宿主是否收录该类型，
// 或宿主 append 是否支持 ignorable 信封，见 lib/gate.mjs 的自适应门）。
export const SESSION_EVENTS = Object.freeze({
  PUSH: 'sync/push',
  PULL: 'sync/pull',
  CONFLICT: 'sync/conflict',
})

// 领域错误码（稳定、可路由）。
export const ERROR_CODES = Object.freeze({
  BAD_CONFIG: 'BAD_CONFIG',
  BACKEND_UNSUPPORTED: 'BACKEND_UNSUPPORTED',
  REGISTRY_UNAVAILABLE: 'REGISTRY_UNAVAILABLE',
  GIT_FAILED: 'GIT_FAILED',
  PUSH_REJECTED: 'PUSH_REJECTED',
  SYNC_DENIED: 'SYNC_DENIED',
  PATH_UNSAFE: 'PATH_UNSAFE',
  AGE_FAILED: 'AGE_FAILED',
})

// fork 文件名模式：<basename>.remote-fork-<UTC 时间戳>-<设备短 id>；镜像与
// 清理永不删除、永不覆盖匹配该模式的文件（两边保留的持久载体）。
export const FORK_NAME_RE = /\.remote-fork-\d{14}-[0-9a-z]{8}(?:\.|$)/iu

// 宿主私有会话产物：会话租约与迁移暂存文件。宿主在会话目录内自建、自清，属于
// 运行时状态而非可同步内容——镜像既不把源侧同名文件复制进工作树，也绝不删除
// 目标侧同名文件（否则一次 pull/commit 会把某设备的瞬时锁状态传播成删除）。
// 名称来源（session-persistence-jsonl）：
// - lease.ts:40  LEASE_FILENAME = 'session.lock'（flock 租约；仅会话打开期间存在）
// - generation.ts:725  `session.migration.<token><suffix>.tmp`（迁移暂存，失败自清）
// - 原子写暂存：`.l2s.<payload>.<hash>.tmp<seq>.<seq>`（宿主写入会话文件时的临时
//   文件；完成即 rename 或删除，同名内容还会被反复重写）。它让工作树长期处于
//   stat-dirty 状态，git merge 会因此走 autostash 并失败（#29）。
// 注意：`session.jsonl` / `session.v<N>.jsonl[.zstd]`（session-format/filename.ts 的
// sessionFormatLogFilename + format.ts 的 logSuffix）是**同步载荷**，不在此列。
export const HOST_ARTIFACT_NAME_RE = /^(?:session\.lock|session\.migration\..+\.tmp|\.l2s\..+)$/u

// 默认值（Config schema 的默认与 DEFAULT_* 常量同源；cordis.yml 可整体覆盖）。
export const DEFAULTS = Object.freeze({
  ENABLED: true,
  BACKEND: BACKENDS.GIT,
  SESSION_ROOT: '',
  REPO_DIR: '',
  REMOTE: '',
  BRANCH: 'main',
  GIT_BIN: 'git',
  AGE_BIN: 'age',
  AGE_RECIPIENT: '',
  AGE_IDENTITY: '',
  // encrypted 后端缺少 age 或密钥时默认 fail-closed 拒绝明文推送；显式设为 true 才允许带警告降级为明文。
  ALLOW_PLAINTEXT_FALLBACK: false,
  AUTO_PULL_ON_START: false,
  AUTO_PUSH_ON_TURN_END: false,
  // 自动推送前等宿主把该会话落盘的上限（ms）；见 lib/durability.mjs。
  DURABILITY_TIMEOUT_MS: 2000,
  PULL_INTERVAL_MINUTES: 0,
  CONFIRM_VIA: CONFIRM_CHANNELS.AUTO,
  IMPORT_MODE: IMPORT_MODES.ALL,
  // fork 保留窗口（天）：0 = 关闭（默认，与旧版一致）；> 0 时每次推送前删除
  // 超过窗口的已提交 fork。删除只影响工作树，字节留在镜像历史里。
  FORK_RETENTION_DAYS: 0,
  CWD_MAP: Object.freeze([]),
  FOLLOW_SESSION_SYMLINKS: false,
  GRACE_MS: 10000,
  COMMAND_TIMEOUT_MS: 120000,
  MAX_OUTPUT_BYTES: 262144,
  COMMIT_NAME: 'dsh-session-sync',
  COMMIT_EMAIL: 'dsh-session-sync@localhost',
  REGISTER_COMMAND: true,
  REGISTER_TOOLS: true,
  // pull 之后补齐宿主的派生缓存（标题投影缓存 + workspace 分组）。
  // 两者都不在同步范围内，且宿主不会因新文件出现而自动补齐：不补就是永久的
  // "未命名/未分组"。默认开启——它只增不改，且失败只记警告不影响 pull。
  REPAIR_AFTER_PULL: true,
})

// 配置字段合法性边界（加载期校验，越界响亮失败）。
export const LIMITS = Object.freeze({
  MIN_GRACE_MS: 1000,
  MAX_GRACE_MS: 2_147_483_647, // SubprocessSpawnSpec.graceMs 上限（Node 定时器上限）。
  MIN_COMMAND_TIMEOUT_MS: 1000,
  MAX_COMMAND_TIMEOUT_MS: 3_600_000,
  MIN_MAX_OUTPUT_BYTES: 4096,
  MAX_MAX_OUTPUT_BYTES: 16 * 1024 * 1024,
  MIN_PULL_INTERVAL_MINUTES: 0,
  MAX_PULL_INTERVAL_MINUTES: 10080,
  // 0 = 不等待（旧行为）；上限与 timer 上限无关，只是别让自动推送被拖太久。
  MIN_DURABILITY_TIMEOUT_MS: 0,
  MAX_DURABILITY_TIMEOUT_MS: 60_000,
  MAX_COMMIT_MESSAGE_LENGTH: 200,
  MAX_DEVICE_ID_LENGTH: 128,
  MAX_ARCHIVE_STATUS_ENTRIES: 100_000,
  MAX_FORK_RETENTION_DAYS: 3650,
})

// git 白名单动词（运行时断言；见 lib/git.mjs 的 ALLOWED_VERBS）。
// 归入 lib/git.mjs 会形成 lib 内循环依赖提示，故这里只放展示用的说明常量。
export const GIT_ENV = Object.freeze({
  // 终端凭据提示会让 git 挂起等待输入；可选锁避免只读原语触发锁竞争。
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
})
