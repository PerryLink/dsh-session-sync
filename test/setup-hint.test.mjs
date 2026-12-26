import test from 'node:test'
import assert from 'node:assert/strict'
import { formatSetupHintText, toStructuredSetupHint, SETUP_HINT_SCHEMA } from '../lib/setup-hint.mjs'

test('dsh-session-sync setup-hint produces lossless JSON-compatible object and formatted text', () => {
  const hint = toStructuredSetupHint({
    code: 'E_SYNC_NO_REMOTE',
    summary: '尚未配置会话同步远端仓库。',
    nextAction: '先设置 remote 仓库地址后再执行同步。',
  })
  assert.equal(hint.code, 'E_SYNC_NO_REMOTE')
  assert.equal(JSON.parse(JSON.stringify(hint)).code, 'E_SYNC_NO_REMOTE')
  assert.equal(SETUP_HINT_SCHEMA.type, 'object')
  assert.match(formatSetupHintText(hint), /E_SYNC_NO_REMOTE/)
})
