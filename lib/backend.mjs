// lib/backend.mjs — 传输后端 seam（零依赖）。
//
// Backend 契约（三类传输后端共享同一 surface；本次落地 git 与 encrypted，
// 对象存储 object-storage 为接口占位，配置即 resolveConfig 响亮失败）：
//
//   kind     : 'git' | 'encrypted' | 'object-storage'   —— 语义后端
//   mode     : 'plaintext' | 'encrypted'                 —— 实际生效的传输模式
//   warnings : string[]                                  —— 降级/边界警告（进入
//                                                          status/push/pull 结果）
//   status() -> StatusValue
//   push(opts) -> PushValue
//   pull(opts) -> PullValue
//
// git（GitBackend + SyncEngine）为明文内置实现；encrypted（lib/encrypted.mjs）
// 为 age 包装的 git 传输（镜像内容加密后再推、解密后再合并）；object-storage
// 无实现——只有契约与常量占位。

import { BACKENDS } from './constants.mjs'

/** 传输模式词汇。 */
export const BACKEND_MODES = Object.freeze({
  PLAINTEXT: 'plaintext',
  ENCRYPTED: 'encrypted',
  BLOCKED: 'blocked',
})

/**
 * 选择 encrypted 后端实际生效的传输模式（纯函数；探测结果经参数注入，便于测试）。
 *
 * 默认安全策略（fail-closed）：
 * - backend !== 'encrypted' → 明文（无警告）；
 * - age 不可用 / ageRecipient 为空 / ageIdentity 为空：
 *   - allowPlaintextFallback !== true（默认）→ blocked + 警告，拒绝明文外推；
 *   - allowPlaintextFallback === true（显式授权）→ plaintext + 警告。
 *
 * @param {object} deps - {backend, ageAvailable, ageRecipient, ageIdentity, allowPlaintextFallback?}。
 * @param {string} deps.backend - BACKENDS 之一。
 * @param {boolean} deps.ageAvailable - detectAge 是否探测到 age 二进制。
 * @param {string} deps.ageRecipient - age 收件人（公钥/身份串）。
 * @param {string} deps.ageIdentity - age 身份文件路径（解密私钥）。
 * @param {boolean} [deps.allowPlaintextFallback] - 显式允许降级明文（默认 false，fail-closed）。
 * @returns {{mode: 'plaintext'|'encrypted'|'blocked', warnings: string[]}}
 */
export function selectEncryptionMode({ backend, ageAvailable, ageRecipient, ageIdentity, allowPlaintextFallback = false }) {
  if (backend !== BACKENDS.ENCRYPTED) return { mode: BACKEND_MODES.PLAINTEXT, warnings: [] }
  const warnings = []
  if (ageAvailable !== true) {
    warnings.push('age binary not found (probed `age --version`); encrypted backend cannot push without age')
  } else {
    if (typeof ageRecipient !== 'string' || ageRecipient.trim() === '') {
      warnings.push('ageRecipient is empty; encrypted backend cannot encrypt without a recipient')
    }
    if (typeof ageIdentity !== 'string' || ageIdentity.trim() === '') {
      warnings.push('ageIdentity is empty; encrypted backend cannot decrypt without an identity')
    }
  }
  if (warnings.length === 0) return { mode: BACKEND_MODES.ENCRYPTED, warnings }
  const mode = allowPlaintextFallback === true ? BACKEND_MODES.PLAINTEXT : BACKEND_MODES.BLOCKED
  return { mode, warnings }
}
