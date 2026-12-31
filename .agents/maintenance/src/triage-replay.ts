import assert from 'node:assert/strict'

import { eligibleForReranking, isReordering, triageRuleVersion } from './intake.ts'
import { issuePlan } from './issue-plan.ts'
import { triageMetrics } from './triage-metrics.ts'

import type { IssueSnapshot } from './intake.ts'

type Snapshot = IssueSnapshot & {
  confirmedLabels?: string[]
  confirmedRelated?: number[]
  aiOrder?: unknown
  provenance?: {
    ruleVersion: number
    ruleOrder: number[]
    modelStatus: string
    ranking?: string
    search?: IssueSnapshot['search']
  }
}

function hits<T> (suggested: T[], confirmed?: T[]) {
  return confirmed === undefined ? null : suggested.filter(item => confirmed.includes(item)).length
}

// Reordering cannot change the set of hits. Compare only the first suggestion
// for the same issue, with the same eligible choices and independent judgments.
function outcome (related: number[], { aiOrder: order, confirmedRelated: confirmed, provenance }: Snapshot) {
  if (!eligibleForReranking(related)) return 'ineligible'
  if (order === undefined) return 'no-order'
  if (!isReordering(order, related)) return 'invalid-order'
  if (confirmed === undefined) return 'unreviewed'
  if (!provenance || !Array.isArray(provenance.ruleOrder)) return 'unverified'
  const { modelStatus, ranking, ruleOrder, ruleVersion } = provenance
  if (modelStatus !== 'applied' || (ranking !== undefined && ranking !== 'model')) return 'not-applied'
  if (ruleVersion !== triageRuleVersion || ruleOrder.length !== related.length ||
    !related.every((number, index) => number === ruleOrder[index])) return 'baseline-drift'
  const ruleHit = confirmed.includes(related[0])
  const aiHit = confirmed.includes(order[0])
  if (ruleHit === aiHit) return ruleHit ? 'both-hit' : 'both-missed'
  return ruleHit ? 'regressed' : 'improved'
}

export function triageReplay ({ cases }: { cases: Snapshot[] }) {
  assert.ok(Array.isArray(cases) && cases.length, 'Supply a nonempty issue window')
  const observations = cases.map(({ repo, issue, candidates, confirmedLabels, confirmedRelated, provenance, search = provenance?.search }) => {
    // Never use judgments or a recorded model response to construct the baseline.
    assert.ok(provenance?.search === undefined || provenance.search === search, 'Conflicting search statuses')
    const { labels, related, missingInfo } = issuePlan({ repo, issue, candidates, search })
    assert.ok(repo.toLowerCase() === cases[0].repo.toLowerCase(), 'Use one repository per replay')
    return { number: issue.number, labels: labels.suggested, related, missingInfo, confirmedLabels, confirmedRelated }
  })
  const metrics = triageMetrics({ observations })
  const results = observations.map(({ number, labels, related, missingInfo, confirmedLabels, confirmedRelated }, index) => ({
    number,
    labels,
    related,
    missingInfo,
    labelHits: hits(labels, confirmedLabels),
    relatedHits: hits(related, confirmedRelated),
    outcome: outcome(related, cases[index])
  }))
  const count = (value: ReturnType<typeof outcome>) => results.filter(row => row.outcome === value).length
  const improved = count('improved')
  const regressed = count('regressed')
  const shared = count('both-hit')
  const paired = improved + regressed + shared + count('both-missed')
  const ruleHits = shared + regressed
  const aiHits = shared + improved
  return {
    results,
    metrics,
    comparison: {
      paired,
      improved,
      regressed,
      ruleHits,
      aiHits,
      netHits: improved - regressed,
      ruleTop1Rate: paired ? ruleHits / paired : null,
      aiTop1Rate: paired ? aiHits / paired : null
    }
  }
}
