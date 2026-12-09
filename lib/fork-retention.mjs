// lib/fork-retention.mjs — 冲突 fork 文件的保留策略与显式清理（零依赖）。
//
// 语义（用户 2026-11-30）：
// - fork 文件是 keep-both 的产物，插件绝不隐式删除它们。能删的只有两种动作：
//   一个可开关的保留策略（forkRetentionDays > 0，删除超过该窗口的 fork），以及
//   一次显式的 prune（工具/命令，默认只预演）。
// - 两者都只删**已提交**（存在于 git 索引）的 fork：中断或崩溃留下的未提交 fork
//   永远留给人工检查，因为那不是备份的一部分，删了就真丢了。
// - 删除不等于丢失：镜像仓库的提交历史保留字节，结果里的 removedBy 就是恢复点。
// - 年龄来自 fork 文件名里的 14 位 UTC 时间戳（lib/paths.mjs 的 forkFileName），
//   不引入任何新元数据或索引。
//
// 目录布局：<repoDir>/<mirrorDir>/<projectKey>/<sessionId>/<log>.remote-fork-<stamp>-<device>

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { FORK_NAME_RE, MIRROR_DIR } from './constants.mjs'

const DAY_MS = 24 * 60 * 60 * 1000
const FORK_STAMP_RE = /\.remote-fork-(\d{14})-[0-9a-z]{1,8}(?:\.|$)/iu

/**
 * fork 文件名 → 创建时刻（UTC 毫秒）。文件名不含合法时间戳时返回 undefined。
 * @param {string} name - 文件名（含或不含目录均可，只看 basename）。
 * @returns {number|undefined} 毫秒时间戳或 undefined。
 */
export function forkTimestampOf(name) {
  if (typeof name !== 'string' || name.length === 0) return undefined
  const match = FORK_STAMP_RE.exec(name)
  if (match === null || match[1] === undefined) return undefined
  const raw = match[1]
  const iso = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T${raw.slice(8, 10)}:${raw.slice(10, 12)}:${raw.slice(12, 14)}Z`
  const at = Date.parse(iso)
  return Number.isFinite(at) ? at : undefined
}

/**
 * 文件是否是一个 fork 文件（按 basename 判定，与 status/render 同一正则）。
 * @param {string} name - 文件名。
 * @returns {boolean} 是 fork 文件为 true。
 */
export function isForkFile(name) {
  return typeof name === 'string' && FORK_NAME_RE.test(name)
}

/**
 * 递归收集镜像目录下的全部 fork 文件。
 * @param {string} repoDir - 同步仓库根。
 * @param {string} [mirrorDir] - 镜像子目录名（默认 sessions）。
 * @returns {Promise<Array<{rel: string, name: string, at: number|undefined, size: number}>>} fork 清单；目录不存在为空数组。
 */
export async function collectForkFiles(repoDir, mirrorDir = MIRROR_DIR) {
  const root = path.join(repoDir, mirrorDir)
  /** @type {Array<{rel: string, name: string, at: number|undefined, size: number}>} */
  const found = []
  let entries
  try {
    entries = await fs.readdir(root, { recursive: true, withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!isForkFile(entry.name)) continue
    // Node 的 Dirent 在 recursive 模式下带 parentPath（较新版本）或 path；两者都兜住。
    const parent = entry.parentPath ?? entry.path ?? root
    const full = path.join(parent, entry.name)
    const rel = path.relative(repoDir, full).split(path.sep).join('/')
    let size = 0
    try {
      size = (await fs.stat(full)).size
    } catch {
      continue
    }
    found.push({ rel, name: entry.name, at: forkTimestampOf(entry.name), size })
  }
  found.sort((left, right) => left.rel.localeCompare(right.rel))
  return found
}

/**
 * 计算一次 prune 的计划：哪些删除、哪些因为未提交或太新而保留。
 * 纯函数：不触碰磁盘。
 * @param {object} options - 参数。
 * @param {Array<{rel: string, at?: number, size?: number}>} options.forks - collectForkFiles 产物（只用到 rel/at/size）。
 * @param {Iterable<string>} options.tracked - 仓库相对路径（git ls-files 的产物）。
 * @param {number} options.now - 当前时刻（毫秒，测试注入）。
 * @param {number} options.olderThanDays - 窗口（天）；0 表示全部符合（显式 prune 全部）。
 * @returns {{candidates: string[], uncommitted: string[], tooNew: string[], bytes: number}} 计划。
 */
export function planForkPrune({ forks, tracked, now, olderThanDays }) {
  const trackedSet = new Set()
  for (const rel of tracked) trackedSet.add(String(rel).split(path.sep).join('/'))
  const windowMs = Math.max(0, Number(olderThanDays) || 0) * DAY_MS
  /** @type {string[]} */
  const candidates = []
  /** @type {string[]} */
  const uncommitted = []
  /** @type {string[]} */
  const tooNew = []
  let bytes = 0
  for (const fork of forks) {
    const at = typeof fork.at === 'number' ? fork.at : undefined
    const oldEnough = at !== undefined && now - at >= windowMs
    if (!oldEnough) {
      tooNew.push(fork.rel)
      continue
    }
    if (!trackedSet.has(fork.rel)) {
      uncommitted.push(fork.rel)
      continue
    }
    candidates.push(fork.rel)
    bytes += typeof fork.size === 'number' ? fork.size : 0
  }
  return { candidates, uncommitted, tooNew, bytes }
}

/**
 * 删除计划里的 fork 文件（调用方已确认计划；本函数不做年龄或提交状态判断）。
 * @param {string} repoDir - 同步仓库根。
 * @param {string[]} relPaths - 仓库相对路径（POSIX 分隔）。
 * @returns {Promise<{deleted: number, failed: string[]}>} 结果。
 */
export async function removeForkFiles(repoDir, relPaths) {
  /** @type {string[]} */
  const failed = []
  let deleted = 0
  for (const rel of relPaths) {
    const target = path.join(repoDir, ...rel.split('/'))
    try {
      await fs.rm(target, { force: false })
      deleted += 1
    } catch {
      failed.push(rel)
    }
  }
  return { deleted, failed }
}
