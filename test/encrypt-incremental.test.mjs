// test/encrypt-incremental.test.mjs — issue #41: incremental encryption.
//
// The encrypted backend used to age-encrypt every plaintext file on every push.
// age output is randomized, so every ciphertext changed on every push and git
// stored a full tree snapshot each time (209 MB / 294 files; 15 pushes = 2.1 GB;
// the default 120 s command timeout was reached). `encryptTree` now keeps a small
// `encrypted/.enc-manifest.json` ({version, entries: {rel: sha256(plaintext)}})
// and reuses the existing ciphertext whenever the plaintext hash and the
// ciphertext file are both unchanged.
//
// These tests use a fake age runner (no system age needed) and assert the call
// counts directly: unchanged files must not reach the runner at all.

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { GitBackend } from '../lib/git.mjs'
import { EncryptedBackend, encryptTree, decryptTree } from '../lib/encrypted.mjs'
import { ageEncrypt } from '../lib/age.mjs'
import { ENC_MANIFEST_FILE } from '../lib/constants.mjs'

const HEADER = 'AGE-MOCK:'

const GIT_OK = (() => {
  try {
    return spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0
  } catch {
    return false
  }
})()

/** Remove a scratch tree, retrying transient failures (same rationale as encrypted.test.mjs). */
async function removeTree(root) {
  const RETRIABLE = new Set(['ENOTEMPTY', 'EBUSY', 'EPERM', 'ENOENT'])
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fs.rm(root, { recursive: true, force: true })
      return
    } catch (error) {
      if (!RETRIABLE.has(error?.code) || attempt === 4) throw error
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
    }
  }
}

/** Scratch root under the system temp dir (this host: /tmp/encrypt-inc-*). */
async function scratch(t, label) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `encrypt-inc-${label}-`))
  t.after(() => removeTree(root))
  return root
}

/** Recursive file walk (POSIX relative paths, sorted) — test-side mirror of the lib helper. */
async function listFilesRel(root) {
  const files = []
  const walk = async (dir) => {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const absolute = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(absolute)
      else if (entry.isFile()) files.push(path.relative(root, absolute).split(path.sep).join('/'))
    }
  }
  await walk(root)
  return files.sort()
}

/**
 * Fake age runner that counts and records every encryption.
 * `encrypt`/`decrypt` keep the input paths; `bytesWritten` sums ciphertext sizes.
 */
function makeCountingAgeRunner() {
  const calls = { encrypt: [], decrypt: [], version: 0, bytesWritten: 0 }
  const run = async (args) => {
    if (args[1] === '--version') {
      calls.version += 1
      return { code: 0, stdout: 'v1.0.0\n', stderr: '' }
    }
    const outIndex = args.indexOf('-o')
    const outPath = args[outIndex + 1]
    const inPath = args[outIndex + 2]
    const content = await fs.readFile(inPath)
    if (args.includes('-r')) {
      const cipher = Buffer.concat([Buffer.from(HEADER), content])
      calls.encrypt.push(inPath)
      calls.bytesWritten += cipher.length
      await fs.mkdir(path.dirname(outPath), { recursive: true })
      await fs.writeFile(outPath, cipher)
    } else {
      calls.decrypt.push(inPath)
      const text = content.toString('latin1')
      if (!text.startsWith(HEADER)) return { code: 1, stdout: '', stderr: 'not age-encrypted' }
      await fs.writeFile(outPath, content.subarray(HEADER.length))
    }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { run, calls }
}

/** The 0.3.15 encryptTree, verbatim in behavior: unconditionally re-encrypt everything. */
async function legacyEncryptTree(plainRoot, encRoot, deps) {
  const plainFiles = await listFilesRel(plainRoot)
  const expected = new Set(plainFiles.map(rel => `${rel}.age`))
  for (const rel of await listFilesRel(encRoot)) {
    if (!expected.has(rel)) await fs.unlink(path.join(encRoot, ...rel.split('/')))
  }
  for (const rel of plainFiles) {
    const outPath = path.join(encRoot, ...`${rel}.age`.split('/'))
    await fs.mkdir(path.dirname(outPath), { recursive: true })
    await ageEncrypt(deps.run, {
      ageBin: deps.ageBin,
      recipient: deps.recipient,
      inPath: path.join(plainRoot, ...rel.split('/')),
      outPath,
      timeoutMs: deps.timeoutMs,
      cwd: deps.cwd,
    })
  }
  return plainFiles.length
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex')
}

async function writePlain(root, rel, content) {
  const target = path.join(root, ...rel.split('/'))
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, content)
}

