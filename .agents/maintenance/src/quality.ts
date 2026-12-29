import assert from 'node:assert/strict'

import { metrics } from './checks.ts'
import { evidenceReport } from './intake.ts'

// One observation per fix and target. Missing data stays visible in the aggregate.
export function qualityReport ({ fixes, reviews = [] }: any) {
  assert.ok(Array.isArray(fixes) && fixes.length, 'Supply fixes from one observation window')
  const seen = new Set()
  const coverage = { passed: 0, failed: 0, skipped: 0, unknown: 0 }
  const outcomes = { regression: 0, clear: 0, unknown: 0 }
  const evidence = { complete: 0, incomplete: 0, missing: 0 }
  const followUp = []
  for (const fix of fixes) {
    const { pr, targets, outcome = 'unknown' } = fix
    assert.ok(Number.isSafeInteger(pr) && pr > 0 && !seen.has(pr), 'Expected distinct PR numbers')
    seen.add(pr)
    assert.ok(typeof outcome === 'string' && Object.hasOwn(outcomes, outcome), 'Invalid follow-up outcome')
    outcomes[outcome]++
    const report = fix.evidence === undefined ? null : evidenceReport(fix.evidence)
    evidence[!report ? 'missing' : report.complete ? 'complete' : 'incomplete']++
    assert.ok(targets && typeof targets === 'object' && !Array.isArray(targets) && Object.keys(targets).length,
      'Supply the expected target matrix for each fix')
    const unverified = []
    for (const [target, status] of Object.entries(targets)) {
      assert.ok(target.trim() && typeof status === 'string' && Object.hasOwn(coverage, status), 'Invalid target check')
      coverage[status]++
      if (status !== 'passed') unverified.push(target)
    }
    if (unverified.length || !report?.complete || outcome !== 'clear') {
      followUp.push({ pr, outcome, unverified, gaps: report?.gaps ?? ['evidence'] })
    }
  }
  assert.ok(Array.isArray(reviews) && reviews.every(item => seen.has(item.pr)), 'Review outside supplied cohort')
  const observed = outcomes.regression + outcomes.clear
  return {
    fixes: seen.size,
    evidence,
    coverage,
    outcomes,
    observed,
    regressionRate: observed ? outcomes.regression / observed : null,
    reviews: metrics(reviews),
    followUp
  }
}
