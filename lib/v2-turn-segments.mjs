import { createHash, sign, verify } from 'node:crypto';

/**
 * Adaptive gate fallback when the host lacks an approval service.
 * Priority: approval -> userQuestions -> auto-trusted (if explicitly enabled) -> deny.
 */
export function resolveSyncGateMode(options = {}) {
  const {
    hasApprovalService = false,
    hasUserQuestions = false,
    trustedRemote = false,
    autoApproveTrustedRemote = false,
  } = options;

  if (hasApprovalService) {
    return { mode: 'approval', requiresInteractivePrompt: true };
  }
  if (hasUserQuestions) {
    return { mode: 'userQuestions', requiresInteractivePrompt: true };
  }
  if (trustedRemote && autoApproveTrustedRemote) {
    return { mode: 'auto-trusted', requiresInteractivePrompt: false };
  }
  return { mode: 'deny', requiresInteractivePrompt: false, reason: 'no_gate_available' };
}

/**
 * Creates an immutable, content-addressed Turn Segment suitable for standard
 * single-segment `age` encryption (without custom 64KB chunk wrappers).
 */
export function createTurnSegment({ sessionId, turnIndex, entries, prevHash = null }) {
  if (!sessionId || typeof sessionId !== 'string') {
    throw new Error('sessionId must be a non-empty string');
  }
  if (!Number.isInteger(turnIndex) || turnIndex < 0) {
    throw new Error('turnIndex must be a non-negative integer');
  }
  if (!Array.isArray(entries)) {
    throw new Error('entries must be an array');
  }

  const canonicalBody = JSON.stringify({
    schema: 'dsh-turn-segment/v2',
    sessionId,
    turnIndex,
    prevHash,
    entries,
  });
  const sha256 = createHash('sha256').update(canonicalBody, 'utf8').digest('hex');

  return {
    segmentId: `seg-${String(turnIndex).padStart(6, '0')}-${sha256.slice(0, 16)}`,
    sha256,
    encryptionFormat: 'age-single-segment',
    byteLength: Buffer.byteLength(canonicalBody, 'utf8'),
    payload: canonicalBody,
  };
}

/**
 * Builds a deterministic manifest for Turn Segments and optionally signs it with Ed25519.
 */
export function buildSignedManifest({ deviceId, segments, createdAt = new Date().toISOString(), privateKey = null }) {
  const normalizedSegments = [...segments]
    .map((seg) => ({
      segmentId: seg.segmentId,
      sha256: seg.sha256,
      byteLength: seg.byteLength,
      encryptionFormat: seg.encryptionFormat ?? 'age-single-segment',
    }))
    .sort((a, b) => a.segmentId.localeCompare(b.segmentId));

  const body = {
    schema: 'dsh-sync-manifest/v2',
    deviceId,
    createdAt,
    segments: normalizedSegments,
  };
  const canonical = JSON.stringify(body);
  const manifestHash = createHash('sha256').update(canonical, 'utf8').digest('hex');

  let signature = null;
  if (privateKey) {
    signature = sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64');
  }

  return {
    ...body,
    manifestHash,
    signature,
  };
}

/**
 * Verifies a manifest's SHA-256 digest and (when publicKey is provided) Ed25519 signature.
 */
export function verifySignedManifest(manifest, publicKey = null) {
  if (!manifest || manifest.schema !== 'dsh-sync-manifest/v2') {
    return { valid: false, reason: 'invalid_schema' };
  }
  const { manifestHash, signature, ...body } = manifest;
  const canonical = JSON.stringify(body);
  const expectedHash = createHash('sha256').update(canonical, 'utf8').digest('hex');
  if (expectedHash !== manifestHash) {
    return { valid: false, reason: 'hash_mismatch' };
  }
  if (publicKey) {
    if (!signature) {
      return { valid: false, reason: 'missing_signature' };
    }
    const ok = verify(null, Buffer.from(canonical, 'utf8'), publicKey, Buffer.from(signature, 'base64'));
    if (!ok) {
      return { valid: false, reason: 'signature_invalid' };
    }
  }
  return { valid: true };
}

/**
 * Parses `.dshsyncignore` lines into normalized glob patterns.
 */
export function parseSyncIgnore(content) {
  if (typeof content !== 'string') return [];
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

function globToRegExp(pattern) {
  const normalized = pattern.replace(/\\/g, '/').replace(/\/+$/, '');
  const escaped = normalized
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*');
  return new RegExp(`(^|/)${escaped}(/|$)`);
}

export function shouldIgnoreSyncPath(relPath, patterns) {
  const normalized = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) return false;
  return patterns.some((pat) => globToRegExp(pat).test(normalized));
}

/**
 * Generates conflict copy filename: `<base>.conflict-<device>.jsonl`.
 */
export function formatConflictFilename(basePath, deviceId) {
  const safeDevice = String(deviceId || 'unknown')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unknown';

  const normalized = String(basePath).replace(/\\/g, '/');
  if (normalized.endsWith('.jsonl')) {
    return `${normalized.slice(0, -6)}.conflict-${safeDevice}.jsonl`;
  }
  return `${normalized}.conflict-${safeDevice}.jsonl`;
}
