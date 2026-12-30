// index.mjs — dsh-session-sync 插件入口（唯一 host 面文件）。
//
// 功能：把 DSH 会话存储目录（默认 $DSH_HOME/sessions）作为不透明字节镜像进
// 一个专用 git 工作树并同步到自定义 remote：
// - 默认 git 后端（ctx.subprocess 跑 git；动词白名单 + 绝不强推）；backend 词汇
//   预留端到端加密后端（age/GPG 类），密钥不入仓库（当前配置即响亮失败）。
// - /sync 命令（status|pull|push|diff|log|help；pull/push 走确认门）与
//   sync_pull / sync_push / sync_status 模型工具（操作走审批，轮次内可用）。
// - 冲突裁决：会话日志 append-only —— 双边纯追加/真实分歧一律"本地保留 +
//   远端留存 fork 文件"，绝不静默覆盖（lib/merge.mjs 语义 + 测试）。
// - 自动模式：autoPullOnStart / autoPushOnTurnEnd（turn/end 会话事件）/
//   pullIntervalMinutes（周期拉取；定时与事件全部走 ctx.effect 可逆）。
// - 同步元数据（设备 id、最近推/拉、最近错误）存 ctx.storageDomain 领域
//   'session-sync'。
//
// 只消费公开服务：sessions / commands / storageDomain / subprocess（inject
// 声明），tools 经 ctx.inject 可选注册；userQuestions / approval 可选查找
// （缺失 = 失败关闭）。lib/ 零 DSH 依赖，服务只在边界接线。

