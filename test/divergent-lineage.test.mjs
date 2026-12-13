// test/divergent-lineage.test.mjs — #38：投影推送前的血缘校验。
//
// 现场：一侧跑过上下文压缩（compaction/prune 物理丢事件并抬高 seq 基底）。
// 接收端把会话恢复成投影副本（换 header、正文逐字节保留），之后对端又 compact
// 了同一条日志；下一次推送若把"当前镜像的首帧"直接拼到"恢复时的旧正文 + 本机
// 追加"上，就会写出一份两台设备都没有的日志：中间缺几千个 seq，加载器拒绝。
//
// 修复：拼首帧之前要求 `mirror.rest` 是 `local.rest` 的字节前缀（同一条 append-only
// 血统）。不是前缀 → 拒绝投影推送（caller 计入 cwdProjectionSkipped），镜像里
// 的旧字节保持不变，绝不发布拼接结果。

import test from 'node:test'
import assert from 'node:assert/strict'
import { constants, zstdCompressSync } from 'node:zlib'
import { canonicalizeProjectedFile } from '../lib/projection.mjs'

const CHECKSUM = { params: { [constants.ZSTD_c_checksumFlag]: 1 } }

function frame(line, compressed) {
  const bytes = Buffer.from(`${JSON.stringify(line)}\n`, 'utf8')
  return compressed ? zstdCompressSync(bytes, CHECKSUM) : bytes
}

function header(id, cwd) {
  return { type: 'session', version: 4, id, createdAt: 1000, cwd, isSeeded: false }
}

function event(seq, type = 'user/message') {
  return { type, seq, data: { n: seq } }
}

function buildLog(headerLine, events, compressed) {
  return Buffer.concat([frame(headerLine, compressed), ...events.map(e => frame(e, compressed))])
}

function entry(overrides = {}) {
  return {
    id: 'sess-1',
    canonicalRel: '--origin--/sess-1/session.v4.jsonl.zstd',
    projectedRel: '--local--/sess-1/session.v4.jsonl.zstd',
    originalCwd: '/home/origin/project',
    projectedCwd: '/mnt/local/project',
    readOnly: false,
    compressed: true,
    ...overrides,
  }
}

/** 正常恢复 + 本机追加：镜像正文是本地正文的前缀 → 允许拼接。 */
test('a projected copy that only appended after restore canonicalizes cleanly', () => {
  const mirrored = [event(2), event(3)]
  const appended = [event(4)]
  const mirrorContent = buildLog(header('sess-1', '/home/origin/project'), mirrored, true)
  const localContent = buildLog(header('sess-1', '/mnt/local/project'), [...mirrored, ...appended], true)

  const canonical = canonicalizeProjectedFile({ entry: entry(), localContent, mirrorContent })
  assert.ok(Buffer.isBuffer(canonical))
  // 首帧来自镜像（保留对端迁移），正文逐字节保持本机字节。
  const mirrorHeaderEnd = buildLog(header('sess-1', '/home/origin/project'), [], true).length
  const localHeaderEnd = buildLog(header('sess-1', '/mnt/local/project'), [], true).length
  assert.deepEqual(canonical.subarray(0, mirrorHeaderEnd), mirrorContent.subarray(0, mirrorHeaderEnd))
  assert.deepEqual(canonical.subarray(mirrorHeaderEnd), localContent.subarray(localHeaderEnd))
})

test('plain (uncompressed) logs use the same lineage rule', () => {
  const mirrored = [event(2)]
  const mirrorContent = buildLog(header('sess-1', '/home/origin/project'), mirrored, false)
  const localContent = buildLog(header('sess-1', '/mnt/local/project'), [...mirrored, event(3)], false)
  assert.ok(Buffer.isBuffer(canonicalizeProjectedFile({ entry: entry({ compressed: false }), localContent, mirrorContent })))
})

/** #38 现场：对端 prune 后 seq 基底抬高，正文不再延续本地恢复时的正文。 */
test('a pruned/compacted mirror body is refused instead of spliced (#38)', () => {
  // 本地：恢复时的旧正文（seq 2..4）+ 本机追加（seq 5）。
  const localContent = buildLog(header('sess-1', '/mnt/local/project'), [event(2), event(3), event(4), event(5)], true)
  // 镜像：对端 prune 后从 seq 1200 开始（旧 seq 0..4888 被物理删掉）。
  const prunedMirror = buildLog(header('sess-1', '/home/origin/project'), [event(1200), event(1201)], true)

  const canonical = canonicalizeProjectedFile({ entry: entry(), localContent, mirrorContent: prunedMirror })
  assert.equal(canonical, undefined, 'divergent lineage must never be concatenated')
})

test('a longer local body is not enough: the mirror body must be an exact prefix', () => {
  const localContent = buildLog(header('sess-1', '/mnt/local/project'), [event(2), event(3), event(4), event(5)], true)
  const rewrittenMirror = buildLog(header('sess-1', '/home/origin/project'), [event(2), event(99)], true)
  assert.equal(canonicalizeProjectedFile({ entry: entry(), localContent, mirrorContent: rewrittenMirror }), undefined)
})

test('a mirror body longer than the local body is a torn copy and is refused', () => {
  const localContent = buildLog(header('sess-1', '/mnt/local/project'), [event(2)], true)
  const mirrorContent = buildLog(header('sess-1', '/home/origin/project'), [event(2), event(3)], true)
  assert.equal(canonicalizeProjectedFile({ entry: entry(), localContent, mirrorContent }), undefined)
})

test('without mirror bytes the projection-state header frame is still used (unchanged path)', () => {
  const localContent = buildLog(header('sess-1', '/mnt/local/project'), [event(2)], true)
  const original = buildLog(header('sess-1', '/home/origin/project'), [], true)
  const canonical = canonicalizeProjectedFile({
    entry: entry({ headerFrame: original.toString('base64') }),
    localContent,
  })
  assert.ok(Buffer.isBuffer(canonical))
  assert.deepEqual(canonical, Buffer.concat([original, localContent.subarray(buildLog(header('sess-1', '/mnt/local/project'), [], true).length)]))
})
