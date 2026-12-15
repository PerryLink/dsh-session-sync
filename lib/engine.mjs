// lib/engine.mjs — 同步编排（业务层；DSH 服务经回调注入，本模块零 DSH 依赖）。
//
// 操作语义：
// - push：镜像 → 提交 → push；被拒（远端领先）→ fetch + 拉取调和 → 重推一次；
//   绝不强推。
// - pull：先镜像 + 提交本地（保证合并基点是已提交状态）→ fetch → 三分支合并
//   （lib/merge.mjs 的 append-only 语义）→ 合并提交。冲突双方字节永不丢弃：
//   本地保留原路径，远端留存为 fork 文件。合并之外（含“远端无新提交”）统一
//   执行 restore/prune：镜像里本机缺失的会话在空闲 pull 时也会被补回（#36）。
// - 全部操作经 git.schedule 串行（同一仓库互不穿插）。

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { IMPORT_MODES, MERGE_KINDS, MIRROR_DIR, DEVICE_FILE, UNMAPPED_DIR } from './constants.mjs'
import { planMerge } from './merge.mjs'
import { mirrorSessionRoot, restoreSessionRoot, pruneRestoredSessions, ensureDeviceFile } from './mirror.mjs'
import { collectStatus } from './status.mjs'
import { publishArchiveStatus, readArchiveStatus } from './archive-status.mjs'
import { collectForkFiles, planForkPrune, removeForkFiles } from './fork-retention.mjs'
import { forkFileName } from './paths.mjs'
import { messageOf, SyncError } from './errors.mjs'
import { redactText, sanitizeRemote } from './sanitize.mjs'
import { repairAfterPull } from './repair.mjs'

/**
 * 同步引擎。
 * @typedef {object} EngineDeps
 * @property {import('./git.mjs').GitBackend} git - git 后端。
 * @property {string} sessionRoot - 会话存储根（绝对）。
 * @property {string} repoDir - 同步仓库根（绝对）。
 * @property {string} remote - 远端地址原文（展示时 sanitize）。
 * @property {string} branch - 分支名。
 * @property {string} deviceId - 设备 id（fork 归属）。
 * @property {ReadonlyArray<object>} [cwdMap] - 恢复期 cwd 投影表（最长前缀优先）。
 * @property {boolean} [followSessionSymlinks] - 镜像时是否跟随根内符号链接（#30；默认 false）。
 * @property {(sessionId: string) => boolean} [isSessionLive] - 宿主持有探针（#35/#39）：持有中的会话日志绝不重写、绝不删除；探针缺席时保持旧行为。
 * @property {string} [importMode] - 导入模式：'all'（默认）恢复镜像里的全部会话；'non-archived' 只导入未被标记归档的会话。
 * @property {() => Promise<ReadonlySet<string>|undefined>} [readLocalArchiveSet] - 读取本机归档集合（宿主 workspace 注册表）；不可用返回 undefined（fail-open）。
 * @property {number} [forkRetentionDays] - fork 保留窗口（天）：0（默认）关闭；> 0 时每次推送前删除超过窗口的已提交 fork。 * @property {(patch: object) => void} reportMeta - 元数据补丁回调（index.mjs 写领域）。
 * @property {(message: string) => void} reportError - 最近错误回调（写领域 lastError）。
 * @property {(forkRelPaths: string[]) => void | Promise<void>} onForks - fork 文件产生回调（index.mjs 做会话级 fork + 事件；T 起可为异步）。
 * @property {string} [storagesRoot] - 宿主 storages 根（派生缓存所在；缺省则不补齐）。
 * @property {object} [ctx] - 宿主 Context（可选服务查找用；缺省则跳过分组补齐）。
 * @property {boolean} [repairAfterPull] - pull 后是否补齐标题/分组派生缓存（默认 false）。
 * @property {{debug: Function, info: Function, warn: Function, error: Function}} logger - 日志。
 */
export class SyncEngine {
  /** @type {EngineDeps} */
  #deps

  /** @param {EngineDeps} deps - 依赖。 */
  constructor(deps) {
    this.#deps = deps
  }

  /** 设备 id（fork 文件名后缀；领域就绪后由 index.mjs 补齐）。 */
  set deviceId(value) {
    this.#deps.deviceId = value
  }

  /** 设备短 id（fork 文件名后缀，≤8 位小写十六进制）。 */
  get deviceShort() {
    return this.#deps.deviceId.replaceAll('-', '').slice(0, 8).toLowerCase() || 'unknown'
  }

  /**
   * pull 后置交付：restore/prune 本机会话库 + 补齐派生缓存。
   * 加密后端在自行解密合并后复用同一实现；调用方必须已持有仓库 schedule 锁
   * （与 #pullInternal 内的调用约定一致，不能在这里再次进入 schedule）。
   * @returns {Promise<{settled: object, repair: object}>} restore/prune 与 repair 统计。
   */
  async settleAfterPull() {
    const settled = await this.#restoreAndPrune()
    const repair = await this.#repairDerived()
    return { settled, repair }
  }