import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import Schema from '@deepseek-ai/schemastery'
import { checkSessionLog, KNOWN_SESSION_EVENT_TYPES, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { formatSetupHintText, toStructuredSetupHint, SETUP_HINT_SCHEMA } from './lib/setup-hint.mjs'
import {
  BACKENDS,
  COMMAND_NAME,
  CONFIRM_CHANNELS,
  DEFAULTS,
  IMPORT_MODES,
  LIMITS,
  PLUGIN_NAME,
  SESSION_EVENTS,
  STATE_KEY,
  TOOL_PULL,
  TOOL_PRUNE,
  TOOL_PUSH,
  TOOL_STATUS,
} from './lib/constants.mjs'
import {
  badConfig,
  backendUnsupported,
  messageOf,
  registryUnavailable,
} from './lib/errors.mjs'
import {
  assertNestingSafe,
  resolveRepoDir,
  resolveSessionRoot,
  resolveStoragesRoot,
  sessionIdOfForkPath,
} from './lib/paths.mjs'
import { GitBackend } from './lib/git.mjs'
import { SyncEngine } from './lib/engine.mjs'
import { EncryptedBackend, encryptTree, decryptTree, mergeTrees } from './lib/encrypted.mjs'
import { selectEncryptionMode } from './lib/backend.mjs'
import { detectAge, ageEncrypt, ageDecrypt } from './lib/age.mjs'
import { collectStatus } from './lib/status.mjs'
import { renderDiff, renderPull, renderPrune, renderPush, renderStatus, errorValue } from './lib/render.mjs'
import { confirmSync, hasOpenTurn, makeEventGate, maybeAppendSessionEvent, openTurnFromProjection } from './lib/gate.mjs'
import { sessionSyncDomainSpec } from './lib/domain.mjs'
import { waitForSessionDurability } from './lib/durability.mjs'
import {
  matchCwdMap,
  normalizeCwdMap,
  projectCwd,
  projectKey,
  projectedRelOf,
} from './lib/cwdmap.mjs'
import {
  canonicalizeProjectedFile,
  planRestoreFile,
  readProjectionState,
} from './lib/projection.mjs'
import { readSessionHeader } from './lib/sessionlog.mjs'

export const name = PLUGIN_NAME

/** 必需服务：缺失即加载失败（响亮）。 */
export const inject = ['sessions', 'commands', 'storageDomain', 'subprocess']

/**
 * 宿主 append 是否盖章 ignorable 信封（运行时能力探测）。
 * 在 detached ArraySessionData 上构造 Session（绝不接入宿主持久化，探测
 * 会话不落盘）：追加一条带 { ignorable: true } 的探测事件并回读信封标记。
 * rc.6 的 append 静默丢弃未知选项键；rc.8/rc.2 的 append 对非 surface 类型不接受
 * 信封选项（ignorable 只是读取路径的标记）→ 探测事件均无 ignorable →
 * false（门保持关闭）；
 * append 会盖章 ignorable 信封的宿主 → true（sync/* 以 ignorable 落盘）。
 * @param {import('@deepseek-ai/dsh-session-data').SessionDataService} [sessionData] -
 *   宿主当前挂载的 sessionData 服务：detached 数据只绑定它做 state 读取（append 不落盘，
 *   本探测也不读 state）；缺失时 0.3.0+ 的二参构造无法成立 → 失败关闭（false）。
 * @returns {boolean} 宿主支持 ignorable 信封。
 */
export function probeIgnorableAppend(sessionData) {
  try {
    if (sessionData === undefined) return false
    const id = SessionId('probe-ignorable-append')
    const data = new ArraySessionData(checkSessionLog(id, undefined, undefined, undefined, 'snapshot'), sessionData)
    const session = Session.fromData(data, { mode: 'create' })
    const event = session.append(SESSION_EVENTS.PUSH, {
      sessionId: 'probe',
      ok: true,
      pushed: true,
      head: 'probe',
      // @ts-ignore non-surface append takes no envelope option — probing it is the point.
    }, /** @type {any} */ ({ ignorable: true }))
    return event?.ignorable === true
  } catch {
    return false
  }
}

/**
 * 插件配置（Schemastery，全部可 cordis.yml 覆盖；无硬编码 tunable）。
 * @typedef {object} Config
 * @property {boolean} [enabled] 整体开关；false 时不注册任何东西。
 * @property {string} [backend] 同步后端词汇；只有 'git' 实现，其余（加密后端）预留并响亮失败。
 * @property {string} [sessionRoot] 会话存储根；空 = $DSH_HOME/sessions（两者皆缺响亮失败）。
 * @property {string} [repoDir] 同步 git 工作树根；空 = $DSH_HOME/dsh-session-sync/repo。
 * @property {string} [remote] 远端地址（自定义 remote；pull/push 前必须非空，status/diff 不需要）。
 * @property {string} [branch] 远端分支名（默认 main）。
 * @property {string} [gitBin] git 可执行路径（默认 'git'）。
 * @property {string} [ageBin] age 可执行路径（默认 'age'；backend: encrypted 时探测，缺失降级明文）。
 * @property {string} [ageRecipient] age 收件人（公钥/身份串；空 = 无法加密，降级明文）。
 * @property {string} [ageIdentity] age 身份文件路径（无口令私钥；空 = 无法解密，降级明文）。
 * @property {boolean} [allowPlaintextFallback] 加密后端在 age 不可用或缺少收件人/身份时是否允许显式降级明文（默认 false：失败关闭；仅显式 true 才降级并告警）。
 * @property {boolean} [autoPullOnStart] 挂载时自动拉取一次（配置即授权，不再确认）。
 * @property {boolean} [autoPushOnTurnEnd] 每个 turn/end 后自动推送（配置即授权）。
 * @property {number} [durabilityTimeoutMs] 自动推送前等该会话落盘的上限 ms（宿主 JSONL 有 200ms 批量写窗；0 = 不等待，超时只记日志并继续）。
 * @property {number} [pullIntervalMinutes] 周期自动拉取间隔分钟（0 = 关闭）。
 * @property {'auto'|'userQuestions'|'approval'} [confirmVia] 确认通道（auto 优先 userQuestions）。
 * @property {ReadonlyArray<{from: string, to: string}>} [cwdMap] 恢复期 cwd 投影表（最长前缀优先；未命中的跨平台 cwd 归一到 sessionRoot/--unmapped--）。
 * @property {boolean} [followSessionSymlinks] 镜像时是否跟随 realpath 仍在 sessionRoot 内的符号链接（默认 false）。
 * @property {'all'|'non-archived'} [importMode] 导入模式：all（默认）恢复镜像全部会话；non-archived 只导入未被标记归档的会话（归档会话仍全量备份，up 端不过滤）。
 * @property {number} [forkRetentionDays] fork 保留窗口（天）：0（默认）关闭；> 0 时每次推送前删除超过窗口的已提交 fork（工具/命令仍可随时手动清理）。
 * @property {number} [graceMs] git 子进程终止宽限（ms）。
 * @property {number} [commandTimeoutMs] 单条 git 命令超时（ms）。
 * @property {number} [maxOutputBytes] git 输出单流收集上限（字节）。
 * @property {string} [commitName] 插件提交者名。
 * @property {string} [commitEmail] 插件提交者邮箱。
 * @property {boolean} [registerCommand] 注册 /sync 命令。
 * @property {boolean} [registerTools] tools 服务存在时注册 sync_* 工具。
 * @property {boolean} [repairAfterPull] pull 后补齐宿主派生缓存（标题投影 + workspace 分组），默认 true。
 */
// Service Definition — Config: the plugin's public configuration contract
// (Schemastery schema), validated loudly at load by resolveConfig.
export const Config = Schema.object({
  enabled: Schema.boolean().default(DEFAULTS.ENABLED),
  backend: Schema.union(Object.values(BACKENDS)).default(DEFAULTS.BACKEND),
  sessionRoot: Schema.string().default(DEFAULTS.SESSION_ROOT),
  repoDir: Schema.string().default(DEFAULTS.REPO_DIR),
  remote: Schema.string().default(DEFAULTS.REMOTE),
  branch: Schema.string().default(DEFAULTS.BRANCH),
  gitBin: Schema.string().default(DEFAULTS.GIT_BIN),
  ageBin: Schema.string().default(DEFAULTS.AGE_BIN),
  ageRecipient: Schema.string().default(DEFAULTS.AGE_RECIPIENT),
  ageIdentity: Schema.string().default(DEFAULTS.AGE_IDENTITY),
  allowPlaintextFallback: Schema.boolean().default(DEFAULTS.ALLOW_PLAINTEXT_FALLBACK),
  autoPullOnStart: Schema.boolean().default(DEFAULTS.AUTO_PULL_ON_START),
  autoPushOnTurnEnd: Schema.boolean().default(DEFAULTS.AUTO_PUSH_ON_TURN_END),
  durabilityTimeoutMs: Schema.number().default(DEFAULTS.DURABILITY_TIMEOUT_MS),
  pullIntervalMinutes: Schema.number().default(DEFAULTS.PULL_INTERVAL_MINUTES),
  confirmVia: Schema.union(Object.values(CONFIRM_CHANNELS)).default(DEFAULTS.CONFIRM_VIA),
  cwdMap: Schema.array(Schema.object({
    from: Schema.string().required(),
    to: Schema.string().required(),
  })).default([...DEFAULTS.CWD_MAP]),
  followSessionSymlinks: Schema.boolean().default(DEFAULTS.FOLLOW_SESSION_SYMLINKS),
  importMode: Schema.union(Object.values(IMPORT_MODES)).default(DEFAULTS.IMPORT_MODE),
  forkRetentionDays: Schema.number().default(DEFAULTS.FORK_RETENTION_DAYS),
  graceMs: Schema.number().default(DEFAULTS.GRACE_MS),
  commandTimeoutMs: Schema.number().default(DEFAULTS.COMMAND_TIMEOUT_MS),
  maxOutputBytes: Schema.number().default(DEFAULTS.MAX_OUTPUT_BYTES),
  commitName: Schema.string().default(DEFAULTS.COMMIT_NAME),
  commitEmail: Schema.string().default(DEFAULTS.COMMIT_EMAIL),
  registerCommand: Schema.boolean().default(DEFAULTS.REGISTER_COMMAND),
  registerTools: Schema.boolean().default(DEFAULTS.REGISTER_TOOLS),
  repairAfterPull: Schema.boolean().default(DEFAULTS.REPAIR_AFTER_PULL),
})

/**
 * 显式补齐默认 + 加载期校验（非法配置响亮失败）。
 * @param {Partial<Config>|undefined} config - cordis loader 传入的配置。
 * @returns {Required<Config>} 校验后的配置。
 */
export function resolveConfig(config = {}) {
  const resolved = {
    enabled: config.enabled ?? DEFAULTS.ENABLED,
    backend: config.backend ?? DEFAULTS.BACKEND,
    sessionRoot: config.sessionRoot ?? DEFAULTS.SESSION_ROOT,
    repoDir: config.repoDir ?? DEFAULTS.REPO_DIR,
    remote: config.remote ?? DEFAULTS.REMOTE,
    branch: config.branch ?? DEFAULTS.BRANCH,
    gitBin: config.gitBin ?? DEFAULTS.GIT_BIN,
    ageBin: config.ageBin ?? DEFAULTS.AGE_BIN,
    ageRecipient: config.ageRecipient ?? DEFAULTS.AGE_RECIPIENT,
    ageIdentity: config.ageIdentity ?? DEFAULTS.AGE_IDENTITY,
    allowPlaintextFallback: config.allowPlaintextFallback ?? DEFAULTS.ALLOW_PLAINTEXT_FALLBACK,
    autoPullOnStart: config.autoPullOnStart ?? DEFAULTS.AUTO_PULL_ON_START,
    autoPushOnTurnEnd: config.autoPushOnTurnEnd ?? DEFAULTS.AUTO_PUSH_ON_TURN_END,
    durabilityTimeoutMs: config.durabilityTimeoutMs ?? DEFAULTS.DURABILITY_TIMEOUT_MS,
    pullIntervalMinutes: config.pullIntervalMinutes ?? DEFAULTS.PULL_INTERVAL_MINUTES,
    confirmVia: config.confirmVia ?? DEFAULTS.CONFIRM_VIA,
    cwdMap: normalizeCwdMap(config.cwdMap ?? DEFAULTS.CWD_MAP),
    followSessionSymlinks: config.followSessionSymlinks ?? DEFAULTS.FOLLOW_SESSION_SYMLINKS,
    importMode: config.importMode ?? DEFAULTS.IMPORT_MODE,
    forkRetentionDays: config.forkRetentionDays ?? DEFAULTS.FORK_RETENTION_DAYS,
    graceMs: config.graceMs ?? DEFAULTS.GRACE_MS,
    commandTimeoutMs: config.commandTimeoutMs ?? DEFAULTS.COMMAND_TIMEOUT_MS,
    maxOutputBytes: config.maxOutputBytes ?? DEFAULTS.MAX_OUTPUT_BYTES,
    commitName: config.commitName ?? DEFAULTS.COMMIT_NAME,
    commitEmail: config.commitEmail ?? DEFAULTS.COMMIT_EMAIL,
    registerCommand: config.registerCommand ?? DEFAULTS.REGISTER_COMMAND,
    registerTools: config.registerTools ?? DEFAULTS.REGISTER_TOOLS,
    repairAfterPull: config.repairAfterPull ?? DEFAULTS.REPAIR_AFTER_PULL,
  }
  if (resolved.enabled === false) return resolved
  if (!Object.values(BACKENDS).includes(/** @type {any} */ (resolved.backend))) {
    throw backendUnsupported(/** @type {any} */ (resolved.backend))
  }
  if (!Object.values(CONFIRM_CHANNELS).includes(resolved.confirmVia)) {
    throw badConfig(`confirmVia ${JSON.stringify(resolved.confirmVia)} must be one of auto|userQuestions|approval`)
  }
  if (typeof resolved.gitBin !== 'string' || resolved.gitBin.length === 0) {
    throw badConfig('gitBin must be a non-empty string')
  }
  if (typeof resolved.ageBin !== 'string' || resolved.ageBin.length === 0) {
    throw badConfig('ageBin must be a non-empty string')
  }
  if (typeof resolved.ageRecipient !== 'string') {
    throw badConfig('ageRecipient must be a string')
  }
  if (typeof resolved.ageIdentity !== 'string') {
    throw badConfig('ageIdentity must be a string')
  }
  if (typeof resolved.branch !== 'string' || resolved.branch.length === 0 || !/^[A-Za-z0-9._/-]+$/u.test(resolved.branch)) {
    throw badConfig('branch must be a non-empty ref-safe string')
  }
  if (!Number.isFinite(resolved.graceMs) || resolved.graceMs < LIMITS.MIN_GRACE_MS || resolved.graceMs > LIMITS.MAX_GRACE_MS) {
    throw badConfig(`graceMs must be an integer in [${LIMITS.MIN_GRACE_MS}, ${LIMITS.MAX_GRACE_MS}]`)
  }
  if (!Number.isFinite(resolved.commandTimeoutMs) || resolved.commandTimeoutMs < LIMITS.MIN_COMMAND_TIMEOUT_MS || resolved.commandTimeoutMs > LIMITS.MAX_COMMAND_TIMEOUT_MS) {
    throw badConfig(`commandTimeoutMs must be an integer in [${LIMITS.MIN_COMMAND_TIMEOUT_MS}, ${LIMITS.MAX_COMMAND_TIMEOUT_MS}]`)
  }
  if (!Number.isFinite(resolved.maxOutputBytes) || resolved.maxOutputBytes < LIMITS.MIN_MAX_OUTPUT_BYTES || resolved.maxOutputBytes > LIMITS.MAX_MAX_OUTPUT_BYTES) {
    throw badConfig(`maxOutputBytes must be an integer in [${LIMITS.MIN_MAX_OUTPUT_BYTES}, ${LIMITS.MAX_MAX_OUTPUT_BYTES}]`)
  }
  if (!Number.isInteger(resolved.pullIntervalMinutes) || resolved.pullIntervalMinutes < LIMITS.MIN_PULL_INTERVAL_MINUTES || resolved.pullIntervalMinutes > LIMITS.MAX_PULL_INTERVAL_MINUTES) {
    throw badConfig(`pullIntervalMinutes must be an integer in [${LIMITS.MIN_PULL_INTERVAL_MINUTES}, ${LIMITS.MAX_PULL_INTERVAL_MINUTES}]`)
  }
  if (!Number.isInteger(resolved.durabilityTimeoutMs) || resolved.durabilityTimeoutMs < LIMITS.MIN_DURABILITY_TIMEOUT_MS || resolved.durabilityTimeoutMs > LIMITS.MAX_DURABILITY_TIMEOUT_MS) {
    throw badConfig(`durabilityTimeoutMs must be an integer in [${LIMITS.MIN_DURABILITY_TIMEOUT_MS}, ${LIMITS.MAX_DURABILITY_TIMEOUT_MS}]`)
  }
  if (typeof resolved.followSessionSymlinks !== 'boolean') {
    throw badConfig('followSessionSymlinks must be a boolean')
  }
  if (!Object.values(IMPORT_MODES).includes(/** @type {any} */ (resolved.importMode))) {
    throw badConfig(`importMode ${JSON.stringify(resolved.importMode)} must be one of all|non-archived`)
  }
  if (!Number.isInteger(resolved.forkRetentionDays)
    || resolved.forkRetentionDays < 0
    || resolved.forkRetentionDays > LIMITS.MAX_FORK_RETENTION_DAYS) {
    throw badConfig(`forkRetentionDays ${JSON.stringify(resolved.forkRetentionDays)} must be an integer between 0 and ${LIMITS.MAX_FORK_RETENTION_DAYS} (0 disables the retention policy)`)
  }
  if (typeof resolved.commitName !== 'string' || resolved.commitName.trim().length === 0) {
    throw badConfig('commitName must be a non-empty string')
  }
  if (typeof resolved.commitEmail !== 'string' || resolved.commitEmail.trim().length === 0) {
    throw badConfig('commitEmail must be a non-empty string')
  }
  if (resolved.sessionRoot === '' && process.env.DSH_HOME === undefined) {
    throw badConfig('sessionRoot is empty and $DSH_HOME is not set; run under dsh or set sessionRoot explicitly')
  }
  if (resolved.repoDir === '' && process.env.DSH_HOME === undefined) {
    throw badConfig('repoDir is empty and $DSH_HOME is not set; run under dsh or set repoDir explicitly')
  }
  return resolved
}

/**
 * git runner：ctx.subprocess 上的 collect/pipe 封装。
 * binary=true 时 stdout 走原始字节管道（读 blob 必需），否则 collect 文本。
 * @param {import('@deepseek-ai/dsh-subprocess').SubprocessRuntime} subprocess - 宿主子进程服务。
 * @param {object} opts - {gitBin, graceMs, commandTimeoutMs, maxOutputBytes}。
 * @returns {(args: string[], runOpts?: object) => Promise<{code: number, stdout: string|Buffer, stderr: string}>}
 */
export function makeRunGit(subprocess, opts) {
  return async (args, runOpts = {}) => {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(`git ${args[0] ?? ''} timed out after ${opts.commandTimeoutMs}ms`))
    }, opts.commandTimeoutMs)
    const onAbort = () => {
      controller.abort(runOpts.signal?.reason instanceof Error ? runOpts.signal.reason : new Error('sync operation aborted'))
    }
    if (runOpts.signal !== undefined) {
      runOpts.signal.addEventListener('abort', onAbort, { once: true })
    }
    try {
      const executable = await subprocess.resolveExecutable(opts.gitBin, undefined, controller.signal)
      const handle = subprocess.spawn({
        argv: [executable, ...args],
        cwd: runOpts.cwd,
        stdio: {
          stdin: 'ignore',
          stdout: runOpts.binary === true ? 'pipe' : { maxBytes: opts.maxOutputBytes },
          stderr: { maxBytes: opts.maxOutputBytes },
        },
        graceMs: opts.graceMs,
        signal: controller.signal,
        env: {
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
        },
      })
      let raw
      if (runOpts.binary === true) {
        const chunks = []
        for await (const chunk of handle.stdout) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
        raw = Buffer.concat(chunks)
      }
      const outcome = await handle.done
      if (timedOut) {
        throw new Error(`git ${args[0] ?? ''} timed out after ${opts.commandTimeoutMs}ms`)
      }
      if (runOpts.signal?.aborted === true) {
        throw runOpts.signal.reason instanceof Error ? runOpts.signal.reason : new Error('sync operation aborted')
      }
      const stdout = raw ?? handle.collected.stdout.readFrom(0).text
      const stderr = handle.collected.stderr.readFrom(0).text
      return { code: outcome.exitCode ?? (outcome.signal !== null ? 128 : 0), stdout, stderr }
    } finally {
      clearTimeout(timer)
      if (runOpts.signal !== undefined) {
        runOpts.signal.removeEventListener('abort', onAbort)
      }
    }
  }
}

