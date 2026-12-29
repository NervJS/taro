import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { planComment, triageRuleVersion } from './intake.ts'
import { labelPolicyId } from './label-policy.ts'
import { loadAjv } from './workspace-deps.ts'

import type { ReportRegistry } from './report.ts'

const sources = {
  'issue-plan': 'snapshot',
  'pr-plan': 'snapshot-and-checkout',
  'test-summary': 'test-export',
  'triage-replay': 'historical-snapshots'
} as const

type PreviewName = keyof typeof sources
type PreviewReports = Pick<ReportRegistry, PreviewName>
type PreviewRequest = {
  [Name in PreviewName]: {
    version: 1
    dryRun: true
    report: Name
    input: Parameters<PreviewReports[Name][2]>[0] & (
      Name extends 'issue-plan' ? { previousComment?: Parameters<typeof planComment>[2] } : unknown
    )
  }
}[PreviewName]

// Load only the trusted repository schema, never a path or $ref from the caller.
// Resolve the same draft-07 validator used for portable packet checks.
let validate: (request: unknown) => boolean
function valid (request: unknown): request is PreviewRequest {
  if (!validate) {
    const Ajv = loadAjv()
    const file = new URL('../../schemas/preview-request.schema.json', import.meta.url)
    validate = new Ajv().compile(JSON.parse(readFileSync(file, 'utf8')))
  }
  return validate(request)
}

export function preview (request: unknown, reports: PreviewReports) {
  assert.ok(valid(request) && Object.hasOwn(sources, request.report), 'Invalid offline preview')
  const { version, report, input } = request
  const triage = report === 'issue-plan' || report === 'triage-replay'
  const provenance = {
    source: sources[report],
    ruleVersion: triage ? triageRuleVersion : 1,
    ...(triage && { labelPolicyId: labelPolicyId(), ranking: 'rules' }),
    ...(report === 'triage-replay' && { comparison: 'recorded-orders' })
  }
  const envelope = { version, report, ok: true, dryRun: true, provenance }
  if (report === 'issue-plan') {
    const result = reports[report][2](input)
    const publication = planComment(input.issue.number, result, input.previousComment, input.search)
    return { ...envelope, publication, result }
  }
  const publication: { reason: 'read-only', digest: null, writes: [] } = { reason: 'read-only', digest: null, writes: [] }
  switch (report) {
    case 'pr-plan': return { ...envelope, publication, result: reports['pr-plan'][2](input) }
    case 'test-summary': return { ...envelope, publication, result: reports['test-summary'][2](input) }
    case 'triage-replay': return { ...envelope, publication, result: reports['triage-replay'][2](input) }
  }
}
