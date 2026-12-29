import assert from 'node:assert/strict'

import { artifacts } from './artifacts.ts'
import { caseCheck, holdoutCases, labelAudit, patchReader, recentCases } from './benchmark.ts'
import { replayCases } from './evaluation.ts'
import { historyAt } from './history.ts'
import { inspectTestRun } from './results.ts'
import { firstPass } from './test-ranking.ts'

import type { ArtifactOutput } from './artifacts.ts'
import type { TestRun } from './results.ts'

export type SelectionStrategy = 'focused' | 'ranked'
type SelectionReview = { id: string, path: string, verdict: 'relevant' | 'irrelevant' }
type AuditRow = { id: string, selected: string[], hits: string[], missed: string[], reasons: Record<string, string[]> }
type ReplayCase = { id: string, base: string, source: string[], existing: string[], added: string[] }
type RecallOptions = {
  limit?: number
  minFiles?: number
  sample?: 'cases' | 'recent' | 'holdout' | 'validation'
  strategy?: SelectionStrategy
  reviews?: SelectionReview[]
}
type BudgetItem = { id: string, required: boolean, seconds?: number | null }

const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0

// A patch is an incomplete relevance label. Review only unmatched selections
// on cases with existing tests and keep human verdicts out of the ranker.
export function selectionAudit (rows: AuditRow[], reviews: SelectionReview[] = []) {
  assert.ok(Array.isArray(reviews))
  const pending = new Map<string, SelectionReview['verdict']>()
  for (const { id, path, verdict } of reviews) {
    const key = JSON.stringify([id, path])
    assert.ok(text(id) && text(path) && !pending.has(key) && ['relevant', 'irrelevant'].includes(verdict))
    pending.set(key, verdict)
  }
  const candidates: { id: string, path: string, reasons: string[], verdict: SelectionReview['verdict'] | 'unreviewed' }[] = []
  const byReason = new Map<string, { reason: string, selected: number, unmatched: number, confirmedFalsePositives: number }>()
  let unlabelled = 0
  let scored = 0
  for (const { id, selected, hits, missed, reasons } of rows) {
    if (!hits.length && !missed.length) {
      unlabelled += selected.length
      continue
    }
    scored += selected.length
    for (const path of selected) {
      const hit = hits.includes(path)
      const key = JSON.stringify([id, path])
      const verdict = pending.get(key) ?? 'unreviewed'
      if (!hit) {
        candidates.push({ id, path, reasons: reasons[path], verdict })
        pending.delete(key)
      }
      for (const reason of reasons[path]) {
        const row = byReason.get(reason) ?? { reason, selected: 0, unmatched: 0, confirmedFalsePositives: 0 }
        row.selected++
        if (!hit) row.unmatched++
        if (verdict === 'irrelevant') row.confirmedFalsePositives++
        byReason.set(reason, row)
      }
    }
  }
  assert.equal(pending.size, 0, 'Review must match an unmatched selection in this replay')
  return {
    scored,
    unlabelled,
    proxyPrecision: scored ? (scored - candidates.length) / scored : null,
    unmatched: candidates.length,
    unreviewed: candidates.length - reviews.length,
    confirmedFalsePositives: candidates.filter(row => row.verdict === 'irrelevant').length,
    byReason: [...byReason.values()].sort((a, b) => b.unmatched - a.unmatched),
    candidates
  }
}

// Rank files with the same engine as select-tests. The scoring labels never
// enter that engine and the current workspace graph is excluded from replay.
export function recall ({ limit = 5, sample = 'cases', strategy = 'focused', reviews, minFiles = 1 }: RecallOptions) {
  assert.ok(['focused', 'ranked'].includes(strategy))
  assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= 10)
  assert.ok(['cases', 'recent', 'holdout', 'validation'].includes(sample))
  assert.ok(Number.isInteger(minFiles) && minFiles >= 1 && minFiles <= limit)
  const identify = patchReader()
  const { cases, unavailable } = caseCheck({}, undefined, identify)
  const missing = new Map<string, string[]>()
  const holdout = ['holdout', 'validation'].includes(sample) ? holdoutCases(cases, sample, missing, identify) : null
  const cohort: ReplayCase[] = holdout ? holdout.rows : sample === 'recent' ? recentCases(cases, undefined, missing, identify) : cases.map(({ id, origins, existing, added }) => {
    const replay = replayCases.find(item => item.id === id)
    assert.ok(replay, 'Missing replay case')
    return { id, base: origins[0].base, source: replay.source, existing, added }
  })
  const rows = cohort.map(({ id, base, source, existing, added }) => {
    const { tests, recommendations, shallow } = historyAt({ files: source }, base, { recommend: true })
    const baseline = tests.slice(0, limit).map(item => item.path)
    const window = recommendations.slice(0, limit)
    const ranked = window.map(item => item.path)
    const selected = strategy === 'ranked' ? ranked : firstPass(source, window, minFiles).map(row => row.path)
    const hits = existing.filter(path => selected.includes(path))
    const missed = existing.filter(path => !selected.includes(path))
    return {
      id,
      base,
      shallow,
      source,
      baseline,
      ranked,
      deferred: ranked.filter(path => !selected.includes(path)),
      selected,
      reasons: Object.fromEntries(window.map(row => [row.path, row.reasons])),
      calls: Object.fromEntries(window.filter(row => row.calls).map(row => [row.path, row.calls])),
      via: Object.fromEntries(window.filter(row => row.via.length).map(row => [row.path, row.via])),
      references: Object.fromEntries(window.filter(row => row.references.length).map(row => [row.path, row.references])),
      hits,
      missed,
      belowLimit: missed.filter(path => recommendations.slice(limit).some(row => row.path === path)),
      notRecommended: missed.filter(path => !recommendations.some(row => row.path === path)),
      added,
      gained: hits.filter(path => !baseline.includes(path)),
      lost: missed.filter(path => baseline.includes(path))
    }
  })
  const hits = rows.flatMap(row => row.hits).length
  const total = hits + rows.flatMap(row => row.missed).length
  const gained = rows.flatMap(row => row.gained).length
  const lost = rows.flatMap(row => row.lost).length
  const prior = hits - gained + lost
  const saved = rows.flatMap(row => row.deferred).length
  const lostHits = rows.flatMap(row => row.missed.filter(path => row.deferred.includes(path))).length
  const ranked = {
    recommendations: rows.flatMap(row => row.ranked).length,
    hits: hits + lostHits,
    recall: total ? (hits + lostHits) / total : null
  }
  const baseline = { hits: prior, recall: total ? prior / total : null, recommendations: rows.flatMap(row => row.baseline).length }
  return {
    sample,
    strategy,
    ranked,
    saved,
    lostHits,
    belowLimit: rows.flatMap(row => row.belowLimit).length,
    notRecommended: rows.flatMap(row => row.notRecommended).length,
    limit,
    minFiles,
    rows,
    audit: selectionAudit(rows, reviews),
    labelAudit: labelAudit(rows, new Map(cases.map(row => [row.id, row.origins[0].revision])), identify),
    unavailable: holdout ? [...missing.keys()] : [...unavailable, ...missing.keys()],
    excluded: holdout?.excluded ?? [],
    hits,
    total,
    recall: total ? hits / total : null,
    recommendations: rows.flatMap(row => row.selected).length,
    baseline,
    gained,
    lost
  }
}

