// test/idle-restore.test.mjs — 空闲 pull 也执行 restore/prune（#36）。
//
// 旧实现把 restore/prune 放在「真的合并了什么」之后（lib/engine.mjs 的五条
// 「无变化」早退都在它之前），于是远端没有新提交的 pull 永远不补本地：
// 镜像里有、本机会话库没有的会话只能等另一台设备再推一次才回到宿主列表
// （issue #36：6 个会话只存在于镜像里）。
//
// 修复后 restore/prune 是 pull 的后置步骤，所有返回路径都执行；它本身幂等
// （内容相同不重写）并带活会话守卫（isSessionLive 命中的文件既不覆盖也不删除），
// 因此空闲 pull 会补回缺失的会话，却绝不会重写活会话的日志。

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { GitBackend } from '../lib/git.mjs'
import { SyncEngine } from '../lib/engine.mjs'

const GIT_OK = (() => {
  try {
    return spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0
  } catch {
    return false
  }
})()

/** 测试专用真实 git runner（生产路径是 ctx.subprocess，lib 契约一致）。 */
function realRunner(args, opts = {}) {
  const res = spawnSync('git', args, {
    cwd: opts.cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    encoding: opts.binary === true ? null : 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
  const stdout = opts.binary === true
    ? (res.stdout ?? Buffer.alloc(0))
    : String(res.stdout ?? '')
  return Promise.resolve({ code: res.status ?? 0, stdout, stderr: String(res.stderr ?? '') })
}

async function makeTemp() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-session-sync-idle-'))
  return { root, clean: () => fs.rm(root, { recursive: true, force: true }) }
}

/** 两个“设备”共用一个 bare remote；live 是可变集合，测试中途可把会话标成持有中。 */
async function setupDevice(root, name, deviceId, remotePath, live = new Set()) {
  const sessionRoot = path.join(root, name, 'sessions')
  const repoDir = path.join(root, name, 'repo')
  await fs.mkdir(sessionRoot, { recursive: true })
  const git = new GitBackend({
    repoDir,
    remote: remotePath,
    branch: 'main',
    commitName: 'test-sync',
    commitEmail: 'test@local',
    run: realRunner,
    timeoutMs: 60000,
  })
  const engine = new SyncEngine({
    git,
    sessionRoot,
    repoDir,
    remote: remotePath,
    branch: 'main',
    deviceId,
    isSessionLive: (sessionId) => live.has(sessionId),
    reportMeta() {},
    reportError() {},
    onForks() {},
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  })
  return { sessionRoot, repoDir, engine, git, live }
}

async function writeSession(sessionRoot, rel, content) {
  const target = path.join(sessionRoot, ...rel.split('/'))
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, content)
}

async function hasLocal(device, rel) {
  try {
    await fs.access(path.join(device.sessionRoot, ...rel.split('/')))
    return true
  } catch {
    return false
  }
}

async function readLocal(device, rel) {
  return fs.readFile(path.join(device.sessionRoot, ...rel.split('/')), 'utf8')
}

async function setupPair(t) {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const remotePath = path.join(root, 'remote.git')
  spawnSync('git', ['init', '--bare', remotePath], { stdio: 'ignore' })
  const a = await setupDevice(root, 'A', 'aaaaaaaa', remotePath)
  const b = await setupDevice(root, 'B', 'bbbbbbbb', remotePath)
  return { root, remotePath, a, b }
}

const REL = 'p/remote/session.jsonl'
const LIVE_REL = 'p/live/session.jsonl'

test('an idle pull restores a session that only exists in the mirror (#36)', { skip: !GIT_OK && 'git binary not available' }, async (t) => {
  const { a, b } = await setupPair(t)

  // A 的会话推到远端；B 首次 pull（有远端新提交）把它恢复到本机会话库。
  await writeSession(a.sessionRoot, REL, 'from-A\n')
  assert.equal((await a.engine.push()).ok, true)
  const firstPull = await b.engine.pull()
  assert.equal(firstPull.ok, true, `B first pull failed: ${firstPull.error}`)
  assert.equal(firstPull.pulled, true)
  assert.equal(await hasLocal(b, REL), true, 'a merged pull restores the session')

  // 复现 #36 的现场：镜像里有、本机会话库里没有（宿主重建了存储 / 早前恢复被
  // 活会话守卫跳过而磁盘上从没有过这份副本）。
  await fs.rm(path.join(b.sessionRoot, ...REL.split('/')))
  assert.equal(await hasLocal(b, REL), false)

  // 远端没有任何新提交 → 旧实现 pulled:false 且什么都不做，会话永远回不来。
  const idle = await b.engine.pull()
  assert.equal(idle.ok, true, `idle pull failed: ${idle.error}`)
  assert.equal(idle.pulled, false, 'no remote commits were merged')
  assert.equal(idle.merged, undefined, 'no merge happened')
  assert.equal(idle.restored, 1, 'the mirrored session is written back to the local store')
  assert.deepEqual(idle.forks, [])
  assert.equal(await readLocal(b, REL), 'from-A\n', 'the restored bytes reach the session store')

  // 幂等：重复的空闲 pull 不重写、不重复计数。
  const again = await b.engine.pull()
  assert.equal(again.ok, true, `repeated idle pull failed: ${again.error}`)
  assert.equal(again.pulled, false)
  assert.equal(again.restored, 0, 'nothing is rewritten when the local copy already matches the mirror')
  assert.equal(await readLocal(b, REL), 'from-A\n')
})

