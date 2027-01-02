// lib/encrypted.mjs — age 加密的 git 传输后端（零 DSH 依赖）。
//
// 传输语义（在镜像层之上）：明文镜像只存在于本地工作树 <repoDir>/sessions/
// （.gitignore 忽略、绝不提交）；git 仓库只跟踪 <repoDir>/encrypted/**/*.age
// 密文（每会话文件一个 age 密文）。远端看到的只有密文 + git 元数据（提交信息、
// 文件名结构、.gitignore），绝无明文会话字节。
//
// - push：镜像 → sessions/ → 加密到 encrypted/ → 提交 → push（被拒时拉取调和
//   重推一次，绝不强推）。
// - pull：本地提交检查点 → fetch → 取 merge-base 与远端的密文树解密成明文 →
//   用 lib/merge.mjs 的三分支语义在明文上合并（append-only keep-both + fork）
//   → 重新加密 → 真实双亲 merge 提交并 restore/prune 本机会话库（pull 不自动 push）。
// - 无 age / 缺 recipient / identity：resolve 期降级为明文 git（内部复用
//   SyncEngine），显式警告进入 status/push/pull 结果与日志；绝不静默降级。
// - 加密模式下 age 加解密失败 → AGE_FAILED fail closed，绝不回退明文传输。
// - 增量（#41）：encrypted/.enc-manifest.json 记录每个明文的 SHA-256；哈希未变
//   且密文仍在的文件复用原密文、不调用 age —— age 输出随机，旧实现每次 push
//   重加密整棵树，导致 git 每次全树快照、15 次推送 2.1 GB（issue #41）。

import { createHash } from 'node:crypto'
import { promises as fs, createReadStream } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  BACKENDS,
  ENC_DIR,
  ENC_EXT,
  ENC_MANIFEST_FILE,
  ENC_MANIFEST_VERSION,
  FORK_NAME_RE,
  MERGE_KINDS,
  MIRROR_DIR,
} from './constants.mjs'
import { SyncEngine } from './engine.mjs'
import { mirrorSessionRoot } from './mirror.mjs'
import { classifyPath } from './merge.mjs'
import { detectAge, ageEncrypt, ageDecrypt } from './age.mjs'
import { selectEncryptionMode, BACKEND_MODES } from './backend.mjs'
import { collectStatus } from './status.mjs'
import { forkFileName } from './paths.mjs'
import { messageOf, SyncError } from './errors.mjs'
import { redactText, sanitizeRemote } from './sanitize.mjs'

/** 插件自有引用：记录最近一次已调和（push/pull 后本地与远端一致）的远端头，
 * 作为下一次三方合并的基点（本地历史已真实 merge，但仍保留该显式基点）。 */
const BASE_REF = 'refs/dsh-sync/base'

/** 清单文件大小上限：正常规模（几万会话）只有几十 KB~几 MB；超过即视为
 * 损坏/异常内容（远端提交不可信），按缺失处理并全量重建，避免读爆内存。 */
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024

/** 原子写临时文件序号（同进程内唯一；跨进程由 pid 区分）。 */
let tmpSeq = 0

/**
 * 远端 git tree 是不可信输入：拒绝绝对路径、盘符、空段与 `..` 段，
 * 防止 path.join 把写入/删除带到镜像根之外。
 * @param {string} rel - POSIX 相对路径（允许用反斜杠分隔时同样逐段校验）。
 * @returns {void}
 */
export function assertSafeTreeRel(rel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.includes('\0')) {
    throw new Error(`unsafe tree path: ${JSON.stringify(rel)}`)
  }
  if (rel.startsWith('/') || /^[A-Za-z]:/u.test(rel)) {
    throw new Error(`unsafe tree path: ${JSON.stringify(rel)}`)
  }
  for (const segment of rel.split(/[\\/]/u)) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new Error(`unsafe tree path: ${JSON.stringify(rel)}`)
    }
  }
}

/** 递归枚举 root 下全部常规文件（POSIX 相对路径；符号链接跳过）。 */
async function listRelFiles(root) {
  const files = []
  const walk = async (dir) => {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const absolute = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(absolute)
        continue
      }
      if (entry.isFile()) files.push(path.relative(root, absolute).split(path.sep).join('/'))
    }
  }
  await walk(root)
  return files
}

