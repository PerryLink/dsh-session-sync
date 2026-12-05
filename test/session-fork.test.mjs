// test/session-fork.test.mjs — T（0.2.3-alpha.4）Session fork 迁移的运行时闸。
//
// T 移除了同步的 `ctx.sessions.fork`；插件改走 R4：`readonlyView().fork`（异步、
// 显式 childId、at 必填）→ prepare → flush → effect 内 enter/announce。空源没有
// 可 fork 的事件，按 R1 新建 seeded 空子会话（构造时补 inherited marker）。这里用
// 真实的 SessionStore + PersistedSessionDataService（不挂持久化后端，fork 仍工作，
// 见 B-SESSION-RESEARCH.md R7）验证两条路径与旧 fork 的 header 形状（只带 cwd +
// isSeeded，不写 parentSession）。
// @module dsh-session-sync/test/session-fork.test

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { forkLiveSession } from '../index.mjs'

/** 真实 SessionStore + 真实 data 服务（无 persistence 后端：create/fork 内存可用）。 */
async function mount() {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  return ctx
}

/** R7：经 data 服务建 live 会话，进入 store 并 announce。 */
async function createLive(ctx, id) {
  const data = await ctx.sessionData.create(SessionId(id), {})
  const session = ctx.sessions.prepare(data, { mode: 'create' })
  await data.flush()
  ctx.effect(function* () {
    const detach = ctx.sessions.enter(session)
    try { ctx.sessions.announce(session) } catch (error) { detach(); throw error }
    yield async () => { await data.close().catch(() => undefined); detach() }
  }, `test: createLive ${id}`)
  return session
}

test('forkLiveSession forks a live source at its last event and keeps the legacy header shape', async () => {
  const ctx = await mount()
  try {
    const parent = await createLive(ctx, 'fork-parent')
    parent.append('turn/start', { turn: 1 })
    parent.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const child = await forkLiveSession(ctx, parent, SessionId('fork-child'))
    assert.equal(ctx.sessions.get(SessionId('fork-child')), child, 'the child must be live in the store')
    assert.equal(child.inheritedEventCount, 2)
    assert.equal(child.header.isSeeded, true)
    assert.equal(child.header.parentSession, undefined, 'the old fork did not stamp parentSession')
    assert.deepEqual(child.snapshotEvents().map(event => event.type), ['turn/start', 'turn/end', 'session/end-seed'])
    assert.deepEqual(child.snapshotEvents().at(-1)?.data, { inherited: true })
    child.append('turn/start', { turn: 2 })
    assert.equal(child.seq, 4, 'an announced child must accept appends')
  } finally {
    await ctx.fiber.dispose()
  }
})

test('forkLiveSession creates a seeded empty child when the source has no events', async () => {
  const ctx = await mount()
  try {
    const parent = await createLive(ctx, 'fork-empty-parent')
    assert.equal(parent.seq, 0)
    const child = await forkLiveSession(ctx, parent, SessionId('fork-empty-child'))
    assert.equal(child.header.isSeeded, true)
    assert.equal(child.inheritedEventCount, 0)
    assert.deepEqual(child.snapshotEvents().map(event => event.type), ['session/end-seed'])
    assert.deepEqual(child.snapshotEvents()[0]?.data, { inherited: true })
  } finally {
    await ctx.fiber.dispose()
  }
})
