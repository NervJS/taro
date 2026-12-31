import assert from 'node:assert/strict'

import { filled } from '../../../.github/scripts/src/issue-form.ts'
import { formatComment, triagePlan } from '../../../.github/scripts/src/triage-plan.ts'

import type { IssueSnapshot } from '../../../.github/scripts/src/triage-plan.ts'

// The sparse checkout owns the pure rules. Keep transport, model access and
// raw candidate data out of the local reports.
export { issueReport } from '../../../.github/scripts/src/issue-form.ts'
export { eligibleForReranking, isReordering, issueKind, triageRuleVersion, validNumber } from '../../../.github/scripts/src/triage-plan.ts'
export { planComment } from '../../../.github/scripts/src/triage-publication.ts'
export type { IssueSnapshot }
export type IssueFields = ReturnType<typeof triagePlan>['form']['fields']

export function issueIntake (input: IssueSnapshot) {
  const { form, matches, related, missingInfo } = triagePlan(input)
  return { form, matches, related, missingInfo, comment: formatComment({ related, missingInfo }) }
}

// Incomplete evidence is valid input. The report lists the fields still needed.
const shared = ['case', 'command', 'environment', 'assertion'] as const
type EvidenceFields = Partial<Record<typeof shared[number] | 'control', string>>
type EvidenceRun = EvidenceFields & { revision?: string, status?: string, observed?: string }
export type EvidenceRecord = EvidenceFields & { before?: EvidenceRun, after?: EvidenceRun }

// Shared case, command and environment identify comparable observations.
export function evidenceReport (record: EvidenceRecord) {
  assert.ok(record && typeof record === 'object' && !Array.isArray(record), 'Expected a regression record')
  const gaps: string[] = []
  for (const key of [...shared, 'control'] as const) {
    if (!filled(record[key])) gaps.push(key)
  }
  for (const [phase, status] of [['before', 'assertion-failed'], ['after', 'passed']] as const) {
    const run = record[phase]
    for (const key of shared) {
      if (run && Object.hasOwn(run, key) && run[key] !== record[key]) gaps.push(phase + '.' + key)
    }
    if (!filled(run?.revision)) gaps.push(phase + '.revision')
    if (run?.status !== status) gaps.push(phase + '.status')
    if (!filled(run?.observed)) gaps.push(phase + '.observed')
    if (run?.control !== 'passed') gaps.push(phase + '.control')
  }
  const before = record.before?.revision
  const after = record.after?.revision
  if (filled(before) && filled(after) && before?.trim() === after?.trim()) {
    gaps.push('distinct revisions')
  }
  return { complete: !gaps.length, gaps }
}
