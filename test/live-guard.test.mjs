// test/live-guard.test.mjs — 活会话保护（#35 / #39）。
//
// 活会话 = 宿主当前持有（ctx.sessions.get(id) 有值）的会话。它的日志只能由宿主
// 追加：
// - prune（#39）在镜像条目消失时绝不删活会话的日志——活但空闲的会话正是“文件自
//   恢复后没人碰过”的常态，哈希相等救不了它；删掉后宿主下一次追加会写出没有
//   header 的碎片。
// - restore（#35）绝不在活会话底下重写字节——宿主按内存 seq 游标追加，外部写入
//   会让游标过期，下一次追加复用文件里已有的 seq，日志随即不可加载。
//
// 探针缺席 = 旧行为；探针抛错 = 按“持有”处理（fail closed）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeCwdMap, projectKey } from '../lib/cwdmap.mjs'
import { pruneRestoredSessions, restoreSessionRoot, RESTORE_STATE_FILE } from '../lib/mirror.mjs'

const SESSION_ID = 'session-11111111-2222-3333-4444-555555555555'
const IS_WINDOWS = process.platform === 'win32'
const FOREIGN_CWD = IS_WINDOWS ? '/home/me/proj' : 'C:\\Users\\me\\proj'
const FOREIGN_PREFIX = IS_WINDOWS ? '/home/me' : 'C:\\Users\\me'

/** 合法 V4 header 行（文件名与 id 必须一致才能投影）。 */
function headerLine(cwd, id = SESSION_ID) {
  return `${JSON.stringify({
    type: 'session',
    version: 4,
    id,
    createdAt: 1_700_000_000_000,
    isSeeded: false,
    delegationDepth: 0,
    cwd,
  })}\n`
}

/** 一行事件（seq 是本节要断言的唯一字段）。 */
function eventLine(seq) {
  return `${JSON.stringify({ type: 'user/message', seq, time: seq })}\n`
}

/** header + 指定 seq 序列的会话日志（未压缩 JSONL）。 */
function sessionLog(cwd, seqs) {
  return Buffer.from(headerLine(cwd) + seqs.map(eventLine).join(''), 'utf8')
}

/** 日志里的 seq 序列（跳过 header）。 */
function seqsOf(content) {
  return content
    .toString('utf8')
    .split('\n')
    .filter(line => line.length > 0)
    .slice(1)
    .map(line => JSON.parse(line).seq)
}

async function makeTemp() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-session-sync-live-'))
  return { root, clean: () => fs.rm(root, { recursive: true, force: true }) }
}

async function writeFileAt(root, rel, content) {
  const target = path.join(root, ...rel.split('/'))
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, content)
  return target
}

test('prune never deletes a live session log when the mirror entry disappears (#39)', async (t) => {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const sessionRoot = path.join(root, 'sessions')
  const repoDir = path.join(root, 'repo')
  const mirrorRoot = path.join(repoDir, 'sessions')
  await fs.mkdir(path.join(repoDir, '.git'), { recursive: true })
  const rel = `--local-proj--/${SESSION_ID}/session.v4.jsonl`
  const content = sessionLog(path.join(root, 'proj'), [0, 1, 2])

  // 该副本是本插件从一次 pull 恢复出来的（restore 状态里记了它的哈希）。
  await writeFileAt(mirrorRoot, rel, content)
  const restored = await restoreSessionRoot({ repoDir, mirrorRoot, sessionRoot })
  assert.equal(restored.restored, 1)
  const localPath = path.join(sessionRoot, ...rel.split('/'))
  assert.deepEqual(await fs.readFile(localPath), content)

  // 远端随后删除了该条目（镜像里已不存在），而会话正被宿主持有。
  await fs.unlink(path.join(mirrorRoot, ...rel.split('/')))
  const live = await pruneRestoredSessions({
    repoDir,
    mirrorRoot,
    sessionRoot,
    isSessionLive: sessionId => sessionId === SESSION_ID,
  })
  assert.deepEqual(live.pruned, [])
  assert.deepEqual(live.keptLive, [rel])
  assert.deepEqual(await fs.readFile(localPath), content, 'the live session log must stay byte-identical')
  const state = JSON.parse(await fs.readFile(path.join(repoDir, RESTORE_STATE_FILE), 'utf8'))
  assert.equal(typeof state.files[rel], 'string', 'the restore-state entry is kept so a later pull can prune it')

  // 探针自身失败同样按“持有”处理：读不到活会话状态时绝不删。
  const failedProbe = await pruneRestoredSessions({
    repoDir,
    mirrorRoot,
    sessionRoot,
    isSessionLive: () => { throw new Error('session store unavailable') },
  })
  assert.deepEqual(failedProbe.pruned, [])
  assert.deepEqual(failedProbe.keptLive, [rel])
  assert.deepEqual(await fs.readFile(localPath), content)

  // 宿主释放后，下一次 pull 仍按记录的哈希清理。
  const released = await pruneRestoredSessions({ repoDir, mirrorRoot, sessionRoot, isSessionLive: () => false })
  assert.deepEqual(released.pruned, [rel])
  assert.deepEqual(released.keptLive, [])
  await assert.rejects(fs.stat(localPath), { code: 'ENOENT' })
})

