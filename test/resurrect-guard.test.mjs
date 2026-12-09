// test/resurrect-guard.test.mjs — push 侧复活防护（#39 的 push 半边）。
//
// 远端删除在镜像里没有墓碑，只表现为条目消失——与“远端从未有过”在当前树里
// 同形。旧行为下，下一次 push 会把本地副本重新镜像回去：会话仍被宿主持有
// （pull 的 prune 因活会话保护而留下本地副本）或本机就是会话所有者时都能
// 复现，远端删除于是被无声复活。
//
// 修复后：镜像里已消失、但历史里出现过的路径不再写回镜像，push 结果以
// resurrectSkipped（数量）+ resurrectSkippedPaths（样本）+ warning 显式报告；
// 本地新会话照常新增；历史读不到时按“删除过”处理（fail closed，绝不猜）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { GitBackend } from '../lib/git.mjs'
import { SyncEngine } from '../lib/engine.mjs'
import { mirrorSessionRoot } from '../lib/mirror.mjs'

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
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-session-sync-resurrect-'))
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

async function hasMirror(device, rel) {
  try {
    await fs.access(path.join(device.repoDir, 'sessions', ...rel.split('/')))
    return true
  } catch {
    return false
  }
}

/** 远端分支里是否还有该会话文件。 */
function remoteHas(remotePath, rel) {
  return spawnSync('git', ['--git-dir', remotePath, 'cat-file', '-e', `main:sessions/${rel}`], { stdio: 'ignore' }).status === 0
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

const OWNED = 'p/session-11111111-2222-3333-4444-555555555555/session.v4.jsonl'
const FRESH = 'p/session-99999999-8888-7777-6666-555555555555/session.v4.jsonl'

test('a remote deletion is not resurrected by a push from the device that still holds the log', { skip: !GIT_OK && 'git binary not available' }, async (t) => {
  const { remotePath, a, b } = await setupPair(t)

  // A 的会话推到远端；B 拉下来（restore 在 B 的会话根里落了一份本机副本）。
  await writeSession(a.sessionRoot, OWNED, 'line1\n')
  assert.equal((await a.engine.push()).ok, true)
  assert.equal((await b.engine.pull()).ok, true)
  assert.equal(await hasLocal(b, OWNED), true, 'pull restores the session into the local store')

  // 会话随后被宿主持有（活会话）：远端删除到达时 prune 留下本地副本。
  b.live.add('session-11111111-2222-3333-4444-555555555555')
  await fs.rm(path.join(a.sessionRoot, ...OWNED.split('/')))
  const deletion = await a.engine.push()
  assert.equal(deletion.ok, true, `A delete push failed: ${deletion.error}`)
  assert.equal(deletion.deleted, 1)
  assert.equal(remoteHas(remotePath, OWNED), false, 'the deletion reached the remote')

  const pulled = await b.engine.pull()
  assert.equal(pulled.ok, true, `B pull failed: ${pulled.error}`)
  assert.deepEqual(pulled.keptLive, [OWNED], 'the live copy is kept and the deletion is deferred')
  assert.equal(await readLocal(b, OWNED), 'line1\n')
  assert.equal(await hasMirror(b, OWNED), false, 'the merge removed the mirror entry')

  // 关键回归：这次 push 绝不把本地副本镜像回去。
  const push = await b.engine.push()
  assert.equal(push.ok, true, `B push failed: ${push.error}`)
  assert.equal(push.mirrored, 0)
  assert.equal(push.resurrectSkipped, 1, 'the resurrection is reported, not attempted')
  assert.deepEqual(push.resurrectSkippedPaths, [OWNED])
  assert.ok(push.warnings.some(warning => /resurrect a deleted session/u.test(warning)), 'the push warning names the risk')
  assert.equal(remoteHas(remotePath, OWNED), false, 'the remote deletion stays in force')
  assert.equal(await hasMirror(b, OWNED), false, 'the mirror entry is not re-added')
  assert.equal(await readLocal(b, OWNED), 'line1\n', 'the local copy is untouched (nothing is deleted)')

  // 同一个仓库里，真正的新会话照常新增（防护不能把新文件一起拦掉）。
  await writeSession(b.sessionRoot, FRESH, 'fresh\n')
  const freshPush = await b.engine.push()
  assert.equal(freshPush.ok, true, `fresh push failed: ${freshPush.error}`)
  assert.equal(freshPush.mirrored, 1, 'the fresh session is added')
  assert.equal(freshPush.resurrectSkipped, 1, 'only the still-deleted path is reported')
  assert.deepEqual(freshPush.resurrectSkippedPaths, [OWNED])
  assert.equal(remoteHas(remotePath, FRESH), true, 'a new local session still reaches the remote')
  assert.equal(remoteHas(remotePath, OWNED), false, 'and the deleted session stays deleted')
  assert.equal((await a.engine.pull()).ok, true)
  assert.equal(await hasMirror(a, FRESH), true)
  assert.equal(await hasMirror(a, OWNED), false, 'the deletion did not bounce back through A')
})

test('the owner device does not resurrect a session another device deleted', { skip: !GIT_OK && 'git binary not available' }, async (t) => {
  const { remotePath, a, b } = await setupPair(t)

  // A 是本机所有者：会话文件由宿主创建，不在 restore 状态里。
  await writeSession(a.sessionRoot, OWNED, 'owner-line\n')
  assert.equal((await a.engine.push()).ok, true)
  assert.equal((await b.engine.pull()).ok, true)

  // B 先同步一次（把该路径记进自己的源快照），再删掉它并推送。
  assert.equal((await b.engine.push()).ok, true)
  await fs.rm(path.join(b.sessionRoot, ...OWNED.split('/')))
  const deletion = await b.engine.push()
  assert.equal(deletion.ok, true, `B delete push failed: ${deletion.error}`)
  assert.equal(deletion.deleted, 1, 'B owns the path after its own push, so its deletion propagates')
  assert.equal(remoteHas(remotePath, OWNED), false)

  // A 拉取：远端删除落到镜像，但 A 的宿主自有文件不会被 prune（不在 restore 状态）。
  const pulled = await a.engine.pull()
  assert.equal(pulled.ok, true, `A pull failed: ${pulled.error}`)
  assert.equal(await hasMirror(a, OWNED), false)
  assert.equal(await hasLocal(a, OWNED), true, 'the host-owned file is still on disk')

  // 关键回归：A 的 push 不把宿主自有文件重新推回去。
  const push = await a.engine.push()
  assert.equal(push.ok, true, `A push failed: ${push.error}`)
  assert.equal(push.mirrored, 0)
  assert.equal(push.resurrectSkipped, 1)
  assert.deepEqual(push.resurrectSkippedPaths, [OWNED])
  assert.equal(remoteHas(remotePath, OWNED), false, 'the owner device does not resurrect the deletion')
  assert.equal(await readLocal(a, OWNED), 'owner-line\n', 'the local log is preserved')
})

test('an auto-style push that loses the race to a remote deletion reconciles instead of resurrecting', { skip: !GIT_OK && 'git binary not available' }, async (t) => {
  const { remotePath, a, b } = await setupPair(t)

  await writeSession(a.sessionRoot, OWNED, 'line1\n')
  assert.equal((await a.engine.push()).ok, true)
  assert.equal((await b.engine.pull()).ok, true)
  assert.equal((await b.engine.push()).ok, true, 'B records the path in its own source snapshot')

  // A 删除并推送；B 还没拉取就 push（auto-push 的真实路径：被拒 → 调和 → 重推）。
  b.live.add('session-11111111-2222-3333-4444-555555555555')
  await fs.rm(path.join(a.sessionRoot, ...OWNED.split('/')))
  assert.equal((await a.engine.push()).ok, true)
  const push = await b.engine.push()
  assert.equal(push.ok, true, `reconciled push failed: ${push.error}`)
  assert.equal(remoteHas(remotePath, OWNED), false, 'the retried push does not bring the deletion back')
  assert.equal(await hasMirror(b, OWNED), false)
  assert.equal(await hasLocal(b, OWNED), true, 'the live local copy is kept')

  // 调和之后的行也走同一套防护：下一次 push 只报告，不复活。
  const later = await b.engine.push()
  assert.equal(later.ok, true)
  assert.equal(later.resurrectSkipped, 1)
  assert.equal(remoteHas(remotePath, OWNED), false)
})

test('unreadable mirror history fails closed: ambiguous candidates are reported, not pushed', { skip: !GIT_OK && 'git binary not available' }, async (t) => {
  const { remotePath, a, b } = await setupPair(t)

  await writeSession(a.sessionRoot, OWNED, 'line1\n')
  assert.equal((await a.engine.push()).ok, true)
  assert.equal((await b.engine.pull()).ok, true)
  b.live.add('session-11111111-2222-3333-4444-555555555555')
  await fs.rm(path.join(a.sessionRoot, ...OWNED.split('/')))
  assert.equal((await a.engine.push()).ok, true)
  assert.equal((await b.engine.pull()).keptLive.length, 1)

  // 历史探针失败 = 无法区分「远端删除」与「远端从未有」：绝不猜。
  b.git.deletedFromHead = async () => { throw new Error('history unavailable') }
  const push = await b.engine.push()
  assert.equal(push.ok, true, 'the rest of the push still works')
  assert.equal(push.resurrectSkipped, 1)
  assert.deepEqual(push.resurrectSkippedPaths, [OWNED])
  assert.ok(push.warnings.some(warning => /history unavailable/u.test(warning)), 'the probe failure is reported')
  assert.ok(push.warnings.some(warning => /fail closed/u.test(warning)))
  assert.equal(remoteHas(remotePath, OWNED), false, 'nothing is guessed back onto the remote')

  // 歧义代价照实说明：同一次 push 里连新文件也无法证明“从未有过”，同样被拦下。
  await writeSession(b.sessionRoot, FRESH, 'fresh\n')
  const ambiguous = await b.engine.push()
  assert.equal(ambiguous.ok, true)
  assert.equal(ambiguous.mirrored, 0)
  assert.equal(ambiguous.resurrectSkipped, 2)
  assert.equal(remoteHas(remotePath, FRESH), false)
})

test('mirrorSessionRoot skips only the paths the deletion probe reports ("remote deleted" vs "never had")', async (t) => {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const sessionRoot = path.join(root, 'sessions')
  const repoDir = path.join(root, 'repo')
  await fs.mkdir(path.join(repoDir, '.git'), { recursive: true })
  await writeSession(sessionRoot, 's1/gone.jsonl', 'deleted-remotely\n')
  await writeSession(sessionRoot, 's1/new.jsonl', 'brand-new\n')

  const probed = []
  const result = await mirrorSessionRoot({
    sessionRoot,
    repoDir,
    mirrorDir: 'sessions',
    wasDeletedFromMirror: async (rels) => {
      probed.push(...rels)
      return rels.filter(rel => rel === 's1/gone.jsonl')
    },
  })
  assert.deepEqual(probed.sort(), ['s1/gone.jsonl', 's1/new.jsonl'], 'every local-only path is offered to the probe')
  assert.deepEqual(result.resurrectSkipped, ['s1/gone.jsonl'])
  assert.equal(result.mirrored, 1)
  await assert.rejects(fs.access(path.join(repoDir, 'sessions', 's1', 'gone.jsonl')), 'the deleted path is not mirrored back')
  assert.equal(await fs.readFile(path.join(repoDir, 'sessions', 's1', 'new.jsonl'), 'utf8'), 'brand-new\n')

  // 删除语义不受影响：源里真的删掉新文件时，镜像照常删除。
  await fs.unlink(path.join(sessionRoot, 's1', 'new.jsonl'))
  const second = await mirrorSessionRoot({ sessionRoot, repoDir, mirrorDir: 'sessions' })
  assert.deepEqual(second.deleted, ['s1/new.jsonl'])
})
