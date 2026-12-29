import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { planComment, triageRuleVersion } from '../../../.github/scripts/src/triage-publication.ts'
import { labelPolicyId } from './label-policy.ts'

const sources = {
  'issue-plan': 'snapshot',
  'pr-plan': 'snapshot-and-checkout',
  'test-summary': 'test-export',
  'triage-replay': 'historical-snapshots'
} as const

// Load only the trusted repository schema, never a path or $ref from the caller.
// Resolve the same draft-07 validator used for portable packet checks.
let validate: (request: unknown) => boolean
function valid (request: unknown) {
  if (!validate) {
    const Ajv = createRequire(createRequire(import.meta.url).resolve('eslint'))('ajv')
    const file = new URL('../../schemas/preview-request.schema.json', import.meta.url)
    validate = new Ajv().compile(JSON.parse(readFileSync(file, 'utf8')))
  }
  return validate(request)
}

export function preview (request, reports) {
  assert.ok(valid(request) && Object.hasOwn(sources, request.report), 'Invalid offline preview')
  const { version, report, input } = request
  const result = reports[report][2](input)
  const triage = report === 'issue-plan' || report === 'triage-replay'
  const provenance = {
    source: sources[report],
    ruleVersion: triage ? triageRuleVersion : 1,
    ...(triage && { labelPolicyId: labelPolicyId(), ranking: 'rules' }),
    ...(report === 'triage-replay' && { comparison: 'recorded-orders' })
  }
  const publication = report === 'issue-plan'
    ? planComment(input.issue.number, result, input.previousComment)
    : { reason: 'read-only', digest: null, writes: [] }
  return { version, report, ok: true, dryRun: true, provenance, publication, result }
}
