// lib/archive-status.mjs — 归档状态清单（零 DSH 依赖，仅 node:fs/path）。
//
// 语义（与用户 2026-11-30 的分工一致）：
// - sync up 永远全量：会话字节（含归档会话）一直镜像/推送，做完整备份；
//   本模块只额外发布"该设备当前归档了哪些会话"的清单，不参与备份过滤。
// - sync down 可选过滤：导入端把各设备清单按 (sessionId) 取 at 最新者合并；
//   importMode: non-archived 时，标记为归档的会话不再导入。
//
// 文件布局：<repoDir>/status/<deviceId>.json
// {
//   "version": 1,
//   "deviceId": "<uuid>",
//   "updatedAt": "<ISO>",
//   "entries": { "<sessionId>": { "archived": true,  "at": 1796090000000 },
//                "<sessionId>": { "archived": false, "at": 1796091234000 } }
// }
//
// 每设备只写自己的文件 → git 合并永不冲突；at 决定跨设备的档案/取消归档顺序
// （后写者胜）。归档集合收敛为"entries 中 archived === true 的 sessionId"。

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { ARCHIVE_STATUS_DIR, ARCHIVE_STATUS_VERSION, LIMITS } from './constants.mjs'

/** 设备 id 允许的字符（UUID/hex；同时杜绝路径分隔与 `..`）。 */
const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

/** 状态文件名（只接受 <deviceId>.json）。 */
const STATUS_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/u

/**
 * @typedef {{archived: boolean, at: number}} ArchiveStatusEntry
 */

/**
 * 设备 id → 仓库内状态文件相对路径。
 * @param {string} deviceId - 设备 id。
 * @returns {string} `status/<deviceId>.json`。
 */
export function archiveStatusRelPath(deviceId) {
  if (typeof deviceId !== 'string' || !DEVICE_ID_RE.test(deviceId)) {
    throw new Error(`unsafe device id for archive status: ${JSON.stringify(deviceId)}`)
  }
  return `${ARCHIVE_STATUS_DIR}/${deviceId}.json`
}

/**
 * 解析一个状态文件。非法输入返回 {ok:false}（调用方按"该设备清单不可用"处理）。
 * @param {string} raw - 文件文本。
 * @returns {{ok: boolean, deviceId?: string, entries?: Map<string, ArchiveStatusEntry>, error?: string}} 解析结果。
 */