test('restore never rewrites a live session log, so the host seq stays strictly increasing (#35)', async (t) => {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const sessionRoot = path.join(root, 'sessions')
  const repoDir = path.join(root, 'repo')
  const mirrorRoot = path.join(repoDir, 'sessions')
  await fs.mkdir(path.join(repoDir, '.git'), { recursive: true })
  const rel = `--local-proj--/${SESSION_ID}/session.v4.jsonl`
  const cwd = path.join(root, 'proj')

  // 本机日志（宿主持有，内存游标在 seq 3）；镜像里已合并了另一台设备的 3..4。
  const localContent = sessionLog(cwd, [0, 1, 2])
  const mirrorContent = sessionLog(cwd, [0, 1, 2, 3, 4])
  const localPath = await writeFileAt(sessionRoot, rel, localContent)
  await writeFileAt(mirrorRoot, rel, mirrorContent)

  const result = await restoreSessionRoot({
    repoDir,
    mirrorRoot,
    sessionRoot,
    isSessionLive: sessionId => sessionId === SESSION_ID,
  })
  assert.equal(result.liveSkipped, 1)
  assert.equal(result.restored, 0)
  assert.equal(result.unchanged, 0)
  assert.deepEqual(await fs.readFile(localPath), localContent, 'the live log is never written underneath the host')

  // 宿主的下一次追加从它自己的游标（3）继续：文件里的 seq 仍然严格递增且不重复。
  await fs.appendFile(localPath, eventLine(3))
  const seqs = seqsOf(await fs.readFile(localPath))
  assert.deepEqual(seqs, [0, 1, 2, 3])
  assert.equal(new Set(seqs).size, seqs.length, 'restore must not create duplicate seq values')

  // 会话释放后同一次恢复会正常写入镜像字节（不是永久跳过）。
  const released = await restoreSessionRoot({ repoDir, mirrorRoot, sessionRoot, isSessionLive: () => false })
  assert.equal(released.liveSkipped, 0)
  assert.equal(released.restored, 1)
  assert.deepEqual(seqsOf(await fs.readFile(localPath)), [0, 1, 2, 3, 4])
})

test('a live projected session keeps its local copy and projection entry (#35)', async (t) => {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const sessionRoot = path.join(root, 'sessions')
  const repoDir = path.join(root, 'repo')
  const mirrorRoot = path.join(repoDir, 'sessions')
  const localRoot = path.join(root, 'local')
  await fs.mkdir(path.join(repoDir, '.git'), { recursive: true })
  const cwdMap = normalizeCwdMap([{ from: FOREIGN_PREFIX, to: localRoot }])
  const canonicalRel = `${projectKey(FOREIGN_CWD)}/${SESSION_ID}/session.v4.jsonl`
  const projectedRel = `${projectKey(path.join(localRoot, 'proj'))}/${SESSION_ID}/session.v4.jsonl`

  const first = sessionLog(FOREIGN_CWD, [0, 1])
  await writeFileAt(mirrorRoot, canonicalRel, first)
  const restored = await restoreSessionRoot({ repoDir, mirrorRoot, sessionRoot, cwdMap })
  assert.equal(restored.cwdMapped, 1)
  const localPath = path.join(sessionRoot, ...projectedRel.split('/'))
  // 投影副本的 header 已被改写成本机 cwd；以它作为“不允许被活会话恢复改写”的基线。
  const projectedFirst = await fs.readFile(localPath)
  assert.deepEqual(seqsOf(projectedFirst), [0, 1])

  // 远端又追加了一条；该会话此刻被宿主持有。
  await writeFileAt(mirrorRoot, canonicalRel, sessionLog(FOREIGN_CWD, [0, 1, 2]))
  const live = await restoreSessionRoot({
    repoDir,
    mirrorRoot,
    sessionRoot,
    cwdMap,
    isSessionLive: sessionId => sessionId === SESSION_ID,
  })
  assert.equal(live.liveSkipped, 1)
  assert.deepEqual(await fs.readFile(localPath), projectedFirst, 'the projected live copy is not rewritten')
  const projection = JSON.parse(await fs.readFile(path.join(repoDir, '.git', 'dsh-session-sync-projection.json'), 'utf8'))
  assert.ok(
    projection.entries.some(entry => entry.projectedRel === projectedRel),
    'the projection entry survives, so the stale-projection cleanup never deletes a live copy',
  )

  // 释放后恢复：投影位置收到合并后的字节。
  const released = await restoreSessionRoot({ repoDir, mirrorRoot, sessionRoot, cwdMap, isSessionLive: () => false })
  assert.equal(released.cwdMapped, 1)
  assert.deepEqual(seqsOf(await fs.readFile(localPath)), [0, 1, 2])
})