async function readManifest(encRoot) {
  return JSON.parse(await fs.readFile(path.join(encRoot, ENC_MANIFEST_FILE), 'utf8'))
}

async function seedPlainTree(plainRoot, count, tag = 'v1') {
  for (let index = 0; index < count; index += 1) {
    await writePlain(plainRoot, `p/s${index}/log.jsonl`, `${tag} session ${index}\n`)
  }
}

/** Deps for encryptTree + a stats collector; `deps` has no onStats (legacy helper shape). */
function treeDeps(run, root) {
  const stats = []
  const deps = {
    run,
    ageBin: 'age',
    recipient: 'age1mock',
    identity: 'identity.txt',
    timeoutMs: 5000,
    cwd: root,
    onStats: (value) => stats.push(value),
  }
  return { deps, stats }
}

test('unchanged files are never re-encrypted; only the changed file reaches age', async (t) => {
  const root = await scratch(t, 'reuse')
  const plain = path.join(root, 'plain')
  const enc = path.join(root, 'enc')
  await seedPlainTree(plain, 3)
  const { run, calls } = makeCountingAgeRunner()
  const { deps, stats } = treeDeps(run, root)

  const count = await encryptTree(plain, enc, deps)
  assert.equal(count, 3, 'return value keeps the plaintext-file count semantics')
  assert.equal(calls.encrypt.length, 3, 'first (bootstrap) run encrypts every file')
  assert.deepEqual(stats.at(-1), { files: 3, encrypted: 3, reused: 0, removed: 0 })
  const manifest = await readManifest(enc)
  assert.equal(manifest.version, 1)
  assert.deepEqual(Object.keys(manifest.entries).sort(), [
    'p/s0/log.jsonl',
    'p/s1/log.jsonl',
    'p/s2/log.jsonl',
  ])
  assert.equal(manifest.entries['p/s1/log.jsonl'], sha256('v1 session 1\n'))
  const cipherBefore = await fs.readFile(path.join(enc, 'p/s1/log.jsonl.age'))

  // Second run, nothing changed: zero age calls, zero ciphertext writes, manifest byte-stable.
  const manifestBefore = await fs.readFile(path.join(enc, ENC_MANIFEST_FILE), 'utf8')
  assert.equal(await encryptTree(plain, enc, deps), 3)
  assert.equal(calls.encrypt.length, 3, 'unchanged files must not be passed to age')
  assert.deepEqual(stats.at(-1), { files: 3, encrypted: 0, reused: 3, removed: 0 })
  assert.deepEqual(await fs.readFile(path.join(enc, 'p/s1/log.jsonl.age')), cipherBefore, 'reused ciphertext is byte-identical')
  assert.equal(await fs.readFile(path.join(enc, ENC_MANIFEST_FILE), 'utf8'), manifestBefore, 'manifest is not rewritten when byte-identical')

  // Third run, one file changed: exactly one age call, for that file only.
  await writePlain(plain, 'p/s2/log.jsonl', 'v2 session 2 changed\n')
  assert.equal(await encryptTree(plain, enc, deps), 3)
  assert.equal(calls.encrypt.length, 4, 'only the changed file is re-encrypted')
  assert.ok(calls.encrypt.at(-1).endsWith(path.join('p', 's2', 'log.jsonl')), 'the changed file is the one encrypted')
  assert.deepEqual(stats.at(-1), { files: 3, encrypted: 1, reused: 2, removed: 0 })
  assert.equal((await readManifest(enc)).entries['p/s2/log.jsonl'], sha256('v2 session 2 changed\n'))
})