/**
 * age runner：ctx.subprocess 上的 collect 封装（与 makeRunGit 同构）。
 * args 为「含可执行路径的完整 argv」（lib/age.mjs 的 runner 契约），只做文本
 * 输出收集与退出码/超时/取消语义；age 加解密经文件入参（-o out in），无需 stdin。
 * @param {import('@deepseek-ai/dsh-subprocess').SubprocessRuntime} subprocess - 宿主子进程服务。
 * @param {object} opts - {graceMs, commandTimeoutMs, maxOutputBytes}。
 * @returns {(args: string[], runOpts?: object) => Promise<{code: number, stdout: string, stderr: string}>}
 */
export function makeRunAge(subprocess, opts) {
  return async (args, runOpts = {}) => {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(`age ${args[0] ?? ''} timed out after ${opts.commandTimeoutMs}ms`))
    }, opts.commandTimeoutMs)
    const onAbort = () => {
      controller.abort(runOpts.signal?.reason instanceof Error ? runOpts.signal.reason : new Error('sync operation aborted'))
    }
    if (runOpts.signal !== undefined) {
      runOpts.signal.addEventListener('abort', onAbort, { once: true })
    }
    try {
      const executable = await subprocess.resolveExecutable(args[0], undefined, controller.signal)
      const handle = subprocess.spawn({
        argv: [executable, ...args.slice(1)],
        // SubprocessSpawnSpec.cwd is required and validated unconditionally on DSH >= 0.2.2; an
        // undefined cwd aborted every encrypted push/pull with "Cannot read properties of
        // undefined (reading 'includes')" (#34). Fall back to a real directory.
        cwd: typeof runOpts.cwd === 'string' && runOpts.cwd.length > 0 ? runOpts.cwd : process.cwd(),
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: opts.maxOutputBytes },
          stderr: { maxBytes: opts.maxOutputBytes },
        },
        graceMs: opts.graceMs,
        signal: controller.signal,
      })
      const outcome = await handle.done
      if (timedOut) {
        throw new Error(`age ${args[0] ?? ''} timed out after ${opts.commandTimeoutMs}ms`)
      }
      if (runOpts.signal?.aborted === true) {
        throw runOpts.signal.reason instanceof Error ? runOpts.signal.reason : new Error('sync operation aborted')
      }
      const stdout = handle.collected.stdout.readFrom(0).text
      const stderr = handle.collected.stderr.readFrom(0).text
      return { code: outcome.exitCode ?? (outcome.signal !== null ? 128 : 0), stdout, stderr }
    } finally {
      clearTimeout(timer)
      if (runOpts.signal !== undefined) {
        runOpts.signal.removeEventListener('abort', onAbort)
      }
    }
  }
}