// 导入过滤（importMode: non-archived）走同一条 restore 路径：归档会话不导入，
// 但已导入的本地副本与投影条目必须保留——过滤只管"导入哪些"，不替用户清理。
// 探针失败按"未归档"处理（fail-open）：归档状态是导入策略，不是安全边界。

test('an archived projected session is not imported on a cold restore', async (t) => {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const sessionRoot = path.join(root, 'sessions')
  const repoDir = path.join(root, 'repo')
  const mirrorRoot = path.join(repoDir, 'sessions')
  const localRoot = path.join(root, 'local')
  await fs.mkdir(path.join(repoDir, '.git'), { recursive: true })
  const cwdMap = normalizeCwdMap([{ from: FOREIGN_PREFIX, to: localRoot }])
  const canonicalRel = `${projectKey(FOREIGN_CWD)}/${SESSION_ID}/session.v4.jsonl`
  const projectedRel = `${projectKey(path.join(localRoot, 'proj'))}/${SESSION_ID}/session.v4.jsonl`

  await writeFileAt(mirrorRoot, canonicalRel, sessionLog(FOREIGN_CWD, [0, 1]))
  const result = await restoreSessionRoot({
    repoDir,
    mirrorRoot,
    sessionRoot,
    cwdMap,
    isSessionArchived: sessionId => sessionId === SESSION_ID,
  })
  assert.equal(result.archivedSkipped, 1)
  assert.equal(result.restored, 0)
  await assert.rejects(fs.readFile(path.join(sessionRoot, ...projectedRel.split('/'))), { code: 'ENOENT' })
})

test('an already-imported archived session keeps its copy and imports again once unarchived', async (t) => {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const sessionRoot = path.join(root, 'sessions')
  const repoDir = path.join(root, 'repo')
  const mirrorRoot = path.join(repoDir, 'sessions')
  const localRoot = path.join(root, 'local')
  await fs.mkdir(path.join(repoDir, '.git'), { recursive: true })
  const cwdMap = normalizeCwdMap([{ from: FOREIGN_PREFIX, to: localRoot }])
  const canonicalRel = `${projectKey(FOREIGN_CWD)}/${SESSION_ID}/session.v4.jsonl`
  const projectedRel = `${projectKey(path.join(localRoot, 'proj'))}/${SESSION_ID}/session.v4.jsonl`

  // 先正常导入一次。
  await writeFileAt(mirrorRoot, canonicalRel, sessionLog(FOREIGN_CWD, [0, 1]))
  const first = await restoreSessionRoot({ repoDir, mirrorRoot, sessionRoot, cwdMap })
  assert.equal(first.cwdMapped, 1)
  const localPath = path.join(sessionRoot, ...projectedRel.split('/'))
  const before = await fs.readFile(localPath)

  // 远端追加了一条；该会话此刻被标记归档：不更新、不删除，投影条目保留。
  await writeFileAt(mirrorRoot, canonicalRel, sessionLog(FOREIGN_CWD, [0, 1, 2]))
  const archived = await restoreSessionRoot({
    repoDir,
    mirrorRoot,
    sessionRoot,
    cwdMap,
    isSessionArchived: sessionId => sessionId === SESSION_ID,
  })
  assert.equal(archived.archivedSkipped, 1)
  assert.equal(archived.restored, 0)
  assert.deepEqual(await fs.readFile(localPath), before, 'the existing copy must not be updated or deleted')
  const projection = JSON.parse(await fs.readFile(path.join(repoDir, '.git', 'dsh-session-sync-projection.json'), 'utf8'))
  assert.ok(
    projection.entries.some(entry => entry.projectedRel === projectedRel),
    'the projection entry survives, so the stale-projection cleanup never deletes an imported copy',
  )

  // 取消归档后恢复：投影位置收到追加的字节。
  const unarchived = await restoreSessionRoot({ repoDir, mirrorRoot, sessionRoot, cwdMap })
  assert.equal(unarchived.archivedSkipped, 0)
  assert.equal(unarchived.restored, 1)
  assert.deepEqual(seqsOf(await fs.readFile(localPath)), [0, 1, 2])
})
