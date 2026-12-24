import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync, constants } from 'node:zlib'
import { repairTitles, repairGroups, repairAfterPull } from '../lib/repair.mjs'

const CHECKSUM = { params: { [constants.ZSTD_c_checksumFlag]: 1 } }

/**
 * Build a multi-frame session log: frame 1 is the header, every later frame one event.
 * @param {object} header - session header.
 * @param {object[]} events - session events.
 * @returns {Buffer} zstd frame sequence.
 */
function buildLog(header, events) {
  const frames = [zstdCompressSync(Buffer.from(`${JSON.stringify(header)}\n`), CHECKSUM)]
  for (const event of events) {
    frames.push(zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`), CHECKSUM))
  }
  return Buffer.concat(frames)
}

/**
 * Create an isolated session tree with one session per entry.
 * @param {Array<{id: string, header: object, events: object[]}>} sessions - sessions to create.
 * @returns {Promise<{root: string, sessionRoot: string, storagesRoot: string, cacheRoot: string}>} fixture.
 */
async function fixture(sessions) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'repair-test-'))
  const sessionRoot = path.join(root, 'sessions')
  const storagesRoot = path.join(root, 'storages')
  const cacheRoot = path.join(storagesRoot, 'session_projcache', 'sessions')
  const project = path.join(sessionRoot, '--project--')
  await fs.mkdir(cacheRoot, { recursive: true })
  for (const session of sessions) {
    const dir = path.join(project, session.id)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(
      path.join(dir, 'session.v4.jsonl.zstd'),
      buildLog(session.header, session.events),
    )
  }
  return { root, sessionRoot, storagesRoot, cacheRoot }
}

/** @returns {{warnings: string[], warn: (m: unknown) => number, info: Function, debug: Function, error: Function}} no-op logger. */
function logger() {
  const warnings = []
  return { warnings, warn: (m) => warnings.push(String(m)), info: () => {}, debug: () => {}, error: () => {} }
}

test('repairTitles creates a predecessor record from the last title event', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'repair-work-'))
  const header = { type: 'session', version: 4, id: 's1', createdAt: 1000, cwd: work, isSeeded: false }
  const f = await fixture([{
    id: 's1',
    header,
    events: [
      { type: 'session/title', seq: 4, data: { title: 'first' } },
      { type: 'session/title', seq: 9, data: { title: 'final' } },
    ],
  }])
  try {
    const stats = await repairTitles({ sessionRoot: f.sessionRoot, storagesRoot: f.storagesRoot, logger: logger() })
    assert.equal(stats.created, 1)
    assert.equal(stats.filled, 0)
    assert.deepEqual(stats.failures, [])

    const record = JSON.parse(await fs.readFile(path.join(f.cacheRoot, 's1.json'), 'utf8'))
    assert.equal(record.record.rows.title.val, 'final')
    assert.equal(record.record.rows.title.seq, 9)
    assert.equal(record.record.rows.title.ver, 1)
    assert.equal(record.record.identity.createdAt, 1000)
    assert.equal(record.record.identity.cwd, work)
    // Predecessor semantics: no formatVersion means the title is served as a
    // listing hint but the row can never seed a fold.
    assert.equal(record.record.identity.formatVersion, undefined)
    assert.equal(record.version, 7)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('repairTitles fills an empty title row and preserves existing state', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'repair-work-'))
  const header = { type: 'session', version: 4, id: 's2', createdAt: 2000, cwd: work, isSeeded: false }
  const f = await fixture([{
    id: 's2',
    header,
    events: [{ type: 'session/title', seq: 6, data: { title: 'filled' } }],
  }])
  try {
    await fs.writeFile(path.join(f.cacheRoot, 's2.json'), JSON.stringify({
      version: 7,
      record: {
        identity: { formatVersion: 4, createdAt: 2000, cwd: work, isSeeded: false },
        rows: {
          title: { ver: 1, seq: 3, val: '' },
          sandboxMode: { ver: 1, seq: 5, val: 'workspace-write' },
        },
      },
    }))
    const stats = await repairTitles({ sessionRoot: f.sessionRoot, storagesRoot: f.storagesRoot, logger: logger() })
    assert.equal(stats.filled, 1)
    const record = JSON.parse(await fs.readFile(path.join(f.cacheRoot, 's2.json'), 'utf8'))
    assert.equal(record.record.rows.title.val, 'filled')
    assert.equal(record.record.rows.title.seq, 5)
    assert.equal(record.record.rows.sandboxMode.val, 'workspace-write')
    assert.equal(record.record.identity.formatVersion, 4)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('repairTitles is idempotent and skips sessions without a title event', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'repair-work-'))
  const header = { type: 'session', version: 4, id: 's3', createdAt: 3000, cwd: work, isSeeded: false }
  const f = await fixture([
    { id: 's3', header, events: [{ type: 'session/title', seq: 2, data: { title: 'kept' } }] },
    { id: 's4', header: { ...header, id: 's4', createdAt: 4000 }, events: [{ type: 'user/message', seq: 1, data: {} }] },
  ])
  try {
    const first = await repairTitles({ sessionRoot: f.sessionRoot, storagesRoot: f.storagesRoot, logger: logger() })
    assert.equal(first.created, 1)
    assert.equal(first.skipped, 1)
    const second = await repairTitles({ sessionRoot: f.sessionRoot, storagesRoot: f.storagesRoot, logger: logger() })
    assert.equal(second.created, 0)
    assert.equal(second.filled, 0)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('repairTitles does not create a cache tree when the host has none', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'repair-work-'))
  const header = { type: 'session', version: 4, id: 's5', createdAt: 5000, cwd: work, isSeeded: false }
  const f = await fixture([{ id: 's5', header, events: [{ type: 'session/title', seq: 1, data: { title: 'x' } }] }])
  const emptyRoot = path.join(f.root, 'no-storages')
  try {
    const stats = await repairTitles({ sessionRoot: f.sessionRoot, storagesRoot: emptyRoot, logger: logger() })
    assert.equal(stats.created, 0)
    assert.equal(stats.filled, 0)
    await assert.rejects(fs.stat(emptyRoot))
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('repairGroups uses the host API, skips cwd-less sessions, and is idempotent', async () => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'repair-work-'))
  const withCwd = { type: 'session', version: 4, id: 'g1', createdAt: 1000, cwd: work, isSeeded: false }
  const withoutCwd = { type: 'session', version: 4, id: 'g2', createdAt: 2000, isSeeded: false }
  const f = await fixture([
    { id: 'g1', header: withCwd, events: [] },
    { id: 'g2', header: withoutCwd, events: [] },
  ])

  /** @type {Array<{path: string, ids: string[]}>} */
  const workspaces = []
  const registry = {
    list: () => workspaces,
    create: async (target) => {
      const canonical = await fs.realpath(target)
      const existing = workspaces.find((w) => w.path === canonical)
      if (existing !== undefined) return existing
      const ws = {
        path: canonical,
        ids: [],
        get sessionIds() { return this.ids },
        async attachSession(id) {
          if (id !== 'g1') throw new Error('unexpected session')
          if (!this.ids.includes(id)) this.ids.unshift(id)
        },
      }
      workspaces.push(ws)
      return ws
    },
  }
  const ctx = { get: (name) => name === 'workspaceRegistry' ? registry : undefined }
  try {
    const first = await repairGroups({ sessionRoot: f.sessionRoot, ctx, logger: logger() })
    assert.equal(first.supported, true)
    assert.equal(first.created, 1)
    assert.equal(first.attached, 1)
    assert.equal(first.skipped, 1)
    assert.equal(workspaces[0].path, await fs.realpath(work))
    assert.deepEqual(workspaces[0].ids, ['g1'])

    const second = await repairGroups({ sessionRoot: f.sessionRoot, ctx, logger: logger() })
    assert.equal(second.created, 0)
    assert.equal(second.attached, 0)
    assert.equal(workspaces.length, 1)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
    await fs.rm(work, { recursive: true, force: true })
  }
})

test('repairGroups recognizes DSH 0.4.0 multi-folder workspace paths[] without duplicating', async () => {
  const dirA = await fs.mkdtemp(path.join(os.tmpdir(), 'repair-multi-a-'))
  const dirB = await fs.mkdtemp(path.join(os.tmpdir(), 'repair-multi-b-'))
  const realA = await fs.realpath(dirA)
  const realB = await fs.realpath(dirB)
  const f = await fixture([
    { id: 'm1', header: { type: 'session', version: 4, id: 'm1', createdAt: 1000, cwd: dirB, isSeeded: false }, events: [] },
  ])
  let createCalled = 0
  const registry = {
    list: () => [{ paths: [realA, realB], sessionIds: [] }],
    create: async () => {
      createCalled += 1
      throw new Error('should not create duplicate workspace for secondary multi-folder root')
    },
  }
  const ctx = { get: (name) => name === 'workspaceRegistry' ? registry : undefined }
  try {
    const stats = await repairGroups({ sessionRoot: f.sessionRoot, ctx, logger: logger() })
    assert.equal(stats.supported, true)
    assert.equal(stats.created, 0)
    assert.equal(createCalled, 0)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
    await fs.rm(dirA, { recursive: true, force: true })
    await fs.rm(dirB, { recursive: true, force: true })
  }
})

test('repairGroups degrades cleanly when no registry is exposed', async () => {
  const f = await fixture([{
    id: 'g3',
    header: { type: 'session', version: 4, id: 'g3', createdAt: 1, cwd: os.tmpdir(), isSeeded: false },
    events: [],
  }])
  try {
    const stats = await repairGroups({ sessionRoot: f.sessionRoot, ctx: { get: () => undefined }, logger: logger() })
    assert.equal(stats.supported, false)
    assert.equal(stats.created, 0)
    assert.equal(stats.attached, 0)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})

test('repairAfterPull returns both result blocks', async () => {
  const f = await fixture([{
    id: 'a1',
    header: { type: 'session', version: 4, id: 'a1', createdAt: 1, cwd: os.tmpdir(), isSeeded: false },
    events: [{ type: 'session/title', seq: 1, data: { title: 'a' } }],
  }])
  try {
    const result = await repairAfterPull({
      sessionRoot: f.sessionRoot,
      storagesRoot: f.storagesRoot,
      ctx: { get: () => undefined },
      logger: logger(),
    })
    assert.ok(result.titles !== undefined)
    assert.ok(result.groups !== undefined)
  } finally {
    await fs.rm(f.root, { recursive: true, force: true })
  }
})