export function allocateTests (seconds: number, tests: BudgetItem[]) {
  assert.ok(Number.isFinite(seconds) && seconds >= 0 && Array.isArray(tests))
  const selected: BudgetItem[] = []
  const overflow: BudgetItem[] = []
  const unknown: BudgetItem[] = []
  const ids = new Set<string>()
  const tolerance = Number.EPSILON * seconds
  let spent = 0
  let correction = 0
  // Keep the same compensated sum when a cheaper alternative is tried in a later pass.
  function spend (duration: number) {
    assert.ok(Number.isFinite(duration) && duration >= 0)
    if (duration === 0) return true
    const adjusted = duration - correction
    const next = spent + adjusted
    if (spent === seconds || next - seconds > tolerance) return false
    correction = (next - spent) - adjusted
    spent = Math.min(seconds, next)
    return true
  }
  for (const item of tests) {
    assert.ok(text(item.id) && !ids.has(item.id) && typeof item.required === 'boolean')
    ids.add(item.id)
  }
  for (const item of [...tests].sort((a, b) => Number(b.required) - Number(a.required))) {
    if (item.seconds == null) unknown.push(item)
    else if (spend(item.seconds)) selected.push(item)
    else overflow.push(item)
  }
  return { selected, overflow, unknown, spend, get remaining () { return seconds - spent } }
}

export function testBudget ({ seconds, tests }: { seconds: number, tests: BudgetItem[] }) {
  const { selected, remaining, overflow, unknown } = allocateTests(seconds, tests)
  return { selected, remaining, overflow, unknown, requiredGaps: [...overflow, ...unknown].filter(item => item.required).map(item => item.id) }
}

type RunContext = { revision: string, environment: string, runner: TestRun['runner'], test: string, target: string }

export function stability ({ runs }: { runs: (RunContext & TestRun)[] }) {
  assert.ok(Array.isArray(runs))
  const groups = new Map<string, RunContext & { statuses: string[], complete: boolean }>()
  for (const run of runs) {
    const { revision, environment, runner, test, target } = run
    const context = { revision, environment, runner, test, target }
    assert.ok(Object.values(context).every(text))
    const key = JSON.stringify(context)
    const group = groups.get(key) ?? { ...context, statuses: [], complete: true }
    const { summary, complete } = inspectTestRun(run)
    group.statuses.push(summary.status)
    group.complete &&= complete
    groups.set(key, group)
  }
  return [...groups.values()].map(({ complete, ...row }) => {
    const observed = new Set(row.statuses)
    const status = !complete || row.statuses.length < 3 || observed.has('inconclusive') ? 'inconclusive'
      : observed.size > 1 ? 'intermittent' : observed.has('failed') ? 'stable-failure' : 'stable-pass'
    return { ...row, status }
  })
}

type ArtifactLoad = { entry: string, consumer: string }

export function loadedArtifacts ({ loads }: { loads: ArtifactLoad[] }) {
  assert.ok(Array.isArray(loads))
  return matchArtifacts(loads, artifacts().outputs)
}

export function matchArtifacts (loads: ArtifactLoad[], outputs: ArtifactOutput[]) {
  return loads.map(({ entry, consumer }) => {
    assert.ok(text(consumer) && text(entry))
    const output = outputs.find(item => item.path === entry)
    return {
      consumer,
      entry,
      package: output?.path.match(/^packages\/([^/]+)\//)?.[1] ?? null,
      status: output?.status ?? 'unknown',
      newer: output?.newer
    }
  })
}
