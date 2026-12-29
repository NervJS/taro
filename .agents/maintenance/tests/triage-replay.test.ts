import assert from 'node:assert/strict'
import { test } from 'node:test'

import { triageReplay } from '../src/triage-replay.ts'

const repo = 'NervJS/taro'
const provenance = { ruleVersion: 2, ruleOrder: [8, 9], modelStatus: 'applied', ranking: 'model' }
function snapshot (number: number) {
  const body = '### 使用框架\nReact\n### 问题描述\nSee #8, #9 and #10. /private/log'
  return {
    repo,
    issue: { number, title: 'untrusted title', body, labels: ['bug'] },
    candidates: [
      { repo, number: 8, type: 'Issue' as const, title: 'private candidate' },
      { repo, number: 9, type: 'PR' as const, title: 'patch' },
      { repo: 'other/project', number: 10, type: 'Issue' as const, title: 'other' }
    ],
    aiOrder: [9, 8],
    provenance
  }
}

test('replay recomputes the local rules and scores first-result gains and losses on the same issues', () => {
  const cases = [
    { ...snapshot(41), confirmedLabels: ['F-react', 'private-label'], confirmedRelated: [9] },
    { ...snapshot(42), confirmedLabels: [], confirmedRelated: [8] },
    { ...snapshot(43), confirmedRelated: [8, 9] },
    { ...snapshot(44), confirmedRelated: [] },
    { ...snapshot(45), confirmedRelated: [9, 10] }
  ]
  const replay = triageReplay({ cases })
  assert.deepEqual(replay.results.map(row => row.outcome), ['improved', 'regressed', 'both-hit', 'both-missed', 'improved'])
  assert.deepEqual(replay.results[0].labels, ['F-react'])
  assert.deepEqual(replay.results[0].related, [8, 9])
  assert.equal(replay.results[0].labelHits, 1)
  assert.equal(replay.results[1].labelHits, 0)
  assert.equal(replay.results[2].labelHits, null)
  assert.equal(replay.results[2].relatedHits, 2)
  assert.equal(replay.metrics.labels.missed, 1)
  assert.equal(replay.metrics.labels.pending, 3)
  assert.equal(replay.metrics.related.missed, 1)
  assert.equal(replay.metrics.related.accepted, 5)
  assert.equal(replay.comparison.paired, 5)
  assert.equal(replay.comparison.ruleTop1Rate, 2 / 5)
  assert.equal(replay.comparison.aiTop1Rate, 3 / 5)
  assert.equal(replay.comparison.improved, 2)
  assert.equal(replay.comparison.regressed, 1)
  assert.equal(replay.comparison.netHits, 1)
  assert.doesNotMatch(JSON.stringify(replay), /private|untrusted|patch|other\/project|NervJS/)
  assert.deepEqual(triageReplay({ cases }), replay)
})

test('replay preserves search failures in both issue snapshots and legacy provenance', () => {
  const sample = { ...snapshot(42), confirmedRelated: [9] }
  for (const search of ['incomplete', 'unavailable', 'skipped'] as const) {
    const recorded = { ...provenance, search }
    for (const row of [
      { ...sample, search, provenance: undefined },
      { ...sample, provenance: recorded },
      { ...sample, search, provenance: recorded }
    ]) {
      const replay = triageReplay({ cases: [row] })
      assert.deepEqual(replay.results[0].related, [])
      assert.equal(replay.metrics.related.recall, 0)
      assert.equal(replay.comparison.paired, 0)
    }
  }
  const available = triageReplay({ cases: [{ ...sample, search: 'available', provenance: { ...provenance, search: 'available' } }] })
  assert.equal(available.comparison.improved, 1)
})

test('conflicting search statuses cannot silently change replay metrics', () => {
  const sample = { ...snapshot(42), confirmedRelated: [9] }
  assert.throws(() => triageReplay({
    cases: [{ ...sample, search: 'incomplete', provenance: { ...provenance, search: 'available' } }]
  }), /Conflicting search/)
})

test('unreviewed, unpaired and malformed orders cannot change the paired denominator', () => {
  const cases = [
    snapshot(41),
    { ...snapshot(42), aiOrder: undefined, confirmedRelated: [8] },
    { ...snapshot(43), candidates: snapshot(43).candidates.slice(0, 1), aiOrder: [8], confirmedRelated: [8] },
    ...[[8, 8], [8], [9, 10], [8, 9, 10], ['9', 8], null].map((aiOrder, index) => ({
      ...snapshot(index + 44), aiOrder, confirmedRelated: [9]
    }))
  ]
  const replay = triageReplay({ cases })
  assert.deepEqual(replay.results.slice(0, 3).map(row => row.outcome), ['unreviewed', 'no-order', 'ineligible'])
  assert.ok(replay.results.slice(3).every(row => row.outcome === 'invalid-order'))
  assert.equal(replay.results[0].relatedHits, null)
  assert.equal(replay.metrics.related.pending, 2)
  assert.equal(replay.comparison.paired, 0)
  assert.equal(replay.comparison.ruleTop1Rate, null)
  assert.equal(replay.comparison.aiTop1Rate, null)
  const valid = { ...snapshot(50), aiOrder: [8, 9], confirmedRelated: [8] }
  const mixed = triageReplay({ cases: [...cases, valid] })
  assert.equal(mixed.comparison.paired, 1)
  assert.equal(mixed.comparison.ruleHits, 1)
  assert.equal(mixed.comparison.aiHits, 1)
  assert.equal(mixed.comparison.netHits, 0)
})