/**
 * 工具参数/输出描述（双语）。
 */
const TOOL_TEXT = {
  en: {
    statusDescription: 'Show the session-sync git mirror state: branch, sanitized remote, ahead/behind counts, uncommitted files, fork files from conflicts, and the last pull/push times. Read-only: never confirms, never touches the network.',
    pullDescription: 'Pull remote session changes into the local sync mirror with append-only keep-both merge semantics (local version kept, remote version preserved as fork files — never silently overwritten), and restore mirrored sessions this device is missing even when the remote has nothing new to merge. Never rewrites a session the host holds live. Requires user confirmation.',
    pushDescription: 'Mirror local session files into the sync repo, commit, and push to the configured remote. Never force-pushes; a rejected push reconciles by pulling first and retries once. Requires user confirmation.',
    pruneDescription: 'List or delete fork files (the both-sides-kept copies a conflict leaves in the sync mirror). Dry run by default: reports what would be removed, the age window, and the files kept because they were never committed. With apply: true it deletes them, commits the deletion, and prints the recovery commit — the bytes stay in the mirror history. Requires user confirmation when apply is true.',
  },
}

/** sync_status 工具规范结果（与工具 schema 同构）。 */
/** @typedef {{ok: boolean, branch: string, remote: string, head?: string, remoteHead?: string, ahead: number, behind: number, dirty: string[], forks: string[], diffStat: string, mergeInProgress: boolean, lastCommits: string[], lastPullAt?: number, lastPushAt?: number, lastError?: string, error?: string, skippedSymlinks?: number, skippedSymlinkPaths?: string[], followedSymlinks?: number, cwdMapped?: number, cwdUnmapped?: number, cwdProjectionSkipped?: number, cwdPlaceholder?: string, followSessionSymlinks?: boolean, importMode?: string, archivedFlagged?: number, warnings?: string[]}} StatusValue */
/** @typedef {{ok: boolean, pulled?: boolean, merged?: boolean, adopted?: number, appended?: number, diverged?: number, forks?: string[], head?: string, restored?: number, archivedSkipped?: number, cwdMapped?: number, cwdUnmapped?: number, liveSkipped?: number, keptLive?: string[], error?: string, warnings?: string[]}} PullValue */
/** @typedef {{ok: boolean, pushed?: boolean, head?: string, mirrored?: number, deleted?: number, resurrectSkipped?: number, resurrectSkippedPaths?: string[], remote?: string, skippedSymlinks?: number, skippedSymlinkPaths?: string[], error?: string, warnings?: string[]}} PushValue */

/**
 * sync_status 工具定义（read-only：不确认、不触网）。
 * @param {{status: () => Promise<object>}} engine - 同步引擎（git 或 encrypted 后端同一 surface）。
 * @param {() => Promise<object>} readMeta - 元数据读取。
 * @returns {object} 工具定义。
 */
export function makeSyncStatusTool(engine, readMeta) {
  return defineTool({
    name: TOOL_STATUS,
    description: TOOL_TEXT.en.statusDescription,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          branch: { type: 'string' },
          remote: { type: 'string' },
          head: { type: 'string' },
          remoteHead: { type: 'string' },
          ahead: { type: 'integer' },
          behind: { type: 'integer' },
          dirty: { type: 'array', items: { type: 'string' } },
          forks: { type: 'array', items: { type: 'string' } },
          diffStat: { type: 'string' },
          mergeInProgress: { type: 'boolean' },
          lastCommits: { type: 'array', items: { type: 'string' } },
          lastPullAt: { type: 'integer' },
          lastPushAt: { type: 'integer' },
          lastError: { type: 'string' },
          error: { type: 'string' },
          skippedSymlinks: { type: 'integer' },
          skippedSymlinkPaths: { type: 'array', items: { type: 'string' } },
          followedSymlinks: { type: 'integer' },
          cwdMapped: { type: 'integer' },
          cwdUnmapped: { type: 'integer' },
          cwdProjectionSkipped: { type: 'integer' },
          cwdPlaceholder: { type: 'string' },
          followSessionSymlinks: { type: 'boolean' },
          importMode: { type: 'string' },
          archivedFlagged: { type: 'integer' },
          forkRetentionDays: { type: 'integer' },
          warnings: { type: 'array', items: { type: 'string' } },
          setupHint: SETUP_HINT_SCHEMA,
        },
      },
      render(_args, value) {
        const base = renderStatus(value)
        const hint = value && typeof value === 'object' && 'setupHint' in value && value.setupHint
          ? `\n${formatSetupHintText(/** @type {any} */ (value.setupHint))}`
          : ''
        return [{ type: 'text', text: `${base}${hint}` }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      exec.signal?.throwIfAborted()
      const status = await engine.status()
      /** @type {Record<string, any>} */
      const out = { ...status }
      try {
        const meta = await readMeta()
        // 只合并有值的键：把 undefined 展开进工具结果会让宿主按
        // “value is not lossless JSON” 拒绝整个 sync_status 结果（#29）。
        if (meta.lastPullAt !== undefined) out.lastPullAt = meta.lastPullAt
        if (meta.lastPushAt !== undefined) out.lastPushAt = meta.lastPushAt
        if (meta.lastError !== undefined) out.lastError = meta.lastError
      } catch {
        // ignore meta read errors
      }
      if (!out.ok || !out.remote) {
        out.setupHint = toStructuredSetupHint({
          code: !out.ok ? 'E_SYNC_UNAVAILABLE' : 'E_SYNC_NO_REMOTE',
          summary: !out.ok ? (out.error || '会话同步后端尚未就绪。') : '尚未配置跨设备同步远端仓库（remote 为空）。',
          nextAction: '在 dsh-session-sync 配置中设置 remote（Git 远端或加密同步端）后运行 /sync 验证。',
        })
      }
      // 工具结果必须是 lossless JSON：collectStatus 的 head/remoteHead/error
      // 在空仓库或未配置远端时是 undefined，展开后会让宿主拒绝整个结果。
      for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key]
      return /** @type {any} */ (out)
    },
  })
}

/**
 * sync_pull 工具定义（操作走确认门；execute 尊重 exec.signal）。
 * @param {object} deps - {engine, ctx, confirmVia}。
 * @returns {object} 工具定义。
 */
