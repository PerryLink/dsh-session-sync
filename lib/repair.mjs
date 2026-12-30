// lib/repair.mjs — pull 之后补齐"未命名/未分组"的本地投影。
//
// 背景
// ----
// 本插件只同步 `sessionRoot` 下的不透明字节。宿主的两个**派生缓存**不在
// 同步范围内，且都不会因新文件出现而自动补齐：
//
// 1. 标题 —— `session_projcache`（`storages/session_projcache/sessions/*.json`）。
//    列表渲染先查它；缺失时显示"未命名"，直到用户点开会话回放日志才写入。
// 2. 分组 —— `workspace`（`storages/workspace.json` 的 `sessionIds`）。
//    宿主的 `WorkspaceRegistry.bootstrap()` 只在 `state.initialized === false`
//    时运行一次，之后 pull 来的新 cwd 永远不会自动建组，会话永久"未分组"。
//
// 因此 pull 完成后主动补一次。两条路径都优先走**宿主公开 API**
// （`workspaceRegistry.create` / `Workspace.attachSession`），只有在宿主没有
// 暴露对应能力时才退回到与宿主同构的直接写入。
//
// 安全边界
// --------
// - 只增不改：绝不修改已有 workspace 的 path/title，绝不移动会话归属。
// - 绝不重复：同一 canonical path 不重复建组；同一 sessionId 不重复归属。
// - 绝不伪造：header 没有 cwd 的会话（历史遗留）直接跳过，不编造路径。
// - 全部失败只记录警告，绝不让一次 pull 因为补齐失败而失败。

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readSessionHeader, isCompressedName, SESSION_LOG_NAME_RE } from './sessionlog.mjs'

/** 宿主投影缓存 domain 版本（与 projectionCacheDomainSpec.version 一致）。 */
const PROJCACHE_DOMAIN_VERSION = 7
/** title 投影单元的 stateVersion。 */
const TITLE_ROW_VER = 1
/** 宿主 workspace domain 版本。 */
const WORKSPACE_DOMAIN_VERSION = 2

/**
 * realpath 规范化（优先原生实现，缺失时回退）。
 * @param {string} target - 待规范化路径。
 * @returns {Promise<string>} 规范化后的绝对路径。
 */
async function realpathNormalize(target) {
  return await fs.realpath(target)
}

/**
 * 枚举 sessionRoot 下的全部会话日志文件。
 * @param {string} sessionRoot - 会话存储根。
 * @returns {Promise<{sessionId: string, dirName: string, file: string}[]>} 会话列表。
 */
async function listSessionLogs(sessionRoot) {
  const out = []
  let projects
  try {
    projects = await fs.readdir(sessionRoot, { withFileTypes: true })
  } catch {
    return out
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const projectDir = path.join(sessionRoot, project.name)
    let sessions
    try {
      sessions = await fs.readdir(projectDir, { withFileTypes: true })
    } catch { continue }
    for (const session of sessions) {
      if (!session.isDirectory()) continue
      const dir = path.join(projectDir, session.name)
      let names
      try {
        names = await fs.readdir(dir)
      } catch { continue }
      const file = names.find(name => SESSION_LOG_NAME_RE.test(name))
      if (file === undefined) continue
      out.push({ sessionId: session.name, dirName: session.name, file: path.join(dir, file) })
    }
  }
  return out
}

/**
 * 读取会话日志的 header 与完整文本（用于取 title 事件）。
 * @param {string} file - 会话日志文件。
 * @returns {Promise<{header: object, text: string}|undefined>} 解析结果；不可解析时 undefined。
 */
async function readHeaderAndText(file) {
  let buffer
  try {
    buffer = await fs.readFile(file)
  } catch {
    return undefined
  }
  const compressed = isCompressedName(file)
  const parsed = readSessionHeader(buffer, compressed)
  if (parsed === undefined) return undefined
  // 只有需要 title 时才解全部帧：header 已能给出 cwd，title 事件在后续帧里。
  let text
  try {
    text = await decodeAllText(buffer, compressed)
  } catch {
    return { header: parsed.header, text: '' }
  }
  return { header: parsed.header, text }
}

