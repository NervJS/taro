import assert from 'node:assert/strict'

import { validNumber } from './intake.ts'

type Feedback = {
  number: number
  labels?: string[]
  confirmedLabels?: string[]
  related?: number[]
  confirmedRelated?: number[]
  prompts?: ('useful' | 'falsePositive' | 'pending')[]
}

// Compare suggestions with an independently adjudicated set. Omitted truth
// means pending review. An explicitly empty set means no suggestion was valid.
function tally<T> (valid: (item: T) => boolean) {
  let pending = 0
  let reviewedIssues = 0
  let unreviewedIssues = 0
  let unreviewedEmpty = 0
  let accepted = 0
  let rejected = 0
  let missed = 0
  function add (proposed: T[] = [], confirmed?: T[]) {
    for (const list of [proposed, confirmed]) {
      if (list !== undefined) assert.ok(Array.isArray(list) && list.every(valid), 'Invalid triage feedback')
    }
    const values = new Set(proposed)
    if (confirmed === undefined) {
      unreviewedIssues++
      if (!values.size) unreviewedEmpty++
      pending += values.size
      return
    }
    reviewedIssues++
    const truth = new Set(confirmed)
    for (const value of values) {
      if (truth.has(value)) accepted++
      else rejected++
    }
    for (const value of truth) if (!values.has(value)) missed++
  }
  function result () {
    const judged = accepted + rejected
    return {
      accepted,
      rejected,
      missed,
      pending,
      reviewedIssues,
      unreviewedIssues,
      unreviewedEmpty,
      reviewCoverage: reviewedIssues / (reviewedIssues + unreviewedIssues),
      precision: judged ? accepted / judged : null,
      recall: accepted + missed ? accepted / (accepted + missed) : null
    }
  }
  return { add, result }
}

export function triageMetrics ({ observations }: { observations: Feedback[] }) {
  assert.ok(Array.isArray(observations) && observations.length, 'Supply an observation window')
  const seen = new Set<number>()
  const labels = tally<string>(value => typeof value === 'string' && !!value.trim())
  const links = tally<number>(validNumber)
  const prompts = { useful: 0, falsePositive: 0, pending: 0 }
  for (const row of observations) {
    assert.ok(validNumber(row?.number) && !seen.has(row.number), 'Expected unique issue numbers')
    seen.add(row.number)
    labels.add(row.labels, row.confirmedLabels)
    links.add(row.related, row.confirmedRelated)
    assert.ok(!row.related?.includes(row.number) && !row.confirmedRelated?.includes(row.number), 'Self reference')
    if (row.prompts === undefined) continue
    assert.ok(Array.isArray(row.prompts), 'Invalid prompt feedback')
    for (const verdict of row.prompts) {
      assert.ok(typeof verdict === 'string' && Object.hasOwn(prompts, verdict), 'Unknown prompt verdict')
      prompts[verdict]++
    }
  }
  const suggestions = labels.result()
  const judged = suggestions.accepted + suggestions.rejected
  const observed = prompts.useful + prompts.falsePositive
  return {
    issues: seen.size,
    labels: { ...suggestions, correctionRate: judged ? suggestions.rejected / judged : null },
    related: links.result(),
    prompts: { ...prompts, falsePositiveRate: observed ? prompts.falsePositive / observed : null }
  }
}