test('an idle pull never writes under a session held by the host (#35/#39)', { skip: !GIT_OK && 'git binary not available' }, async (t) => {
  const { a, b } = await setupPair(t)

  await writeSession(a.sessionRoot, LIVE_REL, 'from-A\n')
  assert.equal((await a.engine.push()).ok, true)
  assert.equal((await b.engine.pull()).ok, true)
  assert.equal(await hasLocal(b, LIVE_REL), true)

  // 宿主持有该会话（会话 id = 文件的父目录段 `live`），本机副本却不在磁盘上：
  // 这是 #36 与 #35 交叉的现场——空闲 pull 想补回它，但活会话的日志绝不能在
  // 宿主写入器底下凭空出现/被重写。
  b.live.add('live')
  await fs.rm(path.join(b.sessionRoot, ...LIVE_REL.split('/')))

  const guarded = await b.engine.pull()
  assert.equal(guarded.ok, true, `live-guarded pull failed: ${guarded.error}`)
  assert.equal(guarded.pulled, false)
  assert.equal(guarded.restored, 0, 'nothing is written while the host holds the session')
  assert.equal(guarded.liveSkipped, 1)
  assert.equal(await hasLocal(b, LIVE_REL), false, 'the live session is left exactly as it was')
  assert.ok(guarded.warnings.some(warning => /held by the host/u.test(warning)))

  // 会话释放后，下一次空闲 pull 照常补齐（不需要远端再有新提交）。
  b.live.delete('live')
  const released = await b.engine.pull()
  assert.equal(released.ok, true, `released pull failed: ${released.error}`)
  assert.equal(released.pulled, false)
  assert.equal(released.restored, 1)
  assert.equal(released.liveSkipped, 0)
  assert.equal(await readLocal(b, LIVE_REL), 'from-A\n')
})

test('an idle pull prunes a pulled deletion once the session is released (#39)', { skip: !GIT_OK && 'git binary not available' }, async (t) => {
  const { a, b } = await setupPair(t)

  await writeSession(a.sessionRoot, REL, 'from-A\n')
  assert.equal((await a.engine.push()).ok, true)
  assert.equal((await b.engine.pull()).ok, true)
  assert.equal(await hasLocal(b, REL), true)

  // 会话在 B 上是活的：A 删除并推送后，B 的 prune 只登记、不删文件。
  b.live.add('remote')
  await fs.rm(path.join(a.sessionRoot, ...REL.split('/')))
  const deletion = await a.engine.push()
  assert.equal(deletion.ok, true, `A delete push failed: ${deletion.error}`)
  assert.equal(deletion.deleted, 1)

  const mergedDeletion = await b.engine.pull()
  assert.equal(mergedDeletion.ok, true, `B deletion pull failed: ${mergedDeletion.error}`)
  assert.equal(mergedDeletion.pulled, true)
  assert.deepEqual(mergedDeletion.keptLive, [REL], 'the live copy is kept and the deletion deferred')
  assert.equal(await hasLocal(b, REL), true)

  // 宿主释放后，空闲 pull 的后置 prune 补做删除——同样不需要远端再有新提交。
  b.live.delete('remote')
  const idle = await b.engine.pull()
  assert.equal(idle.ok, true, `idle prune pull failed: ${idle.error}`)
  assert.equal(idle.pulled, false)
  assert.equal(idle.restored, 0)
  assert.deepEqual(idle.keptLive, [])
  assert.equal(await hasLocal(b, REL), false, 'the deferred deletion is applied on an idle pull')
})