/**
 * 解压全部 zstd 帧（会话日志是多帧串联，首帧只有 header）。
 * 帧边界按 RFC 8878 结构解析，绝不靠魔数扫描——负载里可能出现假魔数，
 * 切错会让 zstdDecompressSync 在原生层直接崩溃（进程级 abort，try/catch 兜不住）。
 * @param {Buffer} buffer - 文件字节。
 * @param {boolean} compressed - 是否 zstd。
 * @returns {Promise<string>} 解码后的完整文本。
 */
async function decodeAllText(buffer, compressed) {
  if (!compressed) return buffer.toString('utf8')
  const { zstdDecompressSync } = await import('node:zlib')
  const ZSTD_MAGIC_U32 = 0xfd2fb528
  const SKIPPABLE_MASK = 0xfffffff0
  const SKIPPABLE_MAGIC = 0x184d2a50

  /** 按帧头 + 块头计算一帧的结束偏移。 */
  const frameEnd = (start) => {
    if (start + 4 > buffer.length) return undefined
    if (buffer.readUInt32LE(start) !== ZSTD_MAGIC_U32) return undefined
    let p = start + 4
    if (p >= buffer.length) return undefined
    const descriptor = buffer[p++]
    const fcsFlag = descriptor >> 6
    const singleSegment = (descriptor >> 5) & 1
    const checksumFlag = (descriptor >> 2) & 1
    const dictFlag = descriptor & 3
    if (!singleSegment) {
      if (p >= buffer.length) return undefined
      p += 1
    }
    p += dictFlag === 0 ? 0 : dictFlag === 1 ? 1 : dictFlag === 2 ? 2 : 4
    p += fcsFlag === 0 ? (singleSegment ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8
    if (p > buffer.length) return undefined
    for (;;) {
      if (p + 3 > buffer.length) return undefined
      const blockHeader = buffer[p] | (buffer[p + 1] << 8) | (buffer[p + 2] << 16)
      p += 3
      const lastBlock = blockHeader & 1
      const blockType = (blockHeader >> 1) & 3
      const blockSize = blockHeader >>> 3
      if (blockType === 0) p += blockSize
      else if (blockType === 1) p += 1
      else if (blockType === 2) p += blockSize
      else return undefined
      if (p > buffer.length) return undefined
      if (lastBlock === 1) break
    }
    if (checksumFlag === 1) p += 4
    return p <= buffer.length ? p : undefined
  }

  const chunks = []
  let offset = 0
  while (offset < buffer.length) {
    if (offset + 8 <= buffer.length
      && (buffer.readUInt32LE(offset) & SKIPPABLE_MASK) === SKIPPABLE_MAGIC) {
      offset += 8 + buffer.readUInt32LE(offset + 4)
      continue
    }
    const end = frameEnd(offset)
    if (end === undefined) throw new Error(`zstd frame parse failed at ${offset}`)
    chunks.push(zstdDecompressSync(buffer.subarray(offset, end)))
    offset = end
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * 取最后一个非空 `session/title` 事件（标题可能被改写多次）。
 * @param {string} text - 完整日志文本。
 * @returns {{title: string, seq?: number}|undefined} 标题事件；没有则 undefined。
 */
function lastTitleEvent(text) {
  if (typeof text !== 'string' || text === '') return undefined
  let found
  for (const line of text.split('\n')) {
    if (!line.includes('"session/title"')) continue
    try {
      const event = JSON.parse(line)
      if (event?.type !== 'session/title') continue
      const title = event.data?.title
      if (typeof title !== 'string' || title.trim() === '') continue
      found = { title, seq: typeof event.seq === 'number' ? event.seq : undefined }
    } catch {
      // 坏行跳过：绝不因为一行解析失败就放弃整个会话。
    }
  }
  return found
}

/**
 * 为缺失标题的会话补一条 predecessor 投影缓存记录。
 *
 * 故意**不写 `formatVersion`**：宿主的 `cachedPredecessorTitle()` 会命中它并
 * 把 title 用于列表显示，而 `cachedSnapshot()` / `recordFor()` 会因格式不符
 * 拒绝它——于是标题可见，却永远不会参与状态折叠。这是宿主自身预留的语义
 * （见 session-projection-cache 的 `cachedPredecessorTitle` 注释）。
 * @param {object} deps - {sessionRoot, storagesRoot, logger}。
 * @returns {Promise<{created: number, filled: number, skipped: number, failures: string[]}>} 统计。
 */
export async function repairTitles(deps) {
  const cacheRoot = path.join(deps.storagesRoot, 'session_projcache', 'sessions')
  const stats = { created: 0, filled: 0, skipped: 0, failures: [] }
  let cacheExists = true
  try {
    await fs.access(cacheRoot)
  } catch {
    cacheExists = false
  }
  // 投影缓存目录不存在说明宿主从未写过缓存：此时补写反而会抢先建立一个
  // 宿主不认识的中途状态，交给宿主自己的冷读去建更安全。
  if (!cacheExists) return stats

  for (const session of await listSessionLogs(deps.sessionRoot)) {
    const parsed = await readHeaderAndText(session.file)
    if (parsed === undefined) { stats.skipped += 1; continue }
    const titleEvent = lastTitleEvent(parsed.text)
    if (titleEvent === undefined) { stats.skipped += 1; continue }

    const cachePath = path.join(cacheRoot, `${session.dirName}.json`)
    let existing
    try {
      existing = JSON.parse(await fs.readFile(cachePath, 'utf8'))
    } catch (error) {
      if (error?.code !== 'ENOENT') { stats.failures.push(`${session.dirName}: ${String(error?.message ?? error)}`); continue }
      existing = undefined
    }

    if (existing !== undefined) {
      const current = existing?.record?.rows?.title?.val
      if (typeof current === 'string' && current.trim() !== '') { stats.skipped += 1; continue }
      // 已有记录但标题为空：只补 title 行，其余行原样保留。
      const rows = existing.record?.rows ?? {}
      let seq
      for (const row of Object.values(rows)) {
        if (typeof row?.seq === 'number' && (seq === undefined || row.seq > seq)) seq = row.seq
      }
      const next = {
        ...existing,
        version: existing.version ?? PROJCACHE_DOMAIN_VERSION,
        record: {
          ...existing.record,
          rows: {
            ...rows,
            title: { ver: TITLE_ROW_VER, seq: seq ?? titleEvent.seq ?? 0, val: titleEvent.title },
          },
        },
      }
      try {
        await writeJsonAtomic(cachePath, next)
        stats.filled += 1
      } catch (error) {
        stats.failures.push(`${session.dirName}: ${String(error?.message ?? error)}`)
      }
      continue
    }

    const header = parsed.header
    if (typeof header.createdAt !== 'number') { stats.skipped += 1; continue }
    const identity = { createdAt: header.createdAt, isSeeded: header.isSeeded === true }
    if (typeof header.cwd === 'string') identity.cwd = header.cwd
    const record = {
      version: PROJCACHE_DOMAIN_VERSION,
      record: {
        identity,
        rows: { title: { ver: TITLE_ROW_VER, seq: titleEvent.seq ?? 0, val: titleEvent.title } },
      },
    }
    try {
      await writeJsonAtomic(cachePath, record)
      stats.created += 1
    } catch (error) {
      stats.failures.push(`${session.dirName}: ${String(error?.message ?? error)}`)
    }
  }
  if (stats.failures.length > 0) {
    deps.logger?.warn?.(`sync: title repair skipped ${stats.failures.length} session(s): ${stats.failures.slice(0, 3).join('; ')}`)
  }
  return stats
}

/**
 * 原子写 JSON（先写临时文件再改名），避免宿主读到半截文件。
 * @param {string} target - 目标路径。
 * @param {unknown} value - 要序列化的值。
 * @returns {Promise<void>}
 */
async function writeJsonAtomic(target, value) {
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
  const tmp = `${target}.tmp-sync-${process.pid}`
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await fs.rename(tmp, target)
}

/**
 * 为"目录存在但尚无 workspace 记录"的会话补建分组。
 *
 * 优先走宿主公开 API：`workspaceRegistry.create(path)` + `workspace.attachSession(id)`，
 * 两者都带完整校验（realpath、目录存在、cwd 与 path 相等）。宿主没有暴露
 * registry 时返回 `{supported: false}`，由调用方决定是否退回直接写入。
 * @param {object} deps - {sessionRoot, ctx, logger}。
 * @returns {Promise<{supported: boolean, created: number, attached: number, skipped: number, failures: string[]}>} 统计。
 */
export async function repairGroups(deps) {
  const stats = { supported: false, created: 0, attached: 0, skipped: 0, failures: [] }
  const registry = deps.ctx?.get?.('workspaceRegistry')
  if (registry === undefined || typeof registry.create !== 'function' || typeof registry.list !== 'function') {
    return stats
  }
  stats.supported = true

  // 现有归属：canonical path → entity，以及已归属的 sessionId 集合。
  // 兼容 DSH 0.4.0+ 多目录工作区（workspace.paths[]）与旧单路径 workspace.path。
  const byPath = new Map()
  const accounted = new Set()
  for (const workspace of registry.list()) {
    if (typeof workspace.path === 'string' && workspace.path.length > 0) {
      byPath.set(workspace.path, workspace)
    }
    if (Array.isArray(workspace.paths)) {
      for (const extraPath of workspace.paths) {
        if (typeof extraPath === 'string' && extraPath.length > 0) {
          byPath.set(extraPath, workspace)
        }
      }
    }
    for (const sessionId of workspace.sessionIds) accounted.add(sessionId)
  }

  // 扫描未分组会话，按 canonical cwd 归堆。
  /** @type {Map<string, string[]>} */
  const pending = new Map()
  for (const session of await listSessionLogs(deps.sessionRoot)) {
    let buffer
    try {
      buffer = await fs.readFile(session.file)
    } catch { stats.skipped += 1; continue }
    const parsed = readSessionHeader(buffer, isCompressedName(session.file))
    if (parsed === undefined) { stats.skipped += 1; continue }
    const header = parsed.header
    // header 没有 cwd 的历史会话无法归属：不编造路径。
    if (typeof header.cwd !== 'string' || header.cwd === '') { stats.skipped += 1; continue }
    let canonical
    try {
      canonical = await realpathNormalize(header.cwd)
      const stat = await fs.stat(canonical)
      if (!stat.isDirectory()) { stats.skipped += 1; continue }
    } catch { stats.skipped += 1; continue }
    if (byPath.has(canonical)) continue
    const sessionId = typeof header.id === 'string' && header.id !== '' ? header.id : session.sessionId
    if (accounted.has(sessionId)) continue
    const list = pending.get(canonical) ?? []
    list.push(sessionId)
    pending.set(canonical, list)
  }

  for (const [canonical, sessionIds] of pending) {
    let workspace
    try {
      workspace = await registry.create(canonical)
      stats.created += 1
    } catch (error) {
      stats.failures.push(`${canonical}: create failed: ${String(error?.message ?? error)}`)
      continue
    }
    for (const sessionId of sessionIds) {
      try {
        await workspace.attachSession(sessionId)
        stats.attached += 1
      } catch (error) {
        stats.failures.push(`${sessionId}: attach failed: ${String(error?.message ?? error)}`)
      }
    }
  }
  if (stats.failures.length > 0) {
    deps.logger?.warn?.(`sync: group repair skipped ${stats.failures.length} item(s): ${stats.failures.slice(0, 3).join('; ')}`)
  }
  return stats
}

/**
 * pull 之后的统一补齐入口。任何异常都只记警告，绝不让 pull 失败。
 * @param {object} deps - {sessionRoot, storagesRoot, ctx, logger}。
 * @returns {Promise<{titles: object|undefined, groups: object|undefined}>} 补齐统计。
 */
export async function repairAfterPull(deps) {
  const out = { titles: undefined, groups: undefined }
  try {
    out.titles = await repairTitles(deps)
  } catch (error) {
    deps.logger?.warn?.(`sync: title repair failed: ${String(error?.message ?? error)}`)
  }
  try {
    out.groups = await repairGroups(deps)
  } catch (error) {
    deps.logger?.warn?.(`sync: group repair failed: ${String(error?.message ?? error)}`)
  }
  return out
}

export { WORKSPACE_DOMAIN_VERSION, PROJCACHE_DOMAIN_VERSION }
