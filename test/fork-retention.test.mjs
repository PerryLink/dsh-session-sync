// test/fork-retention.test.mjs — fork 保留窗口与显式清理（sync down 之外的清理面）。
// 覆盖：文件名时间戳解析、收集、计划（窗口/未提交/太新）、删除只动计划内的文件。

import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  collectForkFiles,
  forkTimestampOf,
  isForkFile,
  planForkPrune,
  removeForkFiles,
} from '../lib/fork-retention.mjs'

const DAY = 24 * 60 * 60 * 1000

/** 造一个形如 <log>.remote-fork-<stamp>-<dev> 的名字。 */
function forkName(log, at, device = 'a8870216') {
  const d = new Date(at)
  const stamp = [
    String(d.getUTCFullYear()),
    String(d.getUTCMonth() + 1).padStart(2, '0'),
    String(d.getUTCDate()).padStart(2, '0'),
    String(d.getUTCHours()).padStart(2, '0'),
    String(d.getUTCMinutes()).padStart(2, '0'),
    String(d.getUTCSeconds()).padStart(2, '0'),
  ].join('')
  return `${log}.remote-fork-${stamp}-${device}`
}

/** 造一个临时镜像仓库：<tmp>/sessions/<group>/<session>/<file>。 */
async function makeMirror(files) {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-fork-retention-'))
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(repoDir, ...rel.split('/'))
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, content)
  }
  return repoDir
}

test('parses the fork filename timestamp and rejects non-forks', () => {
  const at = Date.UTC(2026, 11, 1, 3, 38, 18)
  const name = forkName('session.v4.jsonl.zstd', at)
  assert.equal(forkTimestampOf(name), at)
  assert.equal(isForkFile(name), true)
  assert.equal(forkTimestampOf('session.v4.jsonl.zstd'), undefined)
  assert.equal(isForkFile('session.v4.jsonl.zstd'), false)
  assert.equal(forkTimestampOf('x.remote-fork-19700101000000-dead'), 0)
})

test('collect finds only fork files under the mirror directory', async () => {
  const now = Date.now()
  const forkRel = `sessions/g/s/one.jsonl.${forkName('', now).slice(1)}`
  const repoDir = await makeMirror({
    [forkRel]: 'x',
    'sessions/g/s/two.jsonl': 'plain log',
    'status/device.json': '{}',
  })
  try {
    const forks = await collectForkFiles(repoDir)
    assert.equal(forks.length, 1)
    assert.match(forks[0].rel, /^sessions\/g\/s\/one\.jsonl\.remote-fork-/u)
    assert.equal(forks[0].size, 1)
    assert.equal(typeof forks[0].at, 'number')
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true })
  }
})

test('plan separates old-tracked, old-uncommitted and too-new forks', () => {
  const now = Date.UTC(2026, 11, 1)
  const old = now - 40 * DAY
  const fresh = now - 2 * DAY
  const forks = [
    { rel: 'sessions/g/a/old-tracked', at: old, size: 10 },
    { rel: 'sessions/g/a/old-untracked', at: old, size: 20 },
    { rel: 'sessions/g/b/fresh-tracked', at: fresh, size: 30 },
    { rel: 'sessions/g/b/no-stamp', at: undefined, size: 40 },
  ]
  const tracked = ['sessions/g/a/old-tracked', 'sessions/g/b/fresh-tracked']
  const plan = planForkPrune({ forks, tracked, now, olderThanDays: 30 })
  assert.deepEqual(plan.candidates, ['sessions/g/a/old-tracked'])
  assert.deepEqual(plan.uncommitted, ['sessions/g/a/old-untracked'])
  assert.deepEqual(plan.tooNew.sort(), ['sessions/g/b/fresh-tracked', 'sessions/g/b/no-stamp'].sort())
  assert.equal(plan.bytes, 10)
})

test('a zero-day window selects every committed fork regardless of age', () => {
  const now = Date.UTC(2026, 11, 1)
  const forks = [
    { rel: 'sessions/g/a/x', at: now - 1000, size: 1 },
    { rel: 'sessions/g/a/y', at: now - DAY, size: 1 },
  ]
  const plan = planForkPrune({ forks, tracked: ['sessions/g/a/x', 'sessions/g/a/y'], now, olderThanDays: 0 })
  assert.deepEqual(plan.candidates, ['sessions/g/a/x', 'sessions/g/a/y'])
})

test('remove deletes exactly the planned paths and leaves the rest', async () => {
  const repoDir = await makeMirror({
    'sessions/g/a/gone.jsonl.remote-fork-20261101000000-aaaaaaaa': 'gone',
    'sessions/g/a/keep.jsonl.remote-fork-20261101000000-aaaaaaaa': 'keep',
    'sessions/g/a/log.jsonl': 'log',
  })
  try {
    const result = await removeForkFiles(repoDir, ['sessions/g/a/gone.jsonl.remote-fork-20261101000000-aaaaaaaa'])
    assert.equal(result.deleted, 1)
    assert.deepEqual(result.failed, [])
    await assert.rejects(fs.access(path.join(repoDir, 'sessions/g/a/gone.jsonl.remote-fork-20261101000000-aaaaaaaa')))
    await fs.access(path.join(repoDir, 'sessions/g/a/keep.jsonl.remote-fork-20261101000000-aaaaaaaa'))
    await fs.access(path.join(repoDir, 'sessions/g/a/log.jsonl'))
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true })
  }
})