export function makeSyncPullTool(deps) {
  return defineTool({
    name: TOOL_PULL,
    description: TOOL_TEXT.en.pullDescription,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          pulled: { type: 'boolean' },
          merged: { type: 'boolean' },
          adopted: { type: 'integer' },
          appended: { type: 'integer' },
          diverged: { type: 'integer' },
          forks: { type: 'array', items: { type: 'string' } },
          head: { type: 'string' },
          restored: { type: 'integer' },
          archivedSkipped: { type: 'integer' },
          cwdMapped: { type: 'integer' },
          cwdUnmapped: { type: 'integer' },
          error: { type: 'string' },
          warnings: { type: 'array', items: { type: 'string' } },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: renderPull(value) }]
      },
    },
    isConcurrencySafe: () => false,
    async execute(_args, exec) {
      exec.signal?.throwIfAborted()
      const verdict = await confirmSync(
        { ctx: deps.ctx, confirmVia: deps.confirmVia, action: 'pull', summary: 'Download remote session changes into the local sync mirror (keep-both merge; never overwrites).' },
        exec.agent,
        exec.signal,
      )
      if (!verdict.allowed) {
        return errorValue(verdict.reason ?? 'confirmation failed (fail closed)')
      }
      const result = await deps.engine.pull({ signal: exec.signal })
      if (exec.agent?.session !== null && exec.agent?.session !== undefined) {
        maybeAppendSessionEvent(exec.agent.session, SESSION_EVENTS.PULL, {
          sessionId: exec.agent.session.id,
          ok: result.ok,
          error: result.error,
          pulled: result.pulled,
          merged: result.merged,
          adopted: result.adopted,
          appended: result.appended,
          diverged: result.diverged,
          forks: result.forks,
          restored: result.restored,
          archivedSkipped: result.archivedSkipped,
          head: result.head,
        }, deps.eventGate, (message) => deps.logger.warn(message))
      }
      return result
    },
  })
}

/**
 * sync_push 工具定义（操作走确认门；execute 尊重 exec.signal）。
 * @param {object} deps - {engine, ctx, confirmVia, eventGate, logger}。
 * @returns {object} 工具定义。
 */
export function makeSyncPushTool(deps) {
  return defineTool({
    name: TOOL_PUSH,
    description: TOOL_TEXT.en.pushDescription,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          pushed: { type: 'boolean' },
          head: { type: 'string' },
          mirrored: { type: 'integer' },
          deleted: { type: 'integer' },
          resurrectSkipped: { type: 'integer' },
          resurrectSkippedPaths: { type: 'array', items: { type: 'string' } },
          forkPruned: { type: 'integer' },
          remote: { type: 'string' },
          skippedSymlinks: { type: 'integer' },
          skippedSymlinkPaths: { type: 'array', items: { type: 'string' } },
          error: { type: 'string' },
          warnings: { type: 'array', items: { type: 'string' } },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: renderPush(value) }]
      },
    },
    isConcurrencySafe: () => false,
    async execute(_args, exec) {
      exec.signal?.throwIfAborted()
      const verdict = await confirmSync(
        { ctx: deps.ctx, confirmVia: deps.confirmVia, action: 'push', summary: 'Upload local session changes to the sync remote (commit + push; never force-pushes).' },
        exec.agent,
        exec.signal,
      )
      if (!verdict.allowed) {
        return errorValue(verdict.reason ?? 'confirmation failed (fail closed)')
      }
      const result = await deps.engine.push({ signal: exec.signal })
      if (exec.agent?.session !== null && exec.agent?.session !== undefined) {
        maybeAppendSessionEvent(exec.agent.session, SESSION_EVENTS.PUSH, {
          sessionId: exec.agent.session.id,
          ok: result.ok,
          error: result.error,
          pushed: result.pushed,
          mirrored: result.mirrored,
          deleted: result.deleted,
          head: result.head,
        }, deps.eventGate, (message) => deps.logger.warn(message))
      }
      return result
    },
  })
}

/**
 * sync_prune 工具定义（默认预演；apply 时走确认门）。
 * @param {object} deps - {engine, ctx, confirmVia, eventGate, logger}。
 * @returns {object} 工具定义。
 */
export function makeSyncPruneTool(deps) {
  return defineTool({
    name: TOOL_PRUNE,
    description: TOOL_TEXT.en.pruneDescription,
    parameters: {
      olderThanDays: {
        type: 'number',
        description: 'Age window in days: forks at least this old are candidates. Defaults to the configured forkRetentionDays, or 0 (every fork) when the policy is off. Clamped to 0 or above.',
      },
      apply: {
        type: 'boolean',
        description: 'false (default) lists the candidates; true deletes them, commits the deletion, and reports the recovery commit. Requires user confirmation.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          apply: { type: 'boolean' },
          olderThanDays: { type: 'number' },
          total: { type: 'integer' },
          candidates: { type: 'array', items: { type: 'string' } },
          uncommitted: { type: 'array', items: { type: 'string' } },
          tooNew: { type: 'array', items: { type: 'string' } },
          bytes: { type: 'integer' },
          head: { type: 'string' },
          deleted: { type: 'integer' },
          failed: { type: 'array', items: { type: 'string' } },
          committed: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: renderPrune(value) }]
      },
    },
    isConcurrencySafe: (args) => args?.apply !== true,
    async execute(args, exec) {
      exec.signal?.throwIfAborted()
      const apply = args?.apply === true
      const olderThanDays = typeof args?.olderThanDays === 'number' ? args.olderThanDays : undefined
      if (apply) {
        const verdict = await confirmSync(
          {
            ctx: deps.ctx,
            confirmVia: deps.confirmVia,
            action: 'prune',
            summary: `Delete fork files older than ${olderThanDays ?? 'the configured retention window'}; the bytes stay in the mirror history and the deletion is committed.`,
          },
          exec.agent,
          exec.signal,
        )
        if (!verdict.allowed) {
          return errorValue(verdict.reason ?? 'confirmation failed (fail closed)')
        }
      }
      return deps.engine.pruneForks({ olderThanDays, apply })
    },
  })
}

/**
 * 向 fork 子会话注入冲突通知：说明远端版本已留存为 fork 文件、两边历史
 * 都完整。通知是持久的 user/message（本插件自有的 producer-owned source），
 * 派生历史会投影它。
 *
 * 宿主 0.1.7 起 `MessageSourceMap` 是**可合并扩展的联合**，没有共享的兜底
 * `plugin` kind；`{ kind: 'plugin' }` 已被退役（`session-format-v3-to-v4`
 * 的 `assertV4MessageSources` 直接拒收）。这里声明本插件自己的 kind —— 与
 * `types.d.ts` 的声明合并同名，缺一不可（见 test/source-readback.test.mjs）。
 * @param {import('@deepseek-ai/dsh-session').Session} child - fork 子会话。
 * @param {string[]} forkPaths - 本会话相关 fork 文件路径。
 * @param {string} parentId - 原会话 id。
 */
export function injectForkNotice(child, forkPaths, parentId) {
  const text = [
    'session-sync resolved a cross-device conflict by keeping both sides:',
    `the local lineage of session ${parentId} continues here (this forked session);`,
    'the remote version was preserved as fork file(s):',
    ...forkPaths.slice(0, 10).map(path => `  ${path}`),
    forkPaths.length > 10 ? `  … ${forkPaths.length - 10} more` : '',
    'Both histories are intact in the sync repository; nothing was overwritten.',
  ].filter(line => line.length > 0).join('\n')
  try {
    /** @type {import('@deepseek-ai/dsh-llm').UserMessage} 冲突通知消息（本插件 producer-owned source）。 */
    const notice = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'dsh-session-sync', form: 'notice', summary: 'session-sync conflict fork' },
    })
    child.append('user/message', notice, { surfaceOp: 'append' })
  } catch (error) {
    // 通知是锦上添花：append 失败绝不能把一次成功的拉取变成失败。
    return
  }
}

/**
 * 把 live 源会话在其最后一条事件处 fork 成 store-owned 子会话。
 *
 * T（0.2.3）移除了同步的 `ctx.sessions.fork`：改为 `readonlyView().fork`（异步、
 * 显式 childId、at 必须存在）→ `ctx.sessions.prepare` → `flush` → effect 内
 * enter/announce。空源没有可 fork 的事件，按 R1 新建一个 seeded 空子会话
 * （空 seed + `isSeeded: true`，构造时补 inherited marker），与旧 fork 的空源
 * 语义一致。meta 只继承 cwd（旧 `fork` 也只带 cwd + isSeeded）。
 * @param {import('@deepseek-ai/cordis').Context} ctx - 插件上下文（持有 sessions/sessionData）。
 * @param {import('@deepseek-ai/dsh-session').Session} source - 已在 store 中的 live 源会话。
 * @param {import('@deepseek-ai/dsh-session').SessionId} [childId] - 子会话 id；缺省 `session-<uuid>`。
 * @returns {Promise<import('@deepseek-ai/dsh-session').Session>} 已 announce 的子会话。
 */