test('deleting a plaintext file prunes its stale ciphertext and manifest entry', async (t) => {
  const root = await scratch(t, 'prune')
  const plain = path.join(root, 'plain')
  const enc = path.join(root, 'enc')
  await seedPlainTree(plain, 3)
  const { run, calls } = makeCountingAgeRunner()
  const { deps, stats } = treeDeps(run, root)
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 3)

  // An unknown leftover in the ciphertext tree must be pruned as before (#41 keeps
  // the cleanup semantics), while the manifest itself is part of the expected set.
  await writePlain(path.join(enc), 'stray.bin', 'leftover')
  await fs.unlink(path.join(plain, 'p/s1/log.jsonl'))
  await encryptTree(plain, enc, deps)
  assert.deepEqual(stats.at(-1), { files: 2, encrypted: 0, reused: 2, removed: 2 })
  assert.equal(calls.encrypt.length, 3, 'deleting never encrypts anything')
  await assert.rejects(fs.access(path.join(enc, 'p/s1/log.jsonl.age')), 'deleted plaintext leaves no ciphertext')
  await assert.rejects(fs.access(path.join(enc, 'stray.bin')), 'stale leftovers are still pruned')
  assert.ok(await fs.stat(path.join(enc, ENC_MANIFEST_FILE)), 'the manifest itself is never pruned')
  assert.deepEqual(Object.keys((await readManifest(enc)).entries).sort(), ['p/s0/log.jsonl', 'p/s2/log.jsonl'])

  const decrypted = await decryptTree(enc, deps)
  assert.deepEqual([...decrypted.keys()].sort(), ['p/s0/log.jsonl', 'p/s2/log.jsonl'])
  assert.equal(decrypted.get('p/s2/log.jsonl').toString(), 'v1 session 2\n')
})

test('a missing, corrupt or stale-version manifest triggers one full rebuild, then caches again', async (t) => {
  const root = await scratch(t, 'rebuild')
  const plain = path.join(root, 'plain')
  const enc = path.join(root, 'enc')
  await seedPlainTree(plain, 2)
  const { run, calls } = makeCountingAgeRunner()
  const { deps, stats } = treeDeps(run, root)
  const manifestPath = path.join(enc, ENC_MANIFEST_FILE)

  const assertSelfConsistent = async () => {
    const manifest = await readManifest(enc)
    assert.equal(manifest.version, 1)
    assert.deepEqual(Object.keys(manifest.entries).sort(), ['p/s0/log.jsonl', 'p/s1/log.jsonl'])
    for (const [rel, hash] of Object.entries(manifest.entries)) {
      const index = Number(/s(\d+)\//u.exec(rel)?.[1])
      assert.equal(hash, sha256(`v1 session ${index}\n`), `hash of ${rel}`)
    }
    const decrypted = await decryptTree(enc, deps)
    assert.equal(decrypted.get('p/s0/log.jsonl').toString(), 'v1 session 0\n')
    assert.equal(decrypted.get('p/s1/log.jsonl').toString(), 'v1 session 1\n')
  }

  // Bootstrap, then lose the manifest: one full re-encryption rebuilds it.
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 2)
  await fs.unlink(manifestPath)
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 4, 'lost manifest = full rebuild (accepted bootstrap cost)')
  assert.deepEqual(stats.at(-1), { files: 2, encrypted: 2, reused: 0, removed: 0 })
  await assertSelfConsistent()
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 4, 'rebuilt manifest caches again')

  // Corrupt JSON: rebuilt, never a crash and never a silent no-op.
  await fs.writeFile(manifestPath, '{ not json')
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 6)
  await assertSelfConsistent()

  // Unknown schema version: rebuild (future-proof/fail-safe).
  await fs.writeFile(manifestPath, JSON.stringify({ version: 999, entries: {} }))
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 8)
  await assertSelfConsistent()

  // A valid entry with a bogus hash format is ignored — only that file re-encrypts.
  const valid = await readManifest(enc)
  await fs.writeFile(manifestPath, JSON.stringify({ version: 1, entries: { ...valid.entries, 'p/s0/log.jsonl': 'not-a-hash' } }))
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 9, 'invalid entry means that file is re-encrypted')
  await assertSelfConsistent()

  // A manifest with an oversized body is treated as corrupt instead of being loaded.
  await fs.writeFile(manifestPath, 'x'.repeat(17 * 1024 * 1024))
  await encryptTree(plain, enc, deps)
  await assertSelfConsistent()
})

test('a vanished or truncated ciphertext file is re-encrypted even when its hash matches', async (t) => {
  const root = await scratch(t, 'cipher')
  const plain = path.join(root, 'plain')
  const enc = path.join(root, 'enc')
  await seedPlainTree(plain, 3)
  const { run, calls } = makeCountingAgeRunner()
  const { deps, stats } = treeDeps(run, root)
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 3)

  await fs.unlink(path.join(enc, 'p/s0/log.jsonl.age'))
  await fs.writeFile(path.join(enc, 'p/s1/log.jsonl.age'), '')
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 5, 'only the missing + the truncated ciphertext are rebuilt')
  assert.equal(stats.at(-1).encrypted, 2)
  assert.equal(stats.at(-1).reused, 1)

  const decrypted = await decryptTree(enc, deps)
  assert.equal(decrypted.get('p/s0/log.jsonl').toString(), 'v1 session 0\n')
  assert.equal(decrypted.get('p/s1/log.jsonl').toString(), 'v1 session 1\n')

  // No atomic-write temp files may survive a successful run.
  assert.deepEqual((await listFilesRel(enc)).filter(rel => rel.includes('.tmp-')), [])
})