/** 读整棵树为 Map<rel, Buffer>。 */
async function readTree(root) {
  const map = new Map()
  for (const rel of await listRelFiles(root)) {
    map.set(rel, await fs.readFile(path.join(root, ...rel.split('/'))))
  }
  return map
}

/** 把 Map<rel, Buffer> 写回 root（mkdir -p；删除 map 中不存在的既有文件）。 */
async function writeTree(root, map) {
  for (const rel of await listRelFiles(root)) {
    if (!map.has(rel)) await fs.unlink(path.join(root, ...rel.split('/')))
  }
  for (const [rel, content] of map) {
    assertSafeTreeRel(rel)
    const target = path.join(root, ...rel.split('/'))
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    await fs.writeFile(target, content, { mode: 0o600 })
  }
}

/** 流式计算文件 SHA-256（会话日志可能很大，绝不整文件读入内存）。 */
async function sha256File(filePath) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(filePath), hash)
  return hash.digest('hex')
}

/** path 是否为非空常规文件（完整 age 密文不可能为 0 字节）。 */
async function isNonEmptyFile(filePath) {
  try {
    const stat = await fs.stat(filePath)
    return stat.isFile() && stat.size > 0
  } catch {
    return false
  }
}

/**
 * 读增量加密清单（#41）。缺失、超限、损坏或版本不符一律返回 null —— 调用方
 * 据此全量重建；部分条目格式非法时只丢弃该条目（对应文件重加密），不整份作废。
 * @param {string} encRoot - 密文树根。
 * @returns {Promise<Map<string, string>|null>} 明文相对路径 → SHA-256 十六进制。
 */
async function readEncManifest(encRoot) {
  const manifestPath = path.join(encRoot, ENC_MANIFEST_FILE)
  let raw
  try {
    const stat = await fs.stat(manifestPath)
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES) return null
    raw = await fs.readFile(manifestPath, 'utf8')
  } catch {
    return null
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (parsed.version !== ENC_MANIFEST_VERSION) return null
  const entries = parsed.entries
  if (entries === null || typeof entries !== 'object' || Array.isArray(entries)) return null
  const hashes = new Map()
  for (const [rel, hash] of Object.entries(entries)) {
    if (rel === '' || typeof hash !== 'string' || !/^[0-9a-f]{64}$/u.test(hash)) continue
    hashes.set(rel, hash)
  }
  return hashes
}

/**
 * 原子写清单：临时文件 + rename（崩溃时要么旧清单、要么新清单，绝无半份
 * JSON）。内容与现有文件逐字节相同则不写（避免无谓 mtime/提交抖动）。
 * @param {string} encRoot - 密文树根。
 * @param {Record<string, string>} entries - 明文相对路径 → SHA-256。
 * @returns {Promise<boolean>} 是否真的写入。
 */
