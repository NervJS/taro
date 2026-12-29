import assert from 'node:assert/strict'

import { filled } from '../../../.github/scripts/src/issue-form.ts'

export { issueReport } from '../../../.github/scripts/src/issue-form.ts'

// Shared case, command and environment identify comparable observations.
export function evidenceReport (record) {
  assert.ok(record && typeof record === 'object' && !Array.isArray(record), 'Expected a regression record')
  const gaps = []
  for (const key of ['case', 'command', 'environment', 'assertion', 'control']) {
    if (!filled(record[key])) gaps.push(key)
  }
  for (const [phase, status] of [['before', 'assertion-failed'], ['after', 'passed']]) {
    const run = record[phase]
    for (const key of ['case', 'command', 'environment', 'assertion']) {
      if (run && Object.hasOwn(run, key) && run[key] !== record[key]) gaps.push(phase + '.' + key)
    }
    if (!filled(run?.revision)) gaps.push(phase + '.revision')
    if (run?.status !== status) gaps.push(phase + '.status')
    if (!filled(run?.observed)) gaps.push(phase + '.observed')
    if (run?.control !== 'passed') gaps.push(phase + '.control')
  }
  const before = record.before?.revision
  const after = record.after?.revision
  if (filled(before) && filled(after) && before.trim() === after.trim()) {
    gaps.push('distinct revisions')
  }
  return { complete: !gaps.length, gaps }
}
