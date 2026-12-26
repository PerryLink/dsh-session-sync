// @generated-from dsh-plugin-start/templates/setup-hint.ts@v2
// Zero-dependency setup-hint helper aligned with structured tool outputs (ESM JS-form).

/**
 * @typedef {object} SetupHintPayload
 * @property {string} code
 * @property {string} summary
 * @property {string} nextAction
 * @property {string} [yamlSnippet]
 * @property {string} [docUrl]
 */

/** @param {SetupHintPayload} input */
export function formatSetupHintText(input) {
  const base = `${input.summary}（${input.code}）｜下一步：${input.nextAction}`
  return input.docUrl ? `${base}（详见 ${input.docUrl}）` : base
}

/** @param {SetupHintPayload} input */
export function toStructuredSetupHint(input) {
  /** @type {SetupHintPayload} */
  const out = {
    code: input.code,
    summary: input.summary,
    nextAction: input.nextAction,
  }
  if (input.yamlSnippet) out.yamlSnippet = input.yamlSnippet.trim()
  if (input.docUrl) out.docUrl = input.docUrl
  return out
}

export const SETUP_HINT_SCHEMA = /** @type {const} */ ({
  type: 'object',
  additionalProperties: false,
  properties: {
    code: { type: 'string' },
    summary: { type: 'string' },
    nextAction: { type: 'string' },
    yamlSnippet: { type: 'string' },
    docUrl: { type: 'string' },
  },
})