export function parseArchiveStatus(raw) {
  let doc
  try {
    doc = JSON.parse(raw)
  } catch (error) {
    return { ok: false, error: `invalid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, error: 'not a JSON object' }
  }
  if (doc.version !== ARCHIVE_STATUS_VERSION) {
    return { ok: false, error: `unsupported version ${JSON.stringify(doc.version)}` }
  }
  if (typeof doc.deviceId !== 'string' || !DEVICE_ID_RE.test(doc.deviceId)) {
    return { ok: false, error: 'missing or invalid deviceId' }
  }
  const rawEntries = doc.entries
  if (rawEntries === null || typeof rawEntries !== 'object' || Array.isArray(rawEntries)) {
    return { ok: false, error: 'entries is not an object' }
  }
  const keys = Object.keys(rawEntries)
  if (keys.length > LIMITS.MAX_ARCHIVE_STATUS_ENTRIES) {
    return { ok: false, error: `too many entries (${keys.length})` }
  }
  /** @type {Map<string, ArchiveStatusEntry>} */
  const entries = new Map()
  for (const sessionId of keys) {
    const entry = rawEntries[sessionId]
    if (sessionId.length === 0) return { ok: false, error: 'empty session id' }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: `entry ${sessionId} is not an object` }
    }
    if (typeof entry.archived !== 'boolean') {
      return { ok: false, error: `entry ${sessionId} has no boolean archived` }
    }
    if (typeof entry.at !== 'number' || !Number.isFinite(entry.at) || entry.at < 0) {
      return { ok: false, error: `entry ${sessionId} has no valid at` }
    }
    entries.set(sessionId, { archived: entry.archived, at: entry.at })
  }
  return { ok: true, deviceId: doc.deviceId, entries }
}

/**
 * 按 session 合并多份清单：at 最新者胜；同一毫秒冲突时"归档"优先（保守：
 * 少导入一次胜过把归档会话重新拉回来）。
 * @param {Iterable<Map<string, ArchiveStatusEntry>>} maps - 各设备清单。
 * @returns {Map<string, ArchiveStatusEntry>} 合并结果。
 */
export function mergeArchiveEntries(maps) {
  /** @type {Map<string, ArchiveStatusEntry>} */
  const merged = new Map()
  for (const map of maps) {
    for (const [sessionId, entry] of map) {
      const current = merged.get(sessionId)
      if (current === undefined || entry.at > current.at
        || (entry.at === current.at && entry.archived && !current.archived)) {
        merged.set(sessionId, { archived: entry.archived, at: entry.at })
      }
    }
  }
  return merged
}

/**
 * 读取仓库内全部状态文件并合并。
 * @param {string} repoDir - 同步仓库根。
 * @returns {Promise<{archived: Set<string>, entries: Map<string, ArchiveStatusEntry>, files: string[], warnings: string[]}>} 合并后的归档集合。
 */
export async function readArchiveStatus(repoDir) {
  const dir = path.join(repoDir, ARCHIVE_STATUS_DIR)
  /** @type {string[]} */
  const warnings = []
  /** @type {string[]} */
  const files = []
  /** @type {Map<string, ArchiveStatusEntry>[]} */
  const maps = []
  let dirents
  try {
    dirents = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return { archived: new Set(), entries: new Map(), files, warnings }
  }
  for (const dirent of dirents) {
    if (!dirent.isFile() || !STATUS_FILE_RE.test(dirent.name)) continue
    const file = path.join(dir, dirent.name)
    let raw
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      warnings.push(`archive status file ${dirent.name} is unreadable: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    const parsed = parseArchiveStatus(raw)
    if (parsed.ok !== true || parsed.entries === undefined) {
      warnings.push(`archive status file ${dirent.name} is invalid (${parsed.error ?? 'invalid shape'}); that device's flags were ignored`)
      continue
    }
    files.push(dirent.name)
    maps.push(parsed.entries)
  }
  const entries = mergeArchiveEntries(maps)
  const archived = new Set()
  for (const [sessionId, entry] of entries) if (entry.archived) archived.add(sessionId)
  return { archived, entries, files, warnings }
}

/**
 * 发布本机当前归档集合：只写本设备的 status/<deviceId>.json；相对上一版有变化
 * （新增归档 / 取消归档）时把对应条目的 at 更新为 now，未变化时不动文件。
 * @param {object} options - 参数。
 * @param {string} options.repoDir - 同步仓库根。
 * @param {string} options.deviceId - 本设备 id。
 * @param {Iterable<string>} options.archivedIds - 本机当前归档的会话 id（Set 或数组）。
 * @param {number} [options.now] - 当前时间（测试注入）。
 * @returns {Promise<{changed: boolean, entries: Map<string, ArchiveStatusEntry>, warnings: string[]}>} 发布结果。
 */
export async function publishArchiveStatus(options) {
  const { repoDir, deviceId, archivedIds } = options
  const now = options.now ?? Date.now()
  const rel = archiveStatusRelPath(deviceId)
  const target = path.join(repoDir, ...rel.split('/'))
  /** @type {string[]} */
  const warnings = []
  /** @type {Map<string, ArchiveStatusEntry>} */
  let previous = new Map()
  let previousRaw
  try {
    previousRaw = await fs.readFile(target, 'utf8')
  } catch {
    previousRaw = undefined
  }
  if (previousRaw !== undefined) {
    const parsed = parseArchiveStatus(previousRaw)
    if (parsed.ok === true && parsed.entries !== undefined) {
      previous = parsed.entries
    } else {
      warnings.push(`existing archive status ${deviceId} is invalid (${parsed.error ?? 'invalid shape'}); rewriting it from the current archive set`)
    }
  }
  const current = new Set()
  for (const id of archivedIds) if (typeof id === 'string' && id.length > 0) current.add(id)
  const next = new Map(previous)
  for (const sessionId of current) {
    const entry = next.get(sessionId)
    if (entry === undefined || entry.archived !== true) next.set(sessionId, { archived: true, at: now })
  }
  for (const [sessionId, entry] of next) {
    if (entry.archived === true && !current.has(sessionId)) next.set(sessionId, { archived: false, at: now })
  }
  const changed = serializeEntries(next) !== serializeEntries(previous)
  if (!changed) return { changed: false, entries: next, warnings }
  const entriesObject = {}
  for (const sessionId of [...next.keys()].sort()) {
    const entry = next.get(sessionId)
    if (entry !== undefined) entriesObject[sessionId] = entry
  }
  const body = `${JSON.stringify({
    version: ARCHIVE_STATUS_VERSION,
    deviceId,
    updatedAt: new Date(now).toISOString(),
    entries: entriesObject,
  }, null, 2)}\n`
  const dir = path.dirname(target)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = path.join(dir, `.${deviceId}.${process.pid}.${now}.tmp`)
  try {
    await fs.writeFile(tmp, body, { mode: 0o600 })
    await fs.rename(tmp, target)
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw error
  }
  return { changed: true, entries: next, warnings }
}

/**
 * 清单条目 → 稳定的序列化文本（键排序；只含 id/archived/at），用于变更判定。
 * @param {Map<string, ArchiveStatusEntry>} entries - 条目表。
 * @returns {string} 稳定文本。
 */
function serializeEntries(entries) {
  const parts = []
  for (const sessionId of [...entries.keys()].sort()) {
    const entry = entries.get(sessionId)
    if (entry === undefined) continue
    parts.push(`${JSON.stringify(sessionId)}:${entry.archived ? 1 : 0}:${entry.at}`)
  }
  return parts.join('\n')
}
