// test/repair-after-pull.test.mjs — pull 之后补齐派生缓存（PR #42）。
//
// 修复点：镜像只携带不透明会话字节；宿主的标题投影（session_projcache）和
// workspace 分组都不在同步范围内，也不会因为新文件出现而自动补齐。repairAfterPull
// （默认 true）在 pull 的后置步骤里补齐它们。
//
// 这里覆盖接线层（单元语义见 test/repair.test.mjs）：
// - 真正合并的 pull 之后会补标题；
// - 没有远端新提交的空闲 pull 也会补（与 #36 的 restore 后置步骤对齐）；
// - 关闭 repairAfterPull 时什么都不写；
// - 补齐出错只记警告，绝不让一次成功的 pull 变成失败。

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

const REL = 'p/remote/session.v4.jsonl'

/** 会话日志：首行 header，次行 title 事件（repairTitles 取最后一个 title）。 */
function logWithTitle(cwd) {
  const header = { type: 'session', version: 4, id: 'remote', createdAt: 1000, cwd, isSeeded: false }
  const title = { type: 'session/title', seq: 3, data: { title: 'repaired title' } }
  return `${JSON.stringify(header)}\n${JSON.stringify(title)}\n`
}

const quietLogger = () => ({ debug() {}, info() {}, warn() {}, error() {} })

async function makeTemp() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-session-sync-repair-'))
  return { root, clean: () => fs.rm(root, { recursive: true, force: true }) }
}

async function setupDevice(root, name, deviceId, remotePath, extra = {}) {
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
    isSessionLive: () => false,
    reportMeta() {},
    reportError() {},
    onForks() {},
    logger: quietLogger(),
    ...extra,
  })
  return { sessionRoot, repoDir, engine, git }
}

async function writeSession(sessionRoot, rel, content) {
  const target = path.join(sessionRoot, ...rel.split('/'))
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, content)
}

test('a merged pull tops up titles and a later idle pull repairs them again', { skip: !GIT_OK && 'git binary not available' }, async (t) => {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const remotePath = path.join(root, 'remote.git')
  spawnSync('git', ['init', '--bare', remotePath], { stdio: 'ignore' })

  // A 推一个带 title 的会话；B 的宿主投影缓存目录存在（宿主用过缓存）。
  const a = await setupDevice(root, 'A', 'aaaaaaaa', remotePath)
  await writeSession(a.sessionRoot, REL, logWithTitle(root))
  assert.equal((await a.engine.push()).ok, true)

  const storagesRoot = path.join(root, 'B', 'storages')
  const cacheRoot = path.join(storagesRoot, 'session_projcache', 'sessions')
  await fs.mkdir(cacheRoot, { recursive: true })
  const b = await setupDevice(root, 'B', 'bbbbbbbb', remotePath, {
    storagesRoot,
    ctx: { get: () => undefined },
    repairAfterPull: true,
  })

  const merged = await b.engine.pull()
  assert.equal(merged.ok, true, `pull failed: ${merged.error}`)
  assert.equal(merged.pulled, true)
  assert.equal(merged.restored, 1)
  assert.equal(merged.titlesRepaired?.created, 1, 'a merged pull tops up the missing title')
  const record = JSON.parse(await fs.readFile(path.join(cacheRoot, 'remote.json'), 'utf8'))
  assert.equal(record.record.rows.title.val, 'repaired title')

  // 空闲 pull（远端无新提交）同样执行补齐：删掉缓存记录后应被重新补上。
  await fs.rm(path.join(cacheRoot, 'remote.json'))
  const idle = await b.engine.pull()
  assert.equal(idle.ok, true, `idle pull failed: ${idle.error}`)
  assert.equal(idle.pulled, false)
  assert.equal(idle.restored, 0)
  assert.equal(idle.titlesRepaired?.created, 1, 'the idle pull also tops up the title')
  assert.equal(JSON.parse(await fs.readFile(path.join(cacheRoot, 'remote.json'), 'utf8')).record.rows.title.val, 'repaired title')
})

test('repairAfterPull: false writes nothing and repair errors never fail a pull', { skip: !GIT_OK && 'git binary not available' }, async (t) => {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const remotePath = path.join(root, 'remote.git')
  spawnSync('git', ['init', '--bare', remotePath], { stdio: 'ignore' })

  const a = await setupDevice(root, 'A', 'aaaaaaaa', remotePath)
  await writeSession(a.sessionRoot, REL, logWithTitle(root))
  assert.equal((await a.engine.push()).ok, true)

  // 关闭开关：不创建、不写缓存。
  const storagesRoot = path.join(root, 'B', 'storages')
  const cacheRoot = path.join(storagesRoot, 'session_projcache', 'sessions')
  await fs.mkdir(cacheRoot, { recursive: true })
  const off = await setupDevice(root, 'B', 'bbbbbbbb', remotePath, { storagesRoot, repairAfterPull: false })
  const noRepair = await off.engine.pull()
  assert.equal(noRepair.ok, true, `pull failed: ${noRepair.error}`)
  assert.equal(noRepair.titlesRepaired, undefined)
  await assert.rejects(fs.stat(path.join(cacheRoot, 'remote.json')))

  // 补齐内部抛错（这里让 ctx.get 抛出）：pull 仍然成功，只是没有 title/groups 结果。
  const throwingCtx = { get() { throw new Error('workspaceRegistry exploded') } }
  const c = await setupDevice(root, 'C', 'cccccccc', remotePath, {
    storagesRoot: path.join(root, 'C', 'storages'),
    ctx: throwingCtx,
    repairAfterPull: true,
  })
  const soft = await c.engine.pull()
  assert.equal(soft.ok, true, `a repair failure must not fail the pull: ${soft.error}`)
  assert.equal(soft.restored, 1)
})