async function writeEncManifest(encRoot, entries) {
  const manifestPath = path.join(encRoot, ENC_MANIFEST_FILE)
  const serialized = `${JSON.stringify({ version: ENC_MANIFEST_VERSION, entries })}\n`
  try {
    if (await fs.readFile(manifestPath, 'utf8') === serialized) return false
  } catch {
    // 清单不存在/不可读 → 照常写。
  }
  await fs.mkdir(encRoot, { recursive: true, mode: 0o700 })
  const tmpPath = `${manifestPath}.tmp-${process.pid}-${(tmpSeq += 1)}`
  try {
    await fs.writeFile(tmpPath, serialized, { mode: 0o600 })
    await fs.rename(tmpPath, manifestPath)
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
  return true
}

/**
 * age 加密单文件，先写同目录临时文件再 rename：密文文件「存在」即代表内容
 * 完整，增量复用才敢只凭存在性判定（中断的推送不会留下半份 .age）。
 * @param {object} deps - encryptTree 的依赖对象。
 * @param {string} inPath - 明文路径。
 * @param {string} outPath - 目标密文路径。
 * @returns {Promise<void>}
 */
async function encryptFileAtomic(deps, inPath, outPath) {
  const tmpPath = `${outPath}.tmp-${process.pid}-${(tmpSeq += 1)}`
  try {
    await ageEncrypt(deps.run, {
      ageBin: deps.ageBin,
      recipient: deps.recipient,
      inPath,
      outPath: tmpPath,
      timeoutMs: deps.timeoutMs,
      cwd: deps.cwd,
    })
    await fs.rename(tmpPath, outPath)
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * 加密整棵明文树 → 密文树，增量进行（#41）：
 *
 * - `.enc-manifest.json` 记录 明文相对路径 → 明文 SHA-256；哈希未变且密文仍在
 *   的文件直接复用密文，**不调用 age**（age 输出随机，旧实现每次 push 都重加密
 *   整棵树，git 因此每次全快照）。
 * - 哈希变了/清单缺失/清单损坏 → 重新加密该文件（清单整体缺失即全量一次，
 *   首次 bootstrap 与旧客户端升级路径可接受）。
 * - 明文已消失的密文照旧清理；清单本身加入 expected 集，绝不被当 stale 删除。
 * - 清单原子写、条目按明文相对路径排序 → 字节稳定，内容没变就不重写。
 *
 * @param {string} plainRoot - 明文树根。
 * @param {string} encRoot - 密文树根。
 * @param {object} deps - {run, ageBin, recipient, timeoutMs, cwd?, onStats?}。
 * @returns {Promise<number>} 明文文件数（与旧版返回值语义一致）。
 */
export async function encryptTree(plainRoot, encRoot, deps) {
  const plainFiles = (await listRelFiles(plainRoot)).sort()
  const previous = await readEncManifest(encRoot)
  // expected = 每个明文对应的密文 + 清单本身；其余一律视为 stale 密文删除
  // （保留旧语义：明文删除后密文不残留）。
  const expected = new Set(plainFiles.map(rel => `${rel}${ENC_EXT}`))
  expected.add(ENC_MANIFEST_FILE)
  let removed = 0
  for (const rel of await listRelFiles(encRoot)) {
    if (expected.has(rel)) continue
    await fs.unlink(path.join(encRoot, ...rel.split('/')))
    removed += 1
  }
  await fs.mkdir(encRoot, { recursive: true })
  /** @type {Array<[string, string]>} */
  const pairs = []
  let encrypted = 0
  let reused = 0
  for (const rel of plainFiles) {
    const inPath = path.join(plainRoot, ...rel.split('/'))
    const hash = await sha256File(inPath)
    const encRel = `${rel}${ENC_EXT}`
    const outPath = path.join(encRoot, ...encRel.split('/'))
    if (previous !== null && previous.get(rel) === hash && await isNonEmptyFile(outPath)) {
      reused += 1
    } else {
      await fs.mkdir(path.dirname(outPath), { recursive: true })
      await encryptFileAtomic(deps, inPath, outPath)
      encrypted += 1
    }
    pairs.push([rel, hash])
  }
  await writeEncManifest(encRoot, Object.fromEntries(pairs))
  if (typeof deps.onStats === 'function') {
    deps.onStats({ files: plainFiles.length, encrypted, reused, removed })
  }
  return plainFiles.length
}

/**
 * 解密整棵密文树 → 明文 Map<rel, Buffer>（只读 .age 文件，其余跳过）。
 * @param {string} encRoot - 密文树根。
 * @param {object} deps - {run, ageBin, identity, timeoutMs, cwd?}。
 * @returns {Promise<Map<string, Buffer>>} 明文相对路径 → 内容。
 */
export async function decryptTree(encRoot, deps) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-session-sync-dec-'))
  try {
    const map = new Map()
    let index = 0
    for (const rel of await listRelFiles(encRoot)) {
      if (!rel.endsWith(ENC_EXT)) continue
      const inPath = path.join(encRoot, ...rel.split('/'))
      const outPath = path.join(tmp, `out-${index}`)
      await ageDecrypt(deps.run, {
        ageBin: deps.ageBin,
        identity: deps.identity,
        inPath,
        outPath,
        timeoutMs: deps.timeoutMs,
        cwd: deps.cwd,
      })
      const plainRel = rel.slice(0, -ENC_EXT.length)
      assertSafeTreeRel(plainRel)
      map.set(plainRel, await fs.readFile(outPath))
      index += 1
    }
    return map
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}

/**
 * 明文三方合并（复用 lib/merge.mjs 的 classifyPath 语义）：
 * 以 ours 为底，theirs-only 采纳远端；append-both/diverged 保留 ours + 把 theirs
 * 写为 fork 文件。返回合并后整树与计数。
 * @param {Map<string, Buffer>} base - 合并基点树。
 * @param {Map<string, Buffer>} ours - 本地树。
 * @param {Map<string, Buffer>} theirs - 远端树。
 * @param {string} stamp - fork 文件名 UTC 时间戳（yyyyMMddHHmmss）。
 * @param {string} deviceShort - 设备短 id（fork 归属）。
 * @returns {{merged: Map<string, Buffer>, forks: string[], adopted: number, appended: number, diverged: number}}
 */
export function mergeTrees(base, ours, theirs, stamp, deviceShort) {
  const merged = new Map(ours)
  const forks = []
  let adopted = 0
  let appended = 0
  let diverged = 0
  const keys = new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])
  for (const rel of keys) {
    const remote = theirs.get(rel)
    const verdict = classifyPath(base.get(rel), ours.get(rel), remote)
    // 远端删除（theirs 无字节）是这棵树里唯一「没有远端内容可留存」的分歧：
    // 采纳删除＝从合并树移除，其余＝保留 ours 并计分歧。绝不把 undefined 塞进
    // merged —— writeTree 对每个条目 fs.writeFile，undefined 会直接抛错。
    if (verdict.kind === MERGE_KINDS.THEIRS_ONLY) {
      if (remote === undefined) merged.delete(rel)
      else merged.set(rel, remote)
      adopted += 1
    } else if (verdict.forkTheirs) {
      if (remote === undefined) {
        diverged += 1
      } else {
        const forkRel = path.posix.join(path.posix.dirname(rel), forkFileName(path.posix.basename(rel), stamp, deviceShort))
        merged.set(forkRel, remote)
        forks.push(forkRel)
        if (verdict.kind === MERGE_KINDS.APPEND_BOTH) appended += 1
        else diverged += 1
      }
    }
    // identical / ours-only：保留 ours（已在 merged 中）。
  }
  return { merged, forks, adopted, appended, diverged }
}

/**
 * age 加密的 git 传输后端：对会话镜像内容加密后再推、解密后再合并。
 * 与 SyncEngine 同 surface（status/push/pull + deviceId setter），可作为引擎
 * 直接交给命令/工具/自动模式；无 age 时内部降级为明文 SyncEngine。
 */
export class EncryptedBackend {
  /** @type {import('./git.mjs').GitBackend} */
  #git
  /** @type {SyncEngine} 明文降级引擎（无 age / 缺配置时复用）。 */
  #plain
  /** @type {(args: string[], opts?: object) => Promise<{code: number, stdout: string|Buffer, stderr: string}>} age runner。 */
  #run
  /** @type {string} */
  #ageBin
  /** @type {string} */
  #recipient
  /** @type {string} */
  #identity
  /** @type {number} */
  #timeoutMs
  /** @type {string} */
  #repoDir
  /** @type {string} */
  #sessionRoot
  /** @type {string} */
  #remote
  /** @type {string} */
  #branch
  /** @type {string} */
  #deviceId
  /** @type {(patch: object) => void} */
  #reportMeta
  /** @type {(message: string) => void} */
  #reportError
  /** @type {(forkRelPaths: string[]) => void} */
  #onForks
  /** @type {{debug: Function, info: Function, warn: Function, error: Function}} */
  #logger
  /** @type {ReadonlyArray<object>} 恢复期 cwd 投影表（与明文引擎同一份）。 */
  #cwdMap
  /** @type {boolean} 是否跟随根内符号链接（#30）。 */
  #followSessionSymlinks
  /** @type {boolean} 显式允许降级明文（默认 false，fail-closed）。 */
  #allowPlaintextFallback
  /** @type {string[]} */
  #warnings = []
  /** @type {Promise<{mode: string, warnings: string[]}>|undefined} 惰性探测结果。 */
  #ready

  /**
   * @param {object} deps - {git, sessionRoot, repoDir, remote, branch, deviceId, reportMeta, reportError, onForks, logger, run, ageBin, ageRecipient, ageIdentity, timeoutMs, cwdMap?, followSessionSymlinks?, isSessionLive?}。
   */
  constructor(deps) {
    this.#git = deps.git
    this.#run = deps.run
    this.#ageBin = deps.ageBin
    this.#recipient = deps.ageRecipient
    this.#identity = deps.ageIdentity
    this.#timeoutMs = deps.timeoutMs
    this.#repoDir = deps.repoDir
    this.#sessionRoot = deps.sessionRoot
    this.#remote = deps.remote
    this.#branch = deps.branch
    this.#deviceId = deps.deviceId ?? 'pending'
    this.#reportMeta = deps.reportMeta
    this.#reportError = deps.reportError
    this.#onForks = deps.onForks
    this.#logger = deps.logger
    this.#cwdMap = deps.cwdMap ?? []
    this.#followSessionSymlinks = deps.followSessionSymlinks === true
    this.#allowPlaintextFallback = deps.allowPlaintextFallback === true
    // 转发所有依赖（尤其 importMode/storagesRoot/ctx/repairAfterPull 等），
    // 让加密模式与明文模式共享同一套 restore/prune/repair 语义。
    this.#plain = new SyncEngine({
      ...deps,
      deviceId: deps.deviceId ?? 'pending',
      cwdMap: this.#cwdMap,
      followSessionSymlinks: this.#followSessionSymlinks,
    })
  }

  /** 设备 id（fork 归属；同步转发给明文降级引擎）。 */
  set deviceId(value) {
    this.#deviceId = value
    this.#plain.deviceId = value
  }

  /** 设备短 id（fork 文件名后缀，≤8 位小写十六进制）。 */
  get deviceShort() {
    return this.#deviceId.replaceAll('-', '').slice(0, 8).toLowerCase() || 'unknown'
  }

  /**
   * 显式 fork 清理（同步转发给明文引擎）。encrypted 后端的镜像内容加密，
   * 但 fork 文件名与提交状态仍在明文工作树上，因此同一实现即可。
   * @param {{olderThanDays?: number, apply?: boolean}} [options] - 窗口与是否执行。
   * @returns {Promise<object>} 清理结果。
   */
  async pruneForks(options = {}) {
    const selection = await this.probeMode()
    if (selection.mode === BACKEND_MODES.PLAINTEXT) {
      return { ...(await this.#plain.pruneForks(options)), warnings: this.#warnings }
    }
    return this.#plain.pruneForks(options)
  }

  /**
   * 惰性探测并解析传输模式（首次操作触发，结果缓存）。
   * @returns {Promise<{mode: string, warnings: string[]}>}
   */
  probeMode() {
    if (this.#ready === undefined) {
      this.#ready = (async () => {
        const ageBin = await detectAge(this.#run, this.#ageBin, { timeoutMs: this.#timeoutMs, cwd: this.#repoDir })
        const selection = selectEncryptionMode({
          backend: BACKENDS.ENCRYPTED,
          ageAvailable: ageBin !== null,
          ageRecipient: this.#recipient,
          ageIdentity: this.#identity,
          allowPlaintextFallback: this.#allowPlaintextFallback,
        })
        this.#warnings = selection.warnings
        for (const warning of selection.warnings) {
          const verb = selection.mode === BACKEND_MODES.BLOCKED ? 'blocked (fail-closed)' : 'degraded'
          this.#logger.warn(`session-sync encrypted backend ${verb}: ${warning}`)
        }
        return selection
      })()
    }
    return this.#ready
  }

  /** 串行执行一次加密路径操作（同仓库互斥；明文降级由 SyncEngine 自行串行）。 */
  #schedule(fn) {
    return this.#git.schedule(fn)
  }

  /** 失败包装：脱敏 → reportError → 结构化错误结果（warnings 一并携带）。 */
  #fail(error) {
    const message = redactText(messageOf(error))
    this.#reportError(message)
    this.#logger.warn(`sync failed: ${message}`)
    return { ok: false, error: message, warnings: this.#warnings }
  }

  /** remote 未配置时响亮失败（状态类操作不拦）。 */
  #requireRemote() {
    if (this.#remote === undefined || this.#remote.trim() === '') {
      throw new Error('no sync remote configured — set config.remote (status/diff work without one)')
    }
  }

  /** 镜像 sessionRoot → 明文工作树 sessions/（encrypted 后端不写 device.txt）。 */
  async #mirrorOnly() {
    // push 侧复活防护（#39）：密文树才是提交面，远端删除体现在
    // encrypted/<rel>.age 的提交历史里；明文 sessions/ 被 .gitignore 忽略，
    // 不能当历史判据。
    const encRel = (rel) => `${ENC_DIR}/${rel}${ENC_EXT}`
    const wasDeletedFromMirror = typeof this.#git.deletedFromHead === 'function'
      ? async (rels) => {
        const deleted = await this.#git.deletedFromHead(rels.map(encRel))
        return rels.filter(rel => deleted.has(encRel(rel)))
      }
      : undefined
    return mirrorSessionRoot({
      sessionRoot: this.#sessionRoot,
      repoDir: this.#repoDir,
      mirrorDir: MIRROR_DIR,
      followSessionSymlinks: this.#followSessionSymlinks,
      wasDeletedFromMirror,
    })
  }

  /** 确保 .gitignore（忽略明文 sessions/）与仓库就绪。 */
  async #ensureEncryptedRepo() {
    const gitignore = path.join(this.#repoDir, '.gitignore')
    const content = Buffer.from(`${MIRROR_DIR}/\n`)
    try {
      const existing = await fs.readFile(gitignore)
      if (!existing.equals(content)) await fs.writeFile(gitignore, content)
    } catch {
      await fs.writeFile(gitignore, content)
    }
    await this.#git.bootstrap()
  }

  /**
   * 加密明文 sessions/ → encrypted/（增量：#41；返回明文文件数）。
   * 每次调用把复用/新加密/清理计数打到 debug 日志，便于确认增量是否生效。
   */
  async #encryptMirror() {
    const encRoot = path.join(this.#repoDir, ENC_DIR)
    await fs.mkdir(encRoot, { recursive: true })
    return encryptTree(path.join(this.#repoDir, MIRROR_DIR), encRoot, {
      run: this.#run,
      ageBin: this.#ageBin,
      recipient: this.#recipient,
      timeoutMs: this.#timeoutMs,
      cwd: this.#repoDir,
      onStats: (stats) => {
        this.#logger.debug(`encrypt tree: ${stats.files} plaintext file(s), ${stats.encrypted} encrypted, ${stats.reused} reused, ${stats.removed} stale ciphertext removed`)
      },
    })
  }

  /** 明文工作树里的 fork 文件清单（sessions/ 前缀，排序）。 */
  async #plainForkFiles() {
    const files = await listRelFiles(path.join(this.#repoDir, MIRROR_DIR))
    return files.filter(file => FORK_NAME_RE.test(file.split('/').at(-1) ?? '')).map(file => `${MIRROR_DIR}/${file}`).sort()
  }

  /**
   * 解密某提交的密文树为明文 Map<rel, Buffer>。
   * @param {string} rev - 提交 sha 或引用名。
   * @returns {Promise<Map<string, Buffer>>}
   */
  async #treeAtRev(rev) {
    const files = (await this.#git.listFilesAtRev(rev)).filter(rel => rel.startsWith(`${ENC_DIR}/`) && rel.endsWith(ENC_EXT))
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-session-sync-tree-'))
    try {
      const map = new Map()
      let index = 0
      for (const rel of files) {
        const blob = await this.#git.readFileAtRev(rev, rel)
        if (blob === undefined) continue
        const inPath = path.join(tmp, `in-${index}${ENC_EXT}`)
        const outPath = path.join(tmp, `out-${index}`)
        await fs.writeFile(inPath, blob, { mode: 0o600 })
        await ageDecrypt(this.#run, {
          ageBin: this.#ageBin,
          identity: this.#identity,
          inPath,
          outPath,
          timeoutMs: this.#timeoutMs,
          cwd: this.#repoDir,
        })
        const plainRel = rel.slice(ENC_DIR.length + 1, -ENC_EXT.length)
        assertSafeTreeRel(plainRel)
        map.set(plainRel, await fs.readFile(outPath))
        index += 1
      }
      return map
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  }

  /**
   * 状态：先本地初始化 + 镜像（不提交），再收集 git 状态；fork 清单改从明文
   * 树读取（密文树里的 fork 文件名带 .age 后缀，不是面向用户的形态）。
   * @returns {Promise<object>}
   */
  async status() {
    const selection = await this.probeMode()
    if (selection.mode === BACKEND_MODES.BLOCKED) {
      return { ...(await this.#plain.status()), warnings: this.#warnings, encryptionBlocked: true }
    }
    if (selection.mode === BACKEND_MODES.PLAINTEXT) {
      return { ...(await this.#plain.status()), warnings: this.#warnings }
    }
    return this.#schedule(async () => {
      try {
        await fs.mkdir(this.#repoDir, { recursive: true })
        await this.#ensureEncryptedRepo()
        await this.#mirrorOnly()
      } catch {
        // 初始化/镜像失败不阻断状态：collectStatus 返回带 error 的快照。
      }
      const snapshot = await collectStatus(this.#git, { branch: this.#branch, remote: this.#remote ?? '' })
      return { ...snapshot, forks: await this.#plainForkFiles(), warnings: this.#warnings }
    })
  }

  /**
   * 推送：镜像 → 加密 → 提交 → push；被拒时拉取调和后重推一次。
   * @param {object} [opts] - {signal?: AbortSignal}。
   * @returns {Promise<object>}
   */
  async push(opts = {}) {
    const selection = await this.probeMode()
    if (selection.mode === BACKEND_MODES.BLOCKED) {
      return this.#fail(new SyncError('AGE_FAILED', `encrypted backend refused plaintext fallback: ${selection.warnings.join('; ')} (set allowPlaintextFallback: true to explicitly opt in)`))
    }
    if (selection.mode === BACKEND_MODES.PLAINTEXT) {
      return { ...(await this.#plain.push(opts)), warnings: this.#warnings }
    }
    return this.#schedule(async () => {
      try {
        this.#requireRemote()
        await fs.mkdir(this.#repoDir, { recursive: true })
        await this.#ensureEncryptedRepo()
        const mirror = await this.#mirrorOnly()
        await this.#encryptMirror()
        await this.#git.commitAll('dsh-session-sync: push snapshot (encrypted)')
        try {
          await this.#git.push({ signal: opts.signal })
        } catch (error) {
          if (!(error instanceof SyncError && error.code === 'PUSH_REJECTED')) throw error
          this.#logger.info('push rejected (remote moved); pulling and reconciling before one retry')
          const pulled = await this.#pullInternal(opts)
          if (!pulled.ok) throw error
          await this.#git.push({ signal: opts.signal })
        }
        const head = await this.#git.headSha()
        await this.#git.setRef(BASE_REF, head)
        this.#reportMeta({ lastPushAt: Date.now(), lastPushHead: head })
        this.#logger.info(`sync push ok (encrypted): head ${head ?? ''} (${mirror.mirrored} mirrored, ${mirror.deleted} deleted, ${mirror.resurrectSkipped.length} resurrection(s) skipped)`)
        const resurrectWarnings = mirror.resurrectSkipped.length === 0
          ? []
          : [`${mirror.resurrectSkipped.length} local file(s) were not mirrored because the sync mirror already deleted them (a remote deletion); pushing them would resurrect a deleted session — they stay on this device only`]
        return {
          ok: true,
          pushed: true,
          head,
          mirrored: mirror.mirrored,
          deleted: mirror.deleted.length,
          resurrectSkipped: mirror.resurrectSkipped.length,
          resurrectSkippedPaths: mirror.resurrectSkipped.slice(0, 20),
          remote: sanitizeRemote(this.#remote),
          warnings: [...this.#warnings, ...resurrectWarnings],
        }
      } catch (error) {
        return this.#fail(error)
      }
    })
  }

  /**
   * 拉取：本地提交检查点 → fetch → 明文三方合并 → 重新加密 → 提交。
   * @param {object} [opts] - {signal?: AbortSignal}。
   * @returns {Promise<object>}
   */
  async pull(opts = {}) {
    const selection = await this.probeMode()
    if (selection.mode === BACKEND_MODES.BLOCKED) {
      return this.#fail(new SyncError('AGE_FAILED', `encrypted backend refused plaintext fallback: ${selection.warnings.join('; ')} (set allowPlaintextFallback: true to explicitly opt in)`))
    }
    if (selection.mode === BACKEND_MODES.PLAINTEXT) {
      return { ...(await this.#plain.pull(opts)), warnings: this.#warnings }
    }
    return this.#schedule(async () => {
      try {
        this.#requireRemote()
        await fs.mkdir(this.#repoDir, { recursive: true })
        await this.#ensureEncryptedRepo()
        await this.#mirrorOnly()
        await this.#encryptMirror()
        await this.#git.commitAll('dsh-session-sync: local checkpoint before pull (encrypted)')
        return await this.#pullInternal(opts)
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
    const fetched = await this.#git.fetch({ signal: opts.signal })
    if (!fetched) return this.#settledEmptyPull()
    const head = await this.#git.headSha()
    const remoteHead = await this.#git.remoteHeadSha()
    if (remoteHead === undefined || head === remoteHead) return this.#settledEmptyPull()
    if (await this.#git.countCommitsSafe(head, remoteHead) === 0) return this.#settledEmptyPull()
    // 三方合并基点：最近一次已调和的远端头（自持引用）；首次同步无基点 → 空树
    // （与 git 的 unrelated histories 语义一致：全部为 theirs-only 采纳）。
    const baseHead = (await this.#git.refSha(BASE_REF)) ?? (await this.#git.mergeBaseOf(head, remoteHead))
    const ours = await readTree(path.join(this.#repoDir, MIRROR_DIR))
    const base = baseHead === undefined ? new Map() : await this.#treeAtRev(baseHead)
    const theirs = await this.#treeAtRev(remoteHead)
    const stamp = new Date().toISOString().replace(/[-:T]/gu, '').slice(0, 14)
    const { merged, forks: rawForks, adopted, appended, diverged } = mergeTrees(base, ours, theirs, stamp, this.deviceShort)
    // fork 路径统一加 sessions/ 前缀，与 git 后端的 ls-files 约定一致（handleForks
    // 与展示都依赖该前缀）。
    const forks = rawForks.map(rel => `${MIRROR_DIR}/${rel}`)
    // 必须真正把远端头合入本地历史：加密后端不做文件树级 git 合并提交，若只在
    // 本地分支追加普通提交，本地与远端历史分叉，之后的 push 必被 non-fast-forward
    // 拒绝。先开启 merge（保留双亲），再用 mergeTrees 的结果覆写工作树并提交。
    await this.#git.refreshIndex()
    const merge = await this.#git.beginMerge(remoteHead)
    if (!merge.inProgress) {
      throw new Error(`encrypted pull: git merge of ${remoteHead} did not start`)
    }
    await writeTree(path.join(this.#repoDir, MIRROR_DIR), merged)
    await this.#encryptMirror()
    await this.#git.addAll()
    const newHead = await this.#git.commitMerge()
    await this.#git.setRef(BASE_REF, remoteHead)
    const settled = await this.#settleAfterPull()
    this.#logger.info(`sync pull ok (encrypted): merged remote head ${remoteHead} → ${newHead ?? ''} (${appended} appended-both, ${diverged} diverged, ${forks.length} forks, ${settled.restored} restored, ${settled.liveSkipped} live-skipped)`)
    if (forks.length > 0) await this.#onForks(forks)
    return {
      ok: true,
      pulled: true,
      merged: true,
      adopted,
      appended,
      diverged,
      forks,
      head: newHead ?? undefined,
      ...settled,
    }
  }

  /** 无合并且无新提交的 pull：与明文后端一致，仍执行 restore/prune/repair。 */
  async #settledEmptyPull() {
    const settled = await this.#settleAfterPull()
    return { ok: true, pulled: false, forks: [], adopted: 0, appended: 0, diverged: 0, ...settled }
  }

  /** 加密 pull 收尾：复用明文引擎的 restore/prune/repair 并映射结果字段。 */
  async #settleAfterPull() {
    const { settled, repair } = await this.#plain.settleAfterPull()
    this.#reportMeta({ lastPullAt: Date.now() })
    return {
      restored: settled.restored,
      archivedSkipped: settled.archivedSkipped,
      cwdMapped: settled.cwdMapped,
      cwdUnmapped: settled.cwdUnmapped,
      liveSkipped: settled.liveSkipped,
      keptLive: settled.keptLive,
      warnings: [...this.#warnings, ...settled.warnings],
      titlesRepaired: repair.titles,
      groupsRepaired: repair.groups,
    }
  }
}