  /** 串行执行一次同步操作（同仓库互斥）。 */
  #schedule(fn) {
    return this.#deps.git.schedule(fn)
  }

  /** 失败包装：脱敏 → reportError → 结构化错误结果。 */
  #fail(error) {
    const message = redactText(messageOf(error))
    this.#deps.reportError(message)
    this.#deps.logger.warn(`sync failed: ${message}`)
    return { ok: false, error: message }
  }

  /**
   * 读取本机归档集合；宿主 workspace 注册表不可用时返回 undefined（fail-open）。
   * @returns {Promise<ReadonlySet<string>|undefined>} 归档集合或 undefined。
   */
  async #localArchivedSet() {
    if (typeof this.#deps.readLocalArchiveSet !== 'function') return undefined
    try {
      return await this.#deps.readLocalArchiveSet()
    } catch (error) {
      this.#deps.logger.warn(`archive status read failed: ${messageOf(error)}`)
      return undefined
    }
  }

  /**
   * 发布本机归档清单（sync up 的元数据；不参与会话字节过滤）。
   * @returns {Promise<{changed: boolean, warnings: string[]}>} 是否写入与告警。
   */
  async #publishArchiveStatus() {
    if (typeof this.#deps.readLocalArchiveSet !== 'function') return { changed: false, warnings: [] }
    if (this.#deps.deviceId === undefined || this.#deps.deviceId === 'pending') return { changed: false, warnings: [] }
    const current = await this.#localArchivedSet()
    if (current === undefined) return { changed: false, warnings: [] }
    try {
      const published = await publishArchiveStatus({
        repoDir: this.#deps.repoDir,
        deviceId: this.#deps.deviceId,
        archivedIds: current,
        now: Date.now(),
      })
      return { changed: published.changed, warnings: published.warnings }
    } catch (error) {
      this.#deps.logger.warn(`archive status publish failed: ${messageOf(error)}`)
      return { changed: false, warnings: [messageOf(error)] }
    }
  }

  /**
   * 合并仓库内各设备的归档清单 + 本机实时归档集合。
   * @returns {Promise<{archived: Set<string>, warnings: string[], localAvailable: boolean, statusFiles: number}>} 导入过滤集合。
   */
  async #archiveImportStatus() {
    let merged
    try {
      merged = await readArchiveStatus(this.#deps.repoDir)
    } catch (error) {
      merged = { archived: new Set(), entries: new Map(), files: [], warnings: [messageOf(error)] }
    }
    const warnings = [...merged.warnings]
    const archived = new Set(merged.archived)
    const local = await this.#localArchivedSet()
    if (local !== undefined) for (const id of local) archived.add(id)
    return { archived, warnings, localAvailable: local !== undefined, statusFiles: merged.files.length }
  }

  /** remote 未配置时响亮失败（状态类操作不拦）。 */
  #requireRemote() {
    if (this.#deps.remote === undefined || this.#deps.remote.trim() === '') {
      throw new Error('no sync remote configured — set config.remote (status/diff work without one)')
    }
  }

  /**
   * 镜像 + 提交（push/pull 共用前置）。
   * @returns {Promise<{deviceWritten: boolean, mirror: {mirrored: number, unchanged: number, deleted: string[], forkedPreserved: string[], skippedLinks: string[], resurrectSkipped: string[]}}>}
   */
  // 镜像（不提交）：把 sessionRoot 的字节镜像进工作树 + 确保设备文件。
  // 只写本地工作树，不触网、不确认、不提交。调用方已持有 schedule 锁，
  // 这里绝不能再走 #schedule。
  async #mirrorOnly() {
    const deviceWritten = await ensureDeviceFile(this.#deps.repoDir, DEVICE_FILE, this.#deps.deviceId)
    // push 侧复活防护（#39）：远端删除在镜像里只表现为条目消失，是否“曾经有过”
    // 只能问同步仓库的历史。探针缺失（测试/旧后端）时保持旧行为。
    const git = this.#deps.git
    const wasDeletedFromMirror = typeof git.deletedFromHead === 'function'
      ? async (rels) => {
        // 探针吃仓库相对路径（镜像根是 repoDir/<MIRROR_DIR>）。
        const deleted = await git.deletedFromHead(rels.map(rel => `${MIRROR_DIR}/${rel}`))
        return rels.filter(rel => deleted.has(`${MIRROR_DIR}/${rel}`))
      }
      : undefined
    const mirror = await mirrorSessionRoot({
      sessionRoot: this.#deps.sessionRoot,
      repoDir: this.#deps.repoDir,
      mirrorDir: MIRROR_DIR,
      followSessionSymlinks: this.#deps.followSessionSymlinks === true,
      wasDeletedFromMirror,
    })
    return { deviceWritten, mirror }
  }

  /**
   * 镜像诊断（#28/#30）：跳过/跟随的符号链接、cwd 投影计数与告警。
   * @param {object} mirror - mirrorSessionRoot 产物。
   * @returns {{skippedSymlinks: number, skippedSymlinkPaths: string[], followedSymlinks: number, cwdMapped: number, cwdUnmapped: number, cwdProjectionSkipped: number, cwdPlaceholder: string, followSessionSymlinks: boolean, warnings: string[]}} 诊断。
   */
  #mirrorDiagnostics(mirror) {
    const skipped = Array.isArray(mirror.skippedLinks) ? mirror.skippedLinks : []
    const warnings = []
    if (skipped.length > 0) {
      const sample = skipped.slice(0, 5).join(', ')
      warnings.push(`${skipped.length} file(s) under sessionRoot were skipped as symbolic links and are not mirrored (${sample}${skipped.length > 5 ? ', …' : ''}); set followSessionSymlinks: true to include links whose realpath stays inside sessionRoot`)
    }
    if ((mirror.cwdUnmapped ?? 0) > 0) {
      warnings.push(`${mirror.cwdUnmapped} session(s) with a cross-platform cwd have no cwdMap entry; they are shown read-only under ${path.join(this.#deps.sessionRoot, UNMAPPED_DIR)}`)
    }
    const resurrectSkipped = Array.isArray(mirror.resurrectSkipped) ? mirror.resurrectSkipped : []
    if (resurrectSkipped.length > 0) {
      const sample = resurrectSkipped.slice(0, 5).join(', ')
      warnings.push(`${resurrectSkipped.length} local file(s) were not mirrored because the sync mirror already deleted them (a remote deletion): re-adding them would resurrect a deleted session. They stay on this device only and the remote deletion stands (${sample}${resurrectSkipped.length > 5 ? ', …' : ''})`)
    }
    if (typeof mirror.resurrectProbeError === 'string') {
      warnings.push(`cannot read the mirror deletion history (${mirror.resurrectProbeError}); every local-only file is treated as a possible resurrection and is not pushed (fail closed)`)
    }
    if (typeof mirror.projectionError === 'string') {
      warnings.push(`cwd projection state is unreadable: ${mirror.projectionError}`)
    }
    if ((mirror.cwdProjectionSkipped ?? 0) > 0) {
      warnings.push(`${mirror.cwdProjectionSkipped} projected session file(s) were not canonicalized for push: the mirror body is no longer a byte prefix of the local copy (divergent lineage after the peer compacted/pruned the log, or an unreadable header), so pushing would fabricate a seq-hole log (#38). The local bytes are kept as-is; run a pull and inspect before pushing again`)
    }
    return {
      skippedSymlinks: skipped.length,
      skippedSymlinkPaths: skipped.slice(0, 20),
      followedSymlinks: Array.isArray(mirror.followedLinks) ? mirror.followedLinks.length : 0,
      cwdMapped: mirror.cwdMapped ?? 0,
      cwdUnmapped: mirror.cwdUnmapped ?? 0,
      cwdProjectionSkipped: mirror.cwdProjectionSkipped ?? 0,
      cwdPlaceholder: path.join(this.#deps.sessionRoot, UNMAPPED_DIR),
      followSessionSymlinks: this.#deps.followSessionSymlinks === true,
      warnings,
    }
  }

  /**
   * 计算并（可选）执行一次 fork 清理。调用方已持有 schedule 锁。
   * 只处理镜像目录下、文件名匹配 FORK_NAME_RE、且在 git 索引里的文件：未提交的
   * fork 永远留给人工，因为那不是备份的一部分。合并进行中直接拒绝。
   * @param {{olderThanDays: number, apply: boolean}} options - 窗口与是否执行。
   * @returns {Promise<{ok: boolean, apply: boolean, olderThanDays: number, total: number, candidates: string[], uncommitted: string[], tooNew: string[], bytes: number, head?: string, deleted: number, failed: string[], error?: string}>} 结果。
   */
  async #pruneForksInternal(options) {
    const olderThanDays = Math.max(0, Number(options.olderThanDays) || 0)
    if (await this.#deps.git.mergeInProgress()) {
      return {
        ok: false,
        apply: options.apply === true,
        olderThanDays,
        total: 0,
        candidates: [],
        uncommitted: [],
        tooNew: [],
        bytes: 0,
        deleted: 0,
        failed: [],
        error: 'a merge is in progress in the sync repository; prune after it completes',
      }
    }
    const forks = await collectForkFiles(this.#deps.repoDir, MIRROR_DIR)
    const tracked = await this.#deps.git.lsFiles()
    const head = await this.#deps.git.headSha()
    const plan = planForkPrune({ forks, tracked, now: Date.now(), olderThanDays })
    const base = {
      ok: true,
      apply: options.apply === true,
      olderThanDays,
      total: forks.length,
      candidates: plan.candidates,
      uncommitted: plan.uncommitted,
      tooNew: plan.tooNew,
      bytes: plan.bytes,
      head,
      deleted: 0,
      failed: [],
    }
    if (options.apply !== true || plan.candidates.length === 0) return base
    const removed = await removeForkFiles(this.#deps.repoDir, plan.candidates)
    this.#deps.logger.info(`fork prune: removed ${removed.deleted} file(s) (${plan.bytes} bytes), recovery ${head ?? ''}`)
    return { ...base, deleted: removed.deleted, failed: removed.failed }
  }

  /**
   * 自动保留策略：仅在 forkRetentionDays > 0 时运行；失败只告警，绝不让一次推送失败。
   * @returns {Promise<{deleted: number, bytes: number, warnings: string[]}>} 汇总。
   */
  async #autoPruneForks() {
    const days = Number(this.#deps.forkRetentionDays) || 0
    if (!(days > 0)) return { deleted: 0, bytes: 0, warnings: [] }
    try {
      const result = await this.#pruneForksInternal({ olderThanDays: days, apply: true })
      if (result.ok !== true) return { deleted: 0, bytes: 0, warnings: [result.error ?? 'fork retention skipped'] }
      const warnings = []
      if (result.uncommitted.length > 0) {
        warnings.push(`${result.uncommitted.length} fork file(s) are older than the ${days}-day retention window but were never committed and were left in place for manual review`)
      }
      if (result.deleted > 0) {
        warnings.push(`${result.deleted} fork file(s) older than ${days} days were pruned; the bytes remain in the mirror history at ${result.head ?? 'the previous head'}`)
      }
      return { deleted: result.deleted, bytes: result.bytes, warnings }
    } catch (error) {
      this.#deps.logger.warn(`fork retention skipped: ${messageOf(error)}`)
      return { deleted: 0, bytes: 0, warnings: [messageOf(error)] }
    }
  }

  // 前置镜像 + 提交。调用方（push/pull）已持有 schedule 锁，这里绝不能再走
  // #schedule —— 嵌套 schedule 会在同一 git 链上自锁（fnM 等 fnP 完成、fnP 等 fnM）。
  // 保留策略清扫只在推送时运行（sweepForks: true）：拉取的本地_checkpoint 绝不
  // 静默删除 fork——后台自动拉取也会走这条路径，删除必须发生在用户可见的推送里。
  async #mirrorAndCommit(message, { sweepForks = false } = {}) {
    const { deviceWritten, mirror } = await this.#mirrorOnly()
    const published = await this.#publishArchiveStatus()
    const retention = sweepForks ? await this.#autoPruneForks() : { deleted: 0, bytes: 0, warnings: [] }
    if (deviceWritten || mirror.mirrored > 0 || mirror.deleted.length > 0 || published.changed || retention.deleted > 0) {
      const committed = await this.#deps.git.commitAll(message)
      return { ...mirror, committed, archiveStatusChanged: published.changed, archiveStatusWarnings: published.warnings, forkPruned: retention.deleted, forkPruneBytes: retention.bytes, forkPruneWarnings: retention.warnings }
    }
    return { ...mirror, committed: null, archiveStatusChanged: false, archiveStatusWarnings: published.warnings, forkPruned: 0, forkPruneBytes: 0, forkPruneWarnings: retention.warnings }  }

  /**
   * 状态：先本地初始化 + 镜像（不提交），使未同步的会话变更以"未提交文件"
   * 形式进入 dirty；只写本地工作树，不触网、不确认。
   * @returns {Promise<{ok: boolean, branch?: string, remote?: string, head?: string, remoteHead?: string, ahead: number, behind: number, dirty: string[], forks: string[], diffStat: string, mergeInProgress: boolean, lastCommits: string[], error?: string}>}
   */
  status() {
    return this.#schedule(async () => {
      /** @type {object|undefined} */
      let mirror
      try {
        await fs.mkdir(this.#deps.repoDir, { recursive: true })
        await this.#deps.git.ensureRepo()
        mirror = (await this.#mirrorOnly()).mirror
      } catch {
        // 初始化/镜像失败不阻断状态：collectStatus 会返回带 error 的快照。
      }
      const collected = await collectStatus(this.#deps.git, { branch: this.#deps.branch, remote: this.#deps.remote ?? '' })
      if (mirror === undefined) return collected
      const diagnostics = this.#mirrorDiagnostics(mirror)
      const archive = await this.#archiveImportStatus()
      return {
        ...collected,
        skippedSymlinks: diagnostics.skippedSymlinks,
        skippedSymlinkPaths: diagnostics.skippedSymlinkPaths,
        followedSymlinks: diagnostics.followedSymlinks,
        cwdMapped: diagnostics.cwdMapped,
        cwdUnmapped: diagnostics.cwdUnmapped,
        cwdProjectionSkipped: diagnostics.cwdProjectionSkipped,
        cwdPlaceholder: diagnostics.cwdPlaceholder,
        followSessionSymlinks: diagnostics.followSessionSymlinks,
        importMode: this.#deps.importMode ?? IMPORT_MODES.ALL,
        forkRetentionDays: Number(this.#deps.forkRetentionDays) || 0,
        archivedFlagged: archive.archived.size,
        warnings: [...diagnostics.warnings, ...archive.warnings],      }
    })
  }

  /**
   * 推送：镜像 → 提交 → push；被拒时拉取调和后重推一次。
   * @param {object} [opts] - {signal?: AbortSignal}。
   * @returns {Promise<{ok: boolean, pushed?: boolean, head?: string, mirrored?: number, deleted?: number, resurrectSkipped?: number, resurrectSkippedPaths?: string[], forkPruned?: number, remote?: string, skippedSymlinks?: number, skippedSymlinkPaths?: string[], warnings?: string[], error?: string}>}
   */
  push(opts = {}) {
    return this.#schedule(async () => {
      try {
        this.#requireRemote()
        // git 命令以 repoDir 为 cwd，首次操作前必须保证它存在（cwd 缺失时
        // spawn 静默失败，甚至伪装成 exit 0）。
        await fs.mkdir(this.#deps.repoDir, { recursive: true })
        await this.#deps.git.bootstrap()
        const mirror = await this.#mirrorAndCommit('dsh-session-sync: push snapshot', { sweepForks: true })
        try {
          await this.#deps.git.push({ signal: opts.signal })
        } catch (error) {
          if (!(error instanceof SyncError && error.code === 'PUSH_REJECTED')) {
            throw error
          }
          // 远端领先：先拉取调和（保留双方），再重推一次。
          this.#deps.logger.info('push rejected (remote moved); pulling and reconciling before one retry')
          const pulled = await this.#pullInternal(opts)
          if (!pulled.ok) throw error
          await this.#deps.git.push({ signal: opts.signal })
        }
        const head = await this.#deps.git.headSha()
        this.#deps.reportMeta({ lastPushAt: Date.now(), lastPushHead: head, lastError: undefined })
        this.#deps.logger.info(`sync push ok: head ${head ?? ''} (${mirror.mirrored} mirrored, ${mirror.deleted} deleted, ${mirror.resurrectSkipped.length} resurrection(s) skipped${mirror.archiveStatusChanged === true ? ', archive status published' : ''}${mirror.forkPruned > 0 ? `, ${mirror.forkPruned} fork file(s) pruned` : ''})`)
        const diagnostics = this.#mirrorDiagnostics(mirror)
        return {
          ok: true,
          pushed: true,
          head,
          mirrored: mirror.mirrored,
          deleted: mirror.deleted.length,
          resurrectSkipped: mirror.resurrectSkipped.length,
          resurrectSkippedPaths: mirror.resurrectSkipped.slice(0, 20),
          remote: sanitizeRemote(this.#deps.remote),
          skippedSymlinks: diagnostics.skippedSymlinks,
          skippedSymlinkPaths: diagnostics.skippedSymlinkPaths,
          forkPruned: mirror.forkPruned ?? 0,
          warnings: [...diagnostics.warnings, ...(mirror.forkPruneWarnings ?? [])],
        }
      } catch (error) {
        return this.#fail(error)
      }
    })
  }

  /**
   * 显式 fork 清理（工具/命令的人工入口）。默认只预演（apply: false），
   * apply 时删除计划内的文件并立即提交，删除随下一次推送到达远端。
   * @param {{olderThanDays?: number, apply?: boolean}} [options] - 窗口与是否执行；窗口缺省取配置的保留天数。
   * @returns {Promise<object>} 清理结果（见 #pruneForksInternal）。
   */
  pruneForks(options = {}) {
    return this.#schedule(async () => {
      try {
        // git 命令以 repoDir 为 cwd，首次操作前必须保证它存在。
        await fs.mkdir(this.#deps.repoDir, { recursive: true })
        await this.#deps.git.bootstrap()
        const olderThanDays = options.olderThanDays ?? this.#deps.forkRetentionDays ?? 0
        const result = await this.#pruneForksInternal({ olderThanDays, apply: options.apply === true })
        if (result.ok !== true || result.deleted === 0) return result
        const committed = await this.#deps.git.commitAll(`dsh-session-sync: prune ${result.deleted} fork file(s) older than ${result.olderThanDays}d`)
        return { ...result, committed }
      } catch (error) {
        return this.#fail(error)
      }
    })
  }

  /**
   * 拉取：本地提交 → fetch → 三分支合并（append-only 语义）。
   * @param {object} [opts] - {signal?: AbortSignal}。
   * @returns {Promise<{ok: boolean, pulled?: boolean, merged?: boolean, adopted?: number, appended?: number, diverged?: number, forks?: string[], head?: string, restored?: number, archivedSkipped?: number, cwdMapped?: number, cwdUnmapped?: number, liveSkipped?: number, keptLive?: string[], warnings?: string[], titlesRepaired?: object, groupsRepaired?: object, error?: string}>}
   */
  pull(opts = {}) {
    return this.#schedule(async () => {
      try {
        this.#requireRemote()
        await fs.mkdir(this.#deps.repoDir, { recursive: true })
        await this.#deps.git.bootstrap()
        await this.#mirrorAndCommit('dsh-session-sync: local checkpoint before pull')
        const result = await this.#pullInternal(opts)
        // 成功的拉取清掉上一次的 lastError：它曾经永久保留，让用户按几天前的
        // push 错误排查当前问题（#29）。
        if (result.ok) this.#deps.reportMeta({ lastError: undefined })
        return result
      } catch (error) {
        return this.#fail(error)
      }
    })
  }

  /**
   * 拉取内部步骤（push 重试路径复用；前置已保证仓库存在且本地已提交）。
   * @param {object} [opts] - {signal?: AbortSignal}。
   * @returns {Promise<object>}
   */
  async #pullInternal(opts = {}) {
    const fetched = await this.#deps.git.fetch({ signal: opts.signal })
    if (!fetched) return this.#emptyPull()
    const [head, remoteHead] = [await this.#deps.git.headSha(), await this.#deps.git.remoteHeadSha()]
    if (remoteHead === undefined) return this.#emptyPull()
    if (head === remoteHead) return this.#emptyPull()
    const behind = await this.#deps.git.countCommitsSafe(head, remoteHead)
    if (behind === 0) {
      // 本地领先（远端无新提交）：无拉取内容。
      return this.#emptyPull()
    }
    // 先清掉 stat-dirty：宿主原子写暂存文件会让 git 误判工作树有未提交改动，
    // 从而在 merge 时走 autostash 并失败（#29）。
    await this.#deps.git.refreshIndex()
    const merged = await this.#deps.git.beginMerge(remoteHead)
    if (!merged.inProgress) return this.#emptyPull()
    let result
    if (merged.conflicted) {
      result = await this.#resolveConflicts()
    } else {
      result = { adopted: 0, appended: 0, diverged: 0, forks: [] }
      await this.#deps.git.addAll()
    }
    const newHead = await this.#deps.git.commitMerge()
    const settled = await this.#restoreAndPrune()
    this.#deps.reportMeta({ lastPullAt: Date.now() })
    this.#deps.logger.info(`sync pull ok: merged remote head ${remoteHead} → ${newHead ?? ''} (${result.appended} appended-both, ${result.diverged} diverged, ${result.forks.length} forks, ${settled.restored} restored, ${settled.prunedCount} pulled-deletions, ${settled.liveSkipped} live-skipped)`)
    if (result.forks.length > 0) await this.#deps.onForks(result.forks)
    // pull 之后补齐宿主的派生缓存（标题/分组）。两者都不在同步范围内，且宿主
    // 都不会因新文件出现而自动补齐——不补就是永久的"未命名/未分组"。
    // 补齐失败只记警告，绝不让一次成功的 pull 变成失败。
    const repair = await this.#repairDerived()
    return {
      ok: true,
      pulled: true,
      merged: true,
      adopted: result.adopted,
      appended: result.appended,
      diverged: result.diverged,
      forks: result.forks,
      restored: settled.restored,
      archivedSkipped: settled.archivedSkipped,
      cwdMapped: settled.cwdMapped,
      cwdUnmapped: settled.cwdUnmapped,
      liveSkipped: settled.liveSkipped,
      keptLive: settled.keptLive,
      head: newHead ?? undefined,
      warnings: settled.warnings,
      titlesRepaired: repair.titles,
      groupsRepaired: repair.groups,
    }
  }

  /**
   * 无合并内容的 pull（远端无新提交/远端分支不存在/合并已是最新）。
   *
   * 旧实现只在真的合并了什么之后才 restore/prune，于是空闲 pull 永远不补：镜像
   * 里有、本机会话库没有的会话只能等别的设备再推一次才会回到宿主列表（#36）。
   * restore/prune 本身幂等且带活会话守卫，所以它是 pull 的后置步骤——每条返回
   * 路径（含早退）都要执行。
   * @returns {Promise<object>}
   */
  async #emptyPull() {
    const settled = await this.#restoreAndPrune()
    // 空 pull 同样可能把镜像里的新会话写回本机（#36），所以补齐派生缓存也不能
    // 只在“真的合并了”的路径上跑。
    const repair = await this.#repairDerived()
    this.#deps.reportMeta({ lastPullAt: Date.now() })
    this.#deps.logger.info(`sync pull ok: remote has no new commits (${settled.restored} restored, ${settled.prunedCount} pulled-deletions, ${settled.liveSkipped} live-skipped)`)
    return {
      ok: true,
      pulled: false,
      forks: [],
      adopted: 0,
      appended: 0,
      diverged: 0,
      restored: settled.restored,
      archivedSkipped: settled.archivedSkipped,
      cwdMapped: settled.cwdMapped,
      cwdUnmapped: settled.cwdUnmapped,
      liveSkipped: settled.liveSkipped,
      keptLive: settled.keptLive,
      warnings: settled.warnings,
      titlesRepaired: repair.titles,
      groupsRepaired: repair.groups,
    }
  }

  /**
   * pull 后置步骤：prune（远端已删除、本机副本仍是我方恢复的字节）→ restore
   * （把镜像里的新/变更文件写回本机会话库）。顺序不能反：prune 依赖 restore
   * 状态里的哈希判断“本机副本是否仍是插件写的字节”，而 restore 会刷新该状态。
   *
   * 幂等：内容相同的文件不重写；活会话由 isSessionLive 守卫整段跳过（既不删也
   * 不覆盖，见 #35/#39）。因此可以对每条 pull 路径无条件执行。
   * @returns {Promise<{restored: number, archivedSkipped: number, cwdMapped: number, cwdUnmapped: number, liveSkipped: number, keptLive: string[], prunedCount: number, warnings: string[]}>}
   */
  async #restoreAndPrune() {
    const mirrorRoot = path.join(this.#deps.repoDir, MIRROR_DIR)
    const archive = await this.#archiveImportStatus()
    /** 导入过滤：只有 non-archived 模式才跳过归档会话；'all' 等价旧行为。 */
    const importArchived = this.#deps.importMode === IMPORT_MODES.NON_ARCHIVED
      ? (sessionId) => archive.archived.has(sessionId)
      : undefined
    const pruned = await pruneRestoredSessions({
      repoDir: this.#deps.repoDir,
      mirrorRoot,
      sessionRoot: this.#deps.sessionRoot,
      isSessionLive: this.#deps.isSessionLive,
    })
    const restored = await restoreSessionRoot({
      repoDir: this.#deps.repoDir,
      mirrorRoot,
      sessionRoot: this.#deps.sessionRoot,
      cwdMap: this.#deps.cwdMap ?? [],
      isSessionLive: this.#deps.isSessionLive,
      isSessionArchived: importArchived,
    })
    const warnings = [...archive.warnings]
    if (restored.cwdUnmapped > 0) {
      warnings.push(`${restored.cwdUnmapped} restored session(s) have a cross-platform cwd and no cwdMap entry; they are visible read-only under ${path.join(this.#deps.sessionRoot, UNMAPPED_DIR)}`)
    }
    if (restored.cwdProjectionSkipped > 0) {
      warnings.push(`${restored.cwdProjectionSkipped} session file(s) could not be cwd-projected (unreadable header or legacy layout) and keep the origin device's cwd`)
    }
    if (restored.liveSkipped > 0) {
      warnings.push(`${restored.liveSkipped} session file(s) are held by the host and were left untouched (a live log is never rewritten underneath its writer; a later pull carries them once the session is closed)`)
    }
    if (pruned.keptLive.length > 0) {
      warnings.push(`${pruned.keptLive.length} pulled deletion(s) were kept because the session is live (a live session's log is never deleted; they are pruned on a later pull)`)
    }
    if (restored.archivedSkipped > 0) {
      warnings.push(`${restored.archivedSkipped} session file(s) are flagged archived and were not imported (importMode: non-archived); the mirror still holds them for a later import`)
    }
    if (this.#deps.importMode === IMPORT_MODES.NON_ARCHIVED
      && !archive.localAvailable && archive.statusFiles === 0) {
      warnings.push('importMode: non-archived is set but no archive status is available on this device; every session was imported (fail-open)')
    }
    return {
      restored: restored.restored,
      archivedSkipped: restored.archivedSkipped,
      cwdMapped: restored.cwdMapped,
      cwdUnmapped: restored.cwdUnmapped,
      liveSkipped: restored.liveSkipped,
      keptLive: pruned.keptLive,
      prunedCount: pruned.pruned.length,
      warnings,
    }
  }

  /**
   * pull 之后补齐派生缓存（标题 + 分组）。
   * 未配置 `storagesRoot` 或开关关闭时直接跳过；任何异常都被吞掉并记警告。
   * @returns {Promise<{titles: object|undefined, groups: object|undefined}>} 补齐统计。
   */
  async #repairDerived() {
    if (this.#deps.repairAfterPull !== true || typeof this.#deps.storagesRoot !== 'string') {
      return { titles: undefined, groups: undefined }
    }
    try {
      const stats = await repairAfterPull({
        sessionRoot: this.#deps.sessionRoot,
        storagesRoot: this.#deps.storagesRoot,
        ctx: this.#deps.ctx,
        logger: this.#deps.logger,
      })
      const parts = []
      if (stats.titles !== undefined) {
        parts.push(`${stats.titles.created} title(s) created, ${stats.titles.filled} filled`)
      }
      if (stats.groups !== undefined) {
        if (stats.groups.supported === false) parts.push('grouping skipped (host exposes no workspaceRegistry)')
        else parts.push(`${stats.groups.created} workspace(s) created, ${stats.groups.attached} session(s) attached`)
      }
      if (parts.length > 0) this.#deps.logger.info(`sync: post-pull repair — ${parts.join('; ')}`)
      return stats
    } catch (error) {
      this.#deps.logger.warn(`sync: post-pull repair failed: ${messageOf(error)}`)
      return { titles: undefined, groups: undefined }
    }
  }

  /**
   * 冲突解决：逐路径分类 → ours/theirs 检出 → 远端侧留存为 fork 文件 →
   * 全量暂存（提交由调用方落合并提交）。失败时 abortMerge 恢复。
   *
   * 删除/修改冲突（一侧删除、另一侧修改）同样走 keep-both：git 只为存在的一侧
   * 登记 stage，缺失的一侧按「该侧删除了该文件」解释——删除意图保留，另一侧
   * 按既有规则存续（远端内容仍以 fork 文件留存）。绝不因缺 stage 而中止整次 pull。
   * @returns {Promise<{adopted: number, appended: number, diverged: number, forks: string[]}>}
   */
  async #resolveConflicts() {
    try {
      const conflicts = await this.#deps.git.conflictedPaths()
      const entries = []
      for (const conflict of conflicts) {
        const [base, ours, theirs] = await Promise.all([
          this.#deps.git.readStageBlob('1', conflict.path),
          this.#deps.git.readStageBlob('2', conflict.path),
          this.#deps.git.readStageBlob('3', conflict.path),
        ])
        entries.push({ path: conflict.path, base, ours, theirs })
      }
      const { resolutions, summary } = planMerge(entries)
      /** 路径 → ours/theirs 字节；某侧缺失即该侧删除了该文件（git 不登记其 stage）。 */
      const sides = new Map(entries.map(entry => [entry.path, entry]))
      const forks = []
      const now = new Date()
      // 严格 14 位 UTC 戳（yyyyMMddHHmmss）：与 lib/encrypted.mjs 同口径剔除 ISO
      // 分隔符（`-`/`:`/`T`）后再截断。仅去掉 `-`/`:` 会留下 `T`，使
      // forkFileName 的 /^\d{14}$/ 失配并静默回退到纪元戳。
      const stamp = now.toISOString().replace(/[-:T]/gu, '').slice(0, 14)
      for (const resolution of resolutions) {
        const side = sides.get(resolution.path)
        const hasOurs = side?.ours !== undefined
        const hasTheirs = side?.theirs !== undefined
        const absolute = path.join(this.#deps.repoDir, ...resolution.path.split('/'))
        // `checkout --ours/--theirs` 对缺失的 stage 会失败（`does not have
        // our/their version`），因此每一侧都先看它在冲突里是否存在。
        if (resolution.adoptTheirs) {
          if (hasTheirs) await this.#deps.git.checkoutStage('theirs', resolution.path)
          else await fs.rm(absolute, { force: true })
          continue
        }
        if (resolution.forkTheirs && hasTheirs) {
          // 先取 theirs 工作树字节 → 写 fork 文件 → 再恢复 ours 侧。
          await this.#deps.git.checkoutStage('theirs', resolution.path)
          const content = await fs.readFile(absolute)
          const forkName = forkFileName(path.posix.basename(resolution.path), stamp, this.deviceShort)
          await fs.writeFile(path.join(path.dirname(absolute), forkName), content)
          // ours 缺失＝本地已删除：保留删除，远端内容只以 fork 文件存续。
          if (hasOurs) await this.#deps.git.checkoutStage('ours', resolution.path)
          else await fs.rm(absolute, { force: true })
          const forkRel = path.posix.join(path.posix.dirname(resolution.path), forkName)
          forks.push(forkRel)
          continue
        }
        // 远端已删除（theirs 缺失）：保留本地版本，分歧照常计入 summary.diverged。
        if (hasOurs) await this.#deps.git.checkoutStage('ours', resolution.path)
        else await fs.rm(absolute, { force: true })
      }
      await this.#deps.git.addAll()
      return { adopted: summary.adopted, appended: summary.appended, diverged: summary.diverged, forks }
    } catch (error) {
      try {
        await this.#deps.git.abortMerge()
      } catch {
        // 恢复失败以原始错误为主，恢复失败只记录。
      }
      throw error
    }
  }
}

export { MERGE_KINDS }