test('legacy 0.3.15 ciphertext trees (no manifest) upgrade with exactly one full rebuild', async (t) => {
  const root = await scratch(t, 'legacy')
  const plain = path.join(root, 'plain')
  const enc = path.join(root, 'enc')
  await seedPlainTree(plain, 2)
  const { run, calls } = makeCountingAgeRunner()
  const { deps } = treeDeps(run, root)

  // A 0.3.15 client produced only *.age files — there is no manifest on disk.
  await legacyEncryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 2)
  assert.deepEqual((await listFilesRel(enc)).sort(), ['p/s0/log.jsonl.age', 'p/s1/log.jsonl.age'])

  // The new client sees no manifest, rebuilds all ciphertext once, writes the manifest.
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 4, 'no manifest = one accepted full re-encryption')
  const manifest = await readManifest(enc)
  assert.equal(manifest.version, 1)
  assert.deepEqual(Object.keys(manifest.entries).sort(), ['p/s0/log.jsonl', 'p/s1/log.jsonl'])
  const decrypted = await decryptTree(enc, deps)
  assert.equal(decrypted.get('p/s0/log.jsonl').toString(), 'v1 session 0\n')
  assert.equal(decrypted.get('p/s1/log.jsonl').toString(), 'v1 session 1\n')
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 4, 'the upgraded repo is incremental from then on')

  // Interleaved old client: it does not know the manifest, prunes it as a foreign
  // file in the ciphertext tree, and re-encrypts everything. Nothing is corrupted;
  // the next new-client run simply performs one more full rebuild.
  await fs.unlink(path.join(enc, ENC_MANIFEST_FILE))
  await legacyEncryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 6)
  await encryptTree(plain, enc, deps)
  assert.equal(calls.encrypt.length, 8)
  assert.equal((await readManifest(enc)).version, 1)
  assert.equal((await decryptTree(enc, deps)).get('p/s1/log.jsonl').toString(), 'v1 session 1\n')
})

test('volume evidence: a 1000-file tree writes 1000 ciphertexts once, then zero until a change', async (t) => {
  const root = await scratch(t, 'volume')
  const plain = path.join(root, 'plain')
  const encLegacy = path.join(root, 'enc-legacy')
  const encIncremental = path.join(root, 'enc-incremental')
  // 1000 files x 512 B: same file count as the reported tree, small enough for CI.
  const FILES = 1000
  const body = 'x'.repeat(500)
  for (let index = 0; index < FILES; index += 1) {
    await writePlain(plain, `p/s${index}/log.jsonl`, `${body}${index}\n`)
  }
  const { run, calls } = makeCountingAgeRunner()
  const { deps } = treeDeps(run, root)

  // "Before" (0.3.15): every push encrypts every file.
  await legacyEncryptTree(plain, encLegacy, deps)
  const legacyPush1 = { calls: calls.encrypt.length, bytes: calls.bytesWritten }
  const beforeSecondPush = calls.encrypt.length
  const beforeSecondBytes = calls.bytesWritten
  await legacyEncryptTree(plain, encLegacy, deps)
  const legacyPush2 = {
    calls: calls.encrypt.length - beforeSecondPush,
    bytes: calls.bytesWritten - beforeSecondBytes,
  }

  // "After" (#41): the second push of an unchanged tree touches age zero times.
  const encCallsBefore = calls.encrypt.length
  const encBytesBefore = calls.bytesWritten
  await encryptTree(plain, encIncremental, deps)
  const incrementalPush1 = {
    calls: calls.encrypt.length - encCallsBefore,
    bytes: calls.bytesWritten - encBytesBefore,
  }
  const incrementalSecondCalls = calls.encrypt.length
  const incrementalSecondBytes = calls.bytesWritten
  await encryptTree(plain, encIncremental, deps)
  const incrementalPush2 = {
    calls: calls.encrypt.length - incrementalSecondCalls,
    bytes: calls.bytesWritten - incrementalSecondBytes,
  }
  // One changed file: one age call on the following push.
  await writePlain(plain, 'p/s500/log.jsonl', 'changed\n')
  const thirdCalls = calls.encrypt.length
  await encryptTree(plain, encIncremental, deps)
  const incrementalPush3 = { calls: calls.encrypt.length - thirdCalls }

  t.diagnostic(`legacy 0.3.15 push 1: ${legacyPush1.calls} age calls, ${legacyPush1.bytes} ciphertext bytes written`)
  t.diagnostic(`legacy 0.3.15 push 2 (unchanged): ${legacyPush2.calls} age calls, ${legacyPush2.bytes} ciphertext bytes written`)
  t.diagnostic(`incremental push 1 (bootstrap): ${incrementalPush1.calls} age calls, ${incrementalPush1.bytes} ciphertext bytes written`)
  t.diagnostic(`incremental push 2 (unchanged): ${incrementalPush2.calls} age calls, ${incrementalPush2.bytes} ciphertext bytes written`)
  t.diagnostic(`incremental push 3 (1 file changed): ${incrementalPush3.calls} age call(s)`)

  assert.equal(legacyPush1.calls, FILES)
  assert.equal(legacyPush2.calls, FILES, '0.3.15 re-encrypts every file, every push')
  assert.equal(incrementalPush1.calls, FILES, 'bootstrap costs one full encryption (accepted)')
  assert.equal(incrementalPush2.calls, 0, 'unchanged push must not call age at all')
  assert.equal(incrementalPush2.bytes, 0, 'unchanged push must not write any ciphertext')
  assert.equal(incrementalPush3.calls, 1, 'a single changed file costs a single age call')
  assert.equal((await listFilesRel(encIncremental)).length, FILES + 1, '#41: .age files + the manifest')
})

