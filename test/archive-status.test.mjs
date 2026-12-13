// test/archive-status.test.mjs — 归档状态清单（sync down 的导入过滤依据）。
// 覆盖：解析/合并语义（at 最新者胜、同一时刻归档优先）、发布（首写/无变化不写/
// 取消归档墓碑/重新归档）、读取（多设备合并 + 坏文件告警）、设备 id 路径安全。

import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  archiveStatusRelPath,
  mergeArchiveEntries,
  parseArchiveStatus,
  publishArchiveStatus,
  readArchiveStatus,
} from '../lib/archive-status.mjs'

async function makeTemp() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-session-sync-archive-'))
  return { root, clean: () => fs.rm(root, { recursive: true, force: true }) }
}

function doc(deviceId, entries) {
  return `${JSON.stringify({ version: 1, deviceId, updatedAt: '2026-11-30T00:00:00.000Z', entries })}\n`
}

test('parses a status file and rejects malformed shapes', () => {
  const parsed = parseArchiveStatus(doc('device-a', { 'session-1': { archived: true, at: 100 } }))
  assert.equal(parsed.ok, true)
  assert.equal(parsed.entries.get('session-1').archived, true)
  assert.equal(parsed.entries.get('session-1').at, 100)

  assert.equal(parseArchiveStatus('not json').ok, false)
  assert.equal(parseArchiveStatus(JSON.stringify({ version: 2, deviceId: 'd', entries: {} })).ok, false)
  assert.equal(parseArchiveStatus(doc('d', { s: { archived: 'yes', at: 1 } })).ok, false)
  assert.equal(parseArchiveStatus(doc('d', { s: { archived: true } })).ok, false)
  assert.equal(parseArchiveStatus(doc('../evil', {})).ok, false)
})

test('merges by latest timestamp; a tie keeps the archived side', () => {
  const a = new Map([['s1', { archived: true, at: 100 }], ['s2', { archived: true, at: 100 }]])
  const b = new Map([['s1', { archived: false, at: 200 }], ['s2', { archived: false, at: 100 }]])
  const merged = mergeArchiveEntries([a, b])
  assert.equal(merged.get('s1').archived, false, 'a later unarchive wins')
  assert.equal(merged.get('s2').archived, true, 'the archived side wins a tie')
  const reversed = mergeArchiveEntries([b, a])
  assert.equal(reversed.get('s1').archived, false)
  assert.equal(reversed.get('s2').archived, true)
})

test('publishes only on change, keeps timestamps, and writes unarchive tombstones', async (t) => {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const repoDir = path.join(root, 'repo')
  const file = path.join(repoDir, 'status', 'device-a.json')

  const first = await publishArchiveStatus({ repoDir, deviceId: 'device-a', archivedIds: new Set(['s1']), now: 100 })
  assert.equal(first.changed, true)
  const firstText = await fs.readFile(file, 'utf8')
  assert.equal(JSON.parse(firstText).entries.s1.archived, true)
  assert.equal(JSON.parse(firstText).entries.s1.at, 100)

  const second = await publishArchiveStatus({ repoDir, deviceId: 'device-a', archivedIds: new Set(['s1']), now: 200 })
  assert.equal(second.changed, false, 'an unchanged set must not rewrite the file')
  assert.equal(await fs.readFile(file, 'utf8'), firstText)

  const third = await publishArchiveStatus({ repoDir, deviceId: 'device-a', archivedIds: new Set(), now: 300 })
  assert.equal(third.changed, true)
  const thirdDoc = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.deepEqual(thirdDoc.entries.s1, { archived: false, at: 300 }, 'unarchive is a tombstone, not a deletion')

  const fourth = await publishArchiveStatus({ repoDir, deviceId: 'device-a', archivedIds: new Set(['s1']), now: 400 })
  assert.equal(fourth.changed, true)
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).entries.s1, { archived: true, at: 400 })
})

test('reads and merges every device file, warning on unreadable ones', async (t) => {
  const { root, clean } = await makeTemp()
  t.after(clean)
  const repoDir = path.join(root, 'repo')
  const statusDir = path.join(repoDir, 'status')
  await fs.mkdir(statusDir, { recursive: true })
  await fs.writeFile(path.join(statusDir, 'device-a.json'), doc('device-a', {
    s1: { archived: true, at: 100 },
    s2: { archived: true, at: 100 },
  }))
  await fs.writeFile(path.join(statusDir, 'device-b.json'), doc('device-b', {
    s1: { archived: false, at: 200 },
  }))
  await fs.writeFile(path.join(statusDir, 'broken.json'), '{oops')

  const read = await readArchiveStatus(repoDir)
  assert.equal(read.files.length, 2)
  assert.equal(read.warnings.length, 1)
  assert.match(read.warnings[0], /broken\.json/u)
  assert.equal(read.archived.has('s1'), false, 'device-b unarchived s1 later')
  assert.equal(read.archived.has('s2'), true)
  assert.equal(read.entries.get('s1').at, 200)
})

test('rejects an unsafe device id instead of writing outside status/', () => {
  assert.throws(() => archiveStatusRelPath('../evil'), /unsafe device id/u)
  assert.throws(() => archiveStatusRelPath(''), /unsafe device id/u)
  assert.equal(archiveStatusRelPath('0f9a6c1e-1111-2222-3333-444455556666'), 'status/0f9a6c1e-1111-2222-3333-444455556666.json')
})