export async function forkLiveSession(ctx, source, childId = SessionId(`session-${randomUUID()}`)) {
  const sessionData = ctx.get('sessionData')
  if (sessionData === undefined) {
    throw new Error('sessionData service is unavailable; a session-level fork needs @deepseek-ai/dsh-session-data-persisted')
  }
  const events = source.snapshotEvents()
  const at = events.at(-1)?.seq
  const data = at === undefined
    ? await sessionData.create(childId, {
        isSeeded: true,
        ...(source.header.cwd === undefined ? {} : { cwd: source.header.cwd }),
      }, { seed: [], inheritedEventCount: SessionLogOffset(0) })
    : await source.readonlyView().fork(childId, { at })
  const child = ctx.sessions.prepare(data, { mode: 'create' })
  await data.flush()
  try {
    ctx.effect(function* () {
      const detach = ctx.sessions.enter(child)
      try {
        ctx.sessions.announce(child)
      } catch (error) {
        detach()
        throw error
      }
      yield async () => {
        await data.close().catch(() => {})
        detach()
      }
    }, `${PLUGIN_NAME}.fork-child`)
  } catch (error) {
    await data.close().catch(() => {})
    throw error
  }
  return child
}

/**
 * 插件挂载。enabled:false 时不注册任何东西；非法配置在加载期响亮抛错。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文。
 * @param {Partial<Config>} [config] - 插件配置。
 */