test('encrypted push becomes incremental end-to-end over real git', { skip: !GIT_OK && 'git binary not available' }, async (t) => {
  const root = await scratch(t, 'e2e')
  const remotePath = path.join(root, 'remote.git')
  spawnSync('git', ['init', '--bare', remotePath], { stdio: 'ignore' })
  const sessionRoot = path.join(root, 'sessions')
  const repoDir = path.join(root, 'repo')
  await fs.mkdir(sessionRoot, { recursive: true })
  await writePlain(sessionRoot, 's1/log.jsonl', 'line1\n')
  const { run, calls } = makeCountingAgeRunner()
  const git = new GitBackend({
    repoDir,
    remote: remotePath,
    branch: 'main',
    commitName: 'test-sync',
    commitEmail: 'test@local',
    run: realRunner,
    timeoutMs: 60000,
  })
  const backend = new EncryptedBackend({
    git,
    sessionRoot,
    repoDir,
    remote: remotePath,
    branch: 'main',
    deviceId: 'aaaaaaaa',
    reportMeta() {},
    reportError() {},
    onForks() {},
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    run,
    ageBin: 'age',
    ageRecipient: 'age1mock',
    ageIdentity: 'identity.txt',
    timeoutMs: 60000,
  })

  const push1 = await backend.push()
  assert.equal(push1.ok, true, `first push failed: ${push1.error}`)
  assert.equal(calls.encrypt.length, 1, 'first push encrypts the one session')
  const manifestBlob = await git.readFileAtRev('HEAD', `encrypted/${ENC_MANIFEST_FILE}`)
  assert.ok(manifestBlob !== undefined, 'the manifest is committed next to the ciphertext tree')
  assert.equal(JSON.parse(manifestBlob.toString()).version, 1)

  const push2 = await backend.push()
  assert.equal(push2.ok, true, `second push failed: ${push2.error}`)
  assert.equal(calls.encrypt.length, 1, 'an unchanged push must not re-encrypt anything')
  assert.equal(push2.head, push1.head, 'an unchanged push creates no new commit')

  // A changed session costs exactly one encryption.
  await writePlain(sessionRoot, 's1/log.jsonl', 'line1\nline2\n')
  const push3 = await backend.push()
  assert.equal(push3.ok, true, `third push failed: ${push3.error}`)
  assert.equal(calls.encrypt.length, 2, 'one changed file = one encryption')
  assert.notEqual(push3.head, push2.head)
})

/** Test-only real git runner (production path is ctx.subprocess; same lib contract). */
function realRunner(args, opts = {}) {
  const res = spawnSync('git', args, {
    cwd: opts.cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    encoding: opts.binary === true ? null : 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
  const stdout = opts.binary === true ? (res.stdout ?? Buffer.alloc(0)) : String(res.stdout ?? '')
  return Promise.resolve({ code: res.status ?? 0, stdout, stderr: String(res.stderr ?? '') })
}
