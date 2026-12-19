import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import {
  resolveSyncGateMode,
  createTurnSegment,
  buildSignedManifest,
  verifySignedManifest,
  parseSyncIgnore,
  shouldIgnoreSyncPath,
  formatConflictFilename,
} from '../lib/v2-turn-segments.mjs';

test('resolveSyncGateMode follows approval -> userQuestions -> auto-trusted -> deny fallback', () => {
  assert.equal(resolveSyncGateMode({ hasApprovalService: true, hasUserQuestions: true }).mode, 'approval');
  assert.equal(resolveSyncGateMode({ hasApprovalService: false, hasUserQuestions: true }).mode, 'userQuestions');
  assert.equal(
    resolveSyncGateMode({ trustedRemote: true, autoApproveTrustedRemote: true }).mode,
    'auto-trusted',
  );
  assert.equal(resolveSyncGateMode({ trustedRemote: false, autoApproveTrustedRemote: true }).mode, 'deny');
});

test('createTurnSegment produces content-addressed single-segment age payload and signed manifest verifies', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const seg1 = createTurnSegment({
    sessionId: 'sess-001',
    turnIndex: 1,
    entries: [{ role: 'user', text: 'hello' }],
  });
  const seg2 = createTurnSegment({
    sessionId: 'sess-001',
    turnIndex: 2,
    prevHash: seg1.sha256,
    entries: [{ role: 'assistant', text: 'world' }],
  });

  assert.equal(seg1.encryptionFormat, 'age-single-segment');
  assert.match(seg1.segmentId, /^seg-000001-[0-9a-f]{16}$/);

  const manifest = buildSignedManifest({
    deviceId: 'laptop-win',
    segments: [seg2, seg1],
    privateKey,
  });

  assert.equal(manifest.segments[0].segmentId, seg1.segmentId);
  assert.deepEqual(verifySignedManifest(manifest, publicKey), { valid: true });

  const tampered = { ...manifest, deviceId: 'evil-device' };
  assert.equal(verifySignedManifest(tampered, publicKey).valid, false);
});

test('parseSyncIgnore and shouldIgnoreSyncPath filter excluded files', () => {
  const patterns = parseSyncIgnore('# comment\n*.tmp\n.env*\ncache/**\n');
  assert.equal(shouldIgnoreSyncPath('sessions/a.tmp', patterns), true);
  assert.equal(shouldIgnoreSyncPath('.env.local', patterns), true);
  assert.equal(shouldIgnoreSyncPath('cache/nested/blob.bin', patterns), true);
  assert.equal(shouldIgnoreSyncPath('sessions/turn-001.jsonl', patterns), false);
});

test('formatConflictFilename appends .conflict-<device>.jsonl', () => {
  assert.equal(
    formatConflictFilename('sessions/abc.jsonl', 'MacBook Pro #2'),
    'sessions/abc.conflict-macbook-pro-2.jsonl',
  );
  assert.equal(
    formatConflictFilename('sessions/abc', 'win_box'),
    'sessions/abc.conflict-win_box.jsonl',
  );
});