export function apply(ctx, config = {}) {
  if (ctx?.fiber?.isDisposed || ctx?.fiber?.signal?.aborted) return
  const resolved = resolveConfig(config)
  if (resolved.enabled === false) return

  const logger = ctx.logger(PLUGIN_NAME)
  const warn = (message) => logger.warn(message)
  const eventGate = makeEventGate(KNOWN_SESSION_EVENT_TYPES, probeIgnorableAppend(ctx.get('sessionData')))

  const sessionRoot = resolveSessionRoot(resolved.sessionRoot)
  const repoDir = resolveRepoDir(resolved.repoDir)
  assertNestingSafe(sessionRoot, repoDir)
  // 宿主 storages 根：派生缓存（投影缓存 / workspace 分组）的所在，pull 后补齐用。
  // 与 sessionRoot 同源（都挂在 $DSH_HOME 下），但宿主允许两者各自覆盖，因此单独解析。
  const storagesRoot = resolveStoragesRoot(sessionRoot)

  // --- 本机归档集合（导入过滤 + 归档清单发布的边界接线）。
  // 首选宿主已打开的 workspace 领域 global（live 值，免解析文件）；退回 workspace
  // 存储文件 storages/workspace.json 的 global.archivedSessionIds。两者都不可用 →
  // undefined（fail-open：按旧行为全量导入，并只警告一次）。
  const workspaceStorageFile = path.join(path.dirname(sessionRoot), 'storages', 'workspace.json')
  let archiveReaderWarned = false
  const readLocalArchiveSet = async () => {
    try {
      const domain = ctx.storageDomain.get('workspace')
      const handle = domain?.global
      const value = handle?.get()
      const ids = value !== null && typeof value === 'object'
        ? /** @type {{archivedSessionIds?: unknown}} */ (value).archivedSessionIds
        : undefined
      if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === 'string'))
    } catch {
      // 领域读取失败不阻断：退回文件。
    }
    try {
      const raw = await fs.readFile(workspaceStorageFile, 'utf8')
      const parsed = JSON.parse(raw)
      const ids = parsed?.global?.archivedSessionIds
      if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === 'string'))
    } catch {
      // 文件不可用 → 下方一次性告警。
    }
    if (!archiveReaderWarned) {
      archiveReaderWarned = true
      warn('archive status unavailable: neither the workspace domain nor its storage file exposes archivedSessionIds; importMode falls back to importing every session')
    }
    return undefined
  }

  // --- 同步元数据：ctx.storageDomain 领域 'session-sync'（异步打开，操作路径 await）。
  // V2 形态（A02）：effect 在 apply 帧内**同步注册**并持有打开句柄——异步 open 期间
  // 卸载时，disposer 仍会等到 promise 落定后关闭句柄，不会出现「INACTIVE_EFFECT
  // 吞掉注册 ⇒ 域句柄永不关闭」。拒绝显式处理（记录原因 + 一次可见告警），不再用
  // 静默的 `.catch(() => {})` 掩盖。
  /** @type {Promise<object>} 打开后的领域 state 表（消费方各自 await）。 */
  let tablePromise
  ctx.effect(() => {
    const opened = ctx.storageDomain.open(sessionSyncDomainSpec)
    tablePromise = opened.then((domain) => domain.table('state'))
    tablePromise.catch((error) => {
      warn(`storage domain open failed: ${error?.message ?? String(error)}`)
    })
    return () => {
      void opened.then((domain) => domain.close()).catch((error) => {
        warn(`storage domain close failed: ${error?.message ?? String(error)}`)
      })
    }
  }, `${PLUGIN_NAME}.domain.close`)

  /** @type {{deviceId: string, lastPullAt?: number, lastPushAt?: number, lastPushHead?: string, lastError?: string}|undefined} 元数据缓存。 */
  let metaCache
  let metaOps = Promise.resolve()
  const withMeta = (fn) => {
    const run = metaOps.then(fn, fn)
    metaOps = run.then(() => undefined, () => undefined)
    return run
  }

  /** 确保设备 id 已持久化并读入缓存。 */
  async function ensureMeta() {
    if (metaCache !== undefined) return metaCache
    const table = await tablePromise
    let state = await table.get(STATE_KEY)
    if (state === undefined) {
      state = { deviceId: randomUUID() }
      await table.put(STATE_KEY, state)
    }
    metaCache = state
    return state
  }

  /** 元数据补丁（引擎回调；串行写领域）。 */
  function reportMeta(patch) {
    void withMeta(async () => {
      try {
        const current = await ensureMeta()
        const next = { ...current, ...patch }
        // `undefined` 表示删除该键（清空 lastError），而不是写入一个非 JSON 值。
        for (const key of Object.keys(patch)) if (patch[key] === undefined) delete next[key]
        const table = await tablePromise
        await table.put(STATE_KEY, next)
        metaCache = next
      } catch (error) {
        warn(`sync metadata write failed: ${messageOf(error)}`)
      }
    })
  }

  /** 最近错误（引擎回调；串行写领域）。 */
  function reportError(message) {
    reportMeta({ lastError: message.slice(0, 500) })
  }

  // --- git 后端 + 引擎（backend seam：git = 明文，encrypted = age 加密的 git）。
  const git = new GitBackend({
    repoDir,
    remote: resolved.remote,
    branch: resolved.branch,
    commitName: resolved.commitName,
    commitEmail: resolved.commitEmail,
    run: makeRunGit(ctx.subprocess, {
      gitBin: resolved.gitBin,
      graceMs: resolved.graceMs,
      commandTimeoutMs: resolved.commandTimeoutMs,
      maxOutputBytes: resolved.maxOutputBytes,
    }),
    timeoutMs: resolved.commandTimeoutMs,
  })

  const engineDeps = {
    git,
    sessionRoot,
    repoDir,
    remote: resolved.remote,
    branch: resolved.branch,
    deviceId: 'pending',
    cwdMap: resolved.cwdMap,
    followSessionSymlinks: resolved.followSessionSymlinks,
    // 活会话探针（#35/#39）：ctx.sessions.get 只返回宿主当前持有的会话。
    // 持有中的日志绝不在底下重写（seq 游标会过期）或删除（header 会丢）。
    isSessionLive: (sessionId) => ctx.sessions.get(SessionId(sessionId)) !== undefined,
    importMode: resolved.importMode,
    readLocalArchiveSet,
    forkRetentionDays: resolved.forkRetentionDays,
    reportMeta,
    reportError,
    logger,
    onForks: (forkPaths) => handleForks(forkPaths),
    // pull 后补齐派生缓存所需：storages 根（投影缓存/分组所在）+ Context
    // （可选查找 workspaceRegistry）。补齐是纯增益，失败绝不影响 pull。
    storagesRoot,
    ctx,
    repairAfterPull: resolved.repairAfterPull,
  }
  const engine = resolved.backend === BACKENDS.ENCRYPTED
    ? new EncryptedBackend({
        ...engineDeps,
        run: makeRunAge(ctx.subprocess, {
          graceMs: resolved.graceMs,
          commandTimeoutMs: resolved.commandTimeoutMs,
          maxOutputBytes: resolved.maxOutputBytes,
        }),
        ageBin: resolved.ageBin,
        ageRecipient: resolved.ageRecipient,
        ageIdentity: resolved.ageIdentity,
        allowPlaintextFallback: resolved.allowPlaintextFallback,
        timeoutMs: resolved.commandTimeoutMs,
      })
    : new SyncEngine(engineDeps)
  // 设备 id 来自元数据领域；在领域就绪后补齐（fork 命名/设备文件用）。
  void ensureMeta().then((meta) => {
    engine.deviceId = meta.deviceId
  }).catch(error => warn(`sync metadata open failed: ${messageOf(error)}`))

  /** fork 文件产生回调：尝试把冲突会话在会话层面 fork（安全时）。 */
  async function handleForks(forkPaths) {
    const bySession = new Map()
    let unmapped = 0
    for (const forkPath of forkPaths) {
      const sessionId = sessionIdOfForkPath(forkPath)
      if (sessionId === undefined) {
        unmapped += 1
        continue
      }
      const list = bySession.get(sessionId) ?? []
      list.push(forkPath)
      bySession.set(sessionId, list)
    }
    if (unmapped > 0) {
      logger.warn(`sync: ${unmapped} fork path(s) outside the project/session layout were not mapped to a session-level fork (files preserved)`)
    }
    for (const [sessionId, paths] of bySession) {
      const session = ctx.sessions.get(sessionId)
      if (session === undefined) continue
      maybeAppendSessionEvent(session, SESSION_EVENTS.CONFLICT, {
        sessionId: session.id,
        forkPaths: paths,
        diverged: paths.length,
      }, eventGate, warn)
      const openTurn = openTurnFromProjection(ctx, session)
      if (openTurn !== false) {
        // true=轮次进行中；undefined=投影缺席。两者都跳过会话级 fork：拿不到
        // 权威轮次状态时绝不在可能开放的轮次里 fork，fork 文件仍全部保留。
        logger.info(`sync conflict on live session ${sessionId}: ${openTurn === true ? 'turn open' : 'turn state unavailable (turnBoundary projection absent)'}, session-level fork skipped (files preserved as forks)`)
        continue
      }
      try {
        const child = await forkLiveSession(ctx, session)
        injectForkNotice(child, paths, session.id)
        maybeAppendSessionEvent(session, SESSION_EVENTS.CONFLICT, {
          sessionId: session.id,
          forkPaths: paths,
          childSessionId: child.id,
        }, eventGate, warn)
        logger.info(`sync conflict on session ${sessionId}: forked → ${child.id} (both lineages kept)`)
      } catch (error) {
        logger.warn(`sync conflict session fork failed for ${sessionId}: ${messageOf(error)} (fork files preserved)`)
      }
    }
  }

  // Service Provider — /sync 命令注册进宿主 commands 服务；其 handler 是消费面（Consumer）。
  if (resolved.registerCommand) {
    ctx.commands.register({
      name: COMMAND_NAME,
      description: 'Cross-device session sync: status, pull/push the git mirror with keep-both conflict resolution, or diff against the last-fetched remote.',
      input: { hint: '[status | pull | push | diff | prune | log | help]' },
      async handler(invocation) {
        return handleSyncCommand(invocation)
      },
    })
  }

  /**
   * /sync 命令处理器。
   * @param {import('@deepseek-ai/dsh-commands').CommandInvocation} invocation - 命令调用。
   * @returns {Promise<import('@deepseek-ai/dsh-commands').CommandResult>} 命令结果。
   */
  async function handleSyncCommand(invocation) {
    const { agent, rawInput, signal } = invocation
    const session = agent?.session
    const action = rawInput.trim().split(/\s+/u)[0]?.toLowerCase() || 'status'
    try {
      if (action === 'help' || (action !== 'status' && action !== 'pull' && action !== 'push' && action !== 'diff' && action !== 'prune' && action !== 'log')) {
        return {
          kind: 'success',
          text: [
            'sync: usage — /sync [status | pull | push | diff | prune | log | help]',
            '  status  show mirror state (default): branch, remote, ahead/behind, dirty, forks',
            '  pull    fetch + merge remote changes (keep-both; confirms first)',
            '  push    mirror + commit + push local changes (confirms first)',
            '  diff    uncommitted changes + HEAD..remote stat (read-only)',
            '  prune   list or delete fork files: --older-than <days> [--apply] (dry run without --apply)',
            '  log     last commits in the sync repository',
          ].join('\n'),
        }
      }
      if (action === 'status') {
        const status = await engine.status()
        let meta = {}
        try {
          meta = await ensureMeta()
        } catch {
          // 元数据只读失败不阻断状态展示。
        }
        return { kind: status.ok ? 'success' : 'error', text: renderStatus({ ...status, lastPullAt: meta.lastPullAt, lastPushAt: meta.lastPushAt }) }
      }
      if (action === 'diff') {
        const status = await engine.status()
        return { kind: status.ok ? 'success' : 'error', text: renderDiff(status) }
      }
      if (action === 'log') {
        const status = await engine.status()
        const lines = status.lastCommits.length > 0 ? status.lastCommits : ['(no commits yet)']
        return { kind: 'success', text: `sync: last commits in ${repoDir}:\n${lines.map(line => `  ${line}`).join('\n')}` }
      }
      if (action === 'prune') {
        const tokens = rawInput.trim().split(/\s+/u).slice(1)
        /** @type {number|undefined} */
        let olderThanDays
        let apply = false
        for (let index = 0; index < tokens.length; index += 1) {
          const token = tokens[index]
          if (token === '--apply' || token === 'apply') {
            apply = true
          } else if (token === '--older-than' || token === '--days') {
            const value = Number(tokens[index + 1])
            if (Number.isFinite(value) && value >= 0) {
              olderThanDays = value
              index += 1
            }
          } else if (/^\d+$/u.test(token ?? '')) {
            olderThanDays = Number(token)
          }
        }
        if (apply) {
          const verdict = await confirmSync({
            ctx,
            confirmVia: resolved.confirmVia,
            action: 'prune',
            summary: `Delete fork files older than ${olderThanDays ?? (resolved.forkRetentionDays > 0 ? `${resolved.forkRetentionDays} days` : 'any age')} from the sync mirror; the bytes stay in its history and the deletion is committed.`,
          }, agent, signal)
          if (!verdict.allowed) {
            const reason = verdict.reason ?? 'no confirmation answerer (fail closed)'
            logger.info(`sync prune denied (${verdict.channel}: ${reason})`)
            return { kind: 'error', text: `sync: cancelled: ${reason}` }
          }
        }
        const pruned = await engine.pruneForks({ olderThanDays, apply })
        return { kind: pruned.ok ? 'success' : 'error', text: renderPrune(pruned) }
      }
      // pull / push：覆盖性操作必须经确认门（无回答者失败关闭）。
      const summary = action === 'push'
        ? 'Local session files will be mirrored, committed, and pushed to the sync remote (never force-pushed).'
        : 'Remote session changes will be merged into the local mirror with keep-both semantics (local kept, remote preserved as fork files).'
      const verdict = await confirmSync({ ctx, confirmVia: resolved.confirmVia, action, summary }, agent, signal)
      if (!verdict.allowed) {
        const reason = verdict.reason ?? 'no confirmation answerer (fail closed)'
        logger.info(`sync ${action} denied (${verdict.channel}: ${reason})`)
        return { kind: 'error', text: `sync: cancelled: ${reason}` }
      }
      if (action === 'push') {
        const result = await engine.push({ signal })
        if (session !== null && session !== undefined) {
          maybeAppendSessionEvent(session, SESSION_EVENTS.PUSH, {
            sessionId: session.id,
            ok: result.ok,
            error: result.error,
            pushed: result.pushed,
            mirrored: result.mirrored,
            deleted: result.deleted,
            head: result.head,
          }, eventGate, warn)
        }
        return { kind: result.ok ? 'success' : 'error', text: renderPush(result) }
      }
      const result = await engine.pull({ signal })
      if (session !== null && session !== undefined) {
        maybeAppendSessionEvent(session, SESSION_EVENTS.PULL, {
          sessionId: session.id,
          ok: result.ok,
          error: result.error,
          pulled: result.pulled,
          merged: result.merged,
          adopted: result.adopted,
          appended: result.appended,
          diverged: result.diverged,
          forks: result.forks,
          restored: result.restored,
          archivedSkipped: result.archivedSkipped,
          head: result.head,
        }, eventGate, warn)
      }
      return { kind: result.ok ? 'success' : 'error', text: renderPull(result) }
    } catch (error) {
      const message = `sync: ${action || 'status'} failed: ${messageOf(error)}`
      logger.error(message)
      return { kind: 'error', text: message }
    }
  }

  // --- sync_* 模型工具（Consumer；tools 服务存在时才注册，随 fiber 卸载撤销）。
  if (resolved.registerTools) {
    ctx.inject(['tools'], (toolCtx) => {
      if (toolCtx?.fiber?.isDisposed || toolCtx?.fiber?.signal?.aborted) return
      const registerTools = () => {
        const disposers = [
          toolCtx.tools.register(makeSyncStatusTool(engine, ensureMeta)),
          toolCtx.tools.register(makeSyncPullTool({ engine, ctx, confirmVia: resolved.confirmVia, eventGate, logger })),
          toolCtx.tools.register(makeSyncPushTool({ engine, ctx, confirmVia: resolved.confirmVia, eventGate, logger })),
          toolCtx.tools.register(makeSyncPruneTool({ engine, ctx, confirmVia: resolved.confirmVia, eventGate, logger })),
        ]
        return () => {
          for (let i = disposers.length - 1; i >= 0; i--) {
            if (typeof disposers[i] === 'function') disposers[i]()
          }
        }
      }
      if (typeof toolCtx.effect === 'function') {
        toolCtx.effect(registerTools, 'dsh-session-sync: tools')
      } else {
        registerTools()
      }
    })
  }

  // --- 自动模式（全部 effect：事件/定时随插件卸载自动撤销）。
  // 挂载时自动拉取（配置即授权；失败只记日志，绝不阻断启动）。
  if (resolved.autoPullOnStart) {
    ctx.effect(() => {
      void engine.pull().then(result => {
        if (!result.ok) warn(`auto pull failed: ${result.error ?? 'unknown error'}`)
      })
      return () => {}
    }, `${PLUGIN_NAME}.auto-pull-on-start`)
  }

  // turn/end 自动推送（配置即授权；每轮结束先等该会话落盘，再拉快照推送）。
  if (resolved.autoPushOnTurnEnd) {
    // #30：有些宿主（Android/proot 的 DSH Go）不发 session/event；把"监听器已
    // 注册"记进日志，让外部可判断的是宿主事件还是插件注册。
    logger.info(`auto push listener registered (session/event turn/end → push); pullIntervalMinutes=${resolved.pullIntervalMinutes}; durabilityTimeoutMs=${resolved.durabilityTimeoutMs}`)
    let durabilityUnsupportedWarned = false
    const autoPush = async (session) => {
      // 宿主的 JSONL 持久化对 live 事件有 200ms 批量写窗（见 lib/durability.mjs）：
      // 不等这层落盘屏障，镜像就会缺最后一条 turn/end —— 跨设备恢复会看到未闭合
      // 轮次。等待有上限且绝不抛出：超时/失败只记日志，照常推送当前盘上快照。
      const durability = await waitForSessionDurability(session, {
        sessions: ctx.sessions,
        timeoutMs: resolved.durabilityTimeoutMs,
      })
      if (durability.timedOut === true) {
        warn(`auto push: session ${session.id} was not durable within ${resolved.durabilityTimeoutMs}ms; mirroring the current on-disk snapshot`)
      } else if (durability.unsupported === true) {
        if (!durabilityUnsupportedWarned) {
          durabilityUnsupportedWarned = true
          warn('auto push: this host exposes no sessions.flush(); mirroring without a durability wait (host older than 0.2.2)')
        }
      } else if (durability.error !== undefined) {
        warn(`auto push: durability wait failed for session ${session.id}: ${durability.error}; mirroring the current on-disk snapshot`)
      }
      const result = await engine.push()
      maybeAppendSessionEvent(session, SESSION_EVENTS.PUSH, {
        sessionId: session.id,
        ok: result.ok,
        error: result.error,
        pushed: result.pushed,
        mirrored: result.mirrored,
        deleted: result.deleted,
        head: result.head,
      }, eventGate, warn)
      if (!result.ok) warn(`auto push failed: ${result.error ?? 'unknown error'}`)
    }
    const isFiberDead = (fiber) =>
      fiber?.isDisposed === true || (typeof fiber?.isLive === 'boolean' && !fiber.isLive) || fiber?.signal?.aborted === true
    const runFiberTask = (fn) => {
      const fiber = /** @type {any} */ (ctx.fiber)
      if (isFiberDead(fiber)) return Promise.resolve()
      if (typeof fiber?.task === 'function') {
        return Promise.resolve(fiber.task(fn))
      }
      return Promise.resolve().then(fn)
    }
    ctx.on('session/event', (session, event) => {
      const eventFiber = /** @type {any} */ (ctx.fiber)
      if (eventFiber?.isDisposed || eventFiber?.signal?.aborted) return
      if (event.type !== 'turn/end') return
      void runFiberTask(() => autoPush(session)).catch(error => warn(`auto push failed: ${messageOf(error)}`))
    })
  }

  // 周期拉取（pullIntervalMinutes > 0 时；定时器随 fiber 自动撤销，0.4.0-rc.1+ / 0.4.1-alpha.1 优先检查 fiber.isLive 与 fiber.task/signal 保障卸载收尾）。
  if (resolved.pullIntervalMinutes > 0) {
    ctx.effect(() => {
      const timer = setInterval(() => {
        const fiber = /** @type {any} */ (ctx.fiber)
        if (fiber?.isDisposed || (typeof fiber?.isLive === 'boolean' && !fiber.isLive) || fiber?.signal?.aborted) return
        const runPull = () => engine.pull().then(result => {
          if (!result.ok) warn(`periodic pull failed: ${result.error ?? 'unknown error'}`)
        })
        if (typeof fiber?.task === 'function') {
          void Promise.resolve(fiber.task(runPull)).catch(error => warn(`periodic pull failed: ${messageOf(error)}`))
        } else {
          void runPull()
        }
      }, resolved.pullIntervalMinutes * 60_000)
      timer.unref?.()
      return () => clearInterval(timer)
    }, `${PLUGIN_NAME}.periodic-pull`)
  }
}

export {
  // 复用/测试面：引擎、后端、纯函数与词汇。
  GitBackend,
  SyncEngine,
  EncryptedBackend,
  selectEncryptionMode,
  detectAge,
  ageEncrypt,
  ageDecrypt,
  encryptTree,
  decryptTree,
  mergeTrees,
  collectStatus,
  renderPrune,
  renderStatus,
  renderDiff,
  renderPull,
  renderPush,
  confirmSync,
  makeEventGate,
  maybeAppendSessionEvent,
  hasOpenTurn,
  openTurnFromProjection,
  resolveSessionRoot,
  resolveRepoDir,
  resolveStoragesRoot,
  assertNestingSafe,
  sessionSyncDomainSpec,
  registryUnavailable,
  errorValue,
  // 跨平台 cwd 投影（#28）与符号链接诊断（#30）的复用/测试面。
  normalizeCwdMap,
  matchCwdMap,
  projectCwd,
  projectKey,
  projectedRelOf,
  planRestoreFile,
  canonicalizeProjectedFile,
  readProjectionState,
  readSessionHeader,
}