test('a recorded order must have been applied to this exact rule version and ordered shortlist', () => {
  const cases = [
    undefined,
    { ...provenance, ruleVersion: 1 },
    { ...provenance, ruleOrder: [9, 8] },
    { ...provenance, ruleOrder: [8, 9, 10] },
    { ...provenance, modelStatus: 'invalid' },
    { ...provenance, ranking: 'rules' }
  ].map((record, i) => ({ ...snapshot(50 + i), provenance: record, confirmedRelated: [9] }))
  const replay = triageReplay({ cases })
  assert.deepEqual(replay.results.map(row => row.outcome), [
    'unverified', 'baseline-drift', 'baseline-drift', 'baseline-drift', 'not-applied', 'not-applied'
  ])
  assert.equal(replay.metrics.related.accepted, cases.length)
  assert.equal(replay.comparison.paired, 0)
  assert.equal(replay.comparison.netHits, 0)
})

test('replay ranks only the first eight unique, eligible candidates in export order', () => {
  const candidates = Array.from({ length: 9 }, (_, i) => ({ repo, number: 101 + i, type: 'Issue' as const, title: 'irrelevant' }))
  const issue = { ...snapshot(42).issue, body: 'See #108 and #109' }
  const ignored = [{ ...candidates[8], repo: 'other/project' }, { ...candidates[0], number: 42 }, candidates[0]]
  const sample = { issue, repo, confirmedRelated: [108, 109] }
  const report = triageReplay({ cases: [{ ...sample, candidates: [...ignored, ...candidates] }] })
  assert.deepEqual(report.results[0].related, [108])
  assert.equal(report.metrics.related.recall, 0.5)
  const swapped = triageReplay({ cases: [{ ...sample, candidates: candidates.reverse() }] })
  assert.deepEqual(swapped.results[0].related, [108, 109])
})

test('review coverage includes silent cases independently for labels and references', () => {
  const cases = Array.from({ length: 100 }, (_, i) => ({
    repo, issue: { ...snapshot(i + 100).issue, body: '' }, confirmedLabels: []
  }))
  const { metrics } = triageReplay({ cases: [{ ...snapshot(42), confirmedRelated: [9] }, ...cases.slice(1)] })
  assert.equal(metrics.related.recall, 1)
  assert.equal(metrics.related.pending, 0)
  assert.equal(metrics.related.reviewedIssues, 1)
  assert.equal(metrics.related.unreviewedIssues, 99)
  assert.equal(metrics.related.unreviewedEmpty, 99)
  assert.equal(metrics.related.reviewCoverage, 0.01)
  assert.equal(metrics.labels.reviewCoverage, 0.99)
  assert.equal(metrics.labels.unreviewedEmpty, 0)
  assert.equal(metrics.labels.pending, 1)
})

test('a replay window requires distinct issues in one repository with valid judgments', () => {
  const first = snapshot(41)
  assert.throws(() => triageReplay({ cases: [] }))
  assert.throws(() => triageReplay({ cases: [first, first] }))
  assert.throws(() => triageReplay({ cases: [first, { ...snapshot(42), repo: 'other/project' }] }))
  assert.throws(() => triageReplay({ cases: [{ ...first, confirmedRelated: [41] }] }))
  assert.throws(() => triageReplay({ cases: [{ ...first, confirmedLabels: [''] }] }))
  const { metrics } = triageReplay({ cases: [first, { ...snapshot(42), repo: repo.toLowerCase() }] })
  assert.equal(metrics.issues, 2)
})

test('only the published shortlist is reorderable and a genuine loss has negative net gain', () => {
  const { issue } = snapshot(41)
  const candidates = [8, 9, 10, 11].map(number => ({ number, repo, type: 'Issue' as const, title: 'prior report' }))
  const sample = { ...issue, body: 'See #8, #9, #10 and #11' }
  const replay = triageReplay({
    cases: [
      { repo, issue: sample, candidates, confirmedRelated: [8], aiOrder: [10, 8, 9], provenance: { ...provenance, ruleOrder: [8, 9, 10] } },
      { repo, issue: { ...sample, number: 42 }, candidates, confirmedRelated: [11], aiOrder: [11, 8, 9] }
    ]
  })
  assert.deepEqual(replay.results[0].related, [8, 9, 10])
  assert.equal(replay.results[1].outcome, 'invalid-order')
  assert.equal(replay.comparison.paired, 1)
  assert.equal(replay.comparison.netHits, -1)
  assert.equal(replay.metrics.related.missed, 1)
})
