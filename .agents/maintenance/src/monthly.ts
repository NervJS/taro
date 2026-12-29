import assert from 'node:assert/strict'

import { privacy } from './handoffs.ts'
import { qualityReport } from './quality.ts'
import { readTrace } from './trials.ts'

const label = value => typeof value === 'string' && /^[\w.-]{1,100}$/.test(value)
const duration = value => Number.isFinite(value) && value >= 0
const rate = (count, total) => ({ count, total, rate: total ? count / total : null })

function day (date) {
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/)
  const value = Date.parse(date)
  assert.ok(Number.isFinite(value) && new Date(value).toISOString().startsWith(date), 'Invalid calendar day')
  return value / 86400000
}

export function findingsReport ({ findings }: any) {
  const reasons = { context: 0, platform: 0, guarded: 0, unrelated: 0 }
  const groups = new Map()
  const ids = new Set()
  const copies = []
  for (const { id, pr, file, line, outcome, reason, duplicateOf } of findings) {
    assert.ok(label(id) && !ids.has(id) && Number.isSafeInteger(pr) && pr > 0 && Number.isSafeInteger(line) && line > 0)
    assert.ok(typeof file === 'string' && /^[\w.-][\w./-]+$/.test(file) && !file.split('/').includes('..'))
    ids.add(id)
    const record = { id, pr, file, line, outcome, reason, duplicateOf }
    if (duplicateOf !== undefined) {
      assert.ok(outcome === 'duplicate' && reason === undefined)
      copies.push(record)
      continue
    }
    assert.ok(['useful', 'falsePositive', 'dismissed', 'pending'].includes(outcome))
    if (outcome === 'falsePositive') {
      assert.ok(Object.hasOwn(reasons, reason))
      reasons[reason]++
    } else assert.equal(reason, undefined)
    groups.set(id, { original: record, duplicates: [] })
  }
  for (const record of copies) {
    const group = groups.get(record.duplicateOf)
    assert.ok(group && group.original.pr === record.pr, 'Confirm one original in the same PR')
    group.duplicates.push(record)
  }
  const rows = [...groups.values()]
  const judged = rows.filter(row => row.original.outcome !== 'pending')
  return {
    rows,
    reasons,
    pending: rows.length - judged.length,
    falsePositives: rate(judged.filter(row => row.original.outcome === 'falsePositive').length, judged.length)
  }
}

export function skillCosts ({ sessions }: any) {
  return sessions.map(({ id, skill, seconds, reads }) => {
    assert.ok(label(id) && label(skill) && (seconds == null || duration(seconds)))
    const trace = reads == null ? null : readTrace({ reads })
    return { id, skill, seconds: seconds ?? null, bytes: trace?.bytes ?? null, repeats: trace?.repeats ?? null }
  })
}

// Only a small, sanitized interchange format is accepted. No arbitrary log lines are echoed.
export function phaseTimes ({ log }: any) {
  const phases = { install: [], build: [], test: [], wait: [] }
  const seen = new Set()
  assert.ok(typeof log === 'string')
  for (const line of log.split(/\r?\n/).filter(Boolean)) {
    const [sample, phase, seconds, ...extra] = line.trim().split(/\s+/)
    const key = sample + '/' + phase
    assert.ok(label(sample) && Object.hasOwn(phases, phase) && !seen.has(key) && !extra.length &&
      /^\d+(?:\.\d+)?$/.test(seconds) && duration(Number(seconds)), 'Invalid timing sample')
    seen.add(key)
    phases[phase].push({ sample, seconds: Number(seconds) })
  }
  return Object.fromEntries(Object.entries(phases).map(([name, samples]) => {
    const seconds = samples.length ? samples.reduce((sum, row) => sum + row.seconds, 0) : null
    return [name, { samples, seconds, mean: seconds === null ? null : seconds / samples.length }]
  }))
}

export function monthly ({ month, asOf, days = 30, revision, fixes, evaluations = [], threshold = 0.8, findings = [], sessions = [], log = '' }: any) {
  assert.ok(label(revision) && Number.isSafeInteger(days) && days > 0 && duration(threshold) && threshold <= 1)
  const end = day(asOf)
  assert.ok(day(month + '-01') <= end)
  const sources = { human: [], assisted: [], unknown: [] }
  const pending = []
  const earlyRegressions = []
  const cohort = fixes.map(({ pr, targets, evidence, source = 'unknown', merged, outcome = 'unknown', regressedOn }) => {
    assert.ok(Object.hasOwn(sources, source) && merged.startsWith(month + '-') && day(merged) <= end)
    const deadline = day(merged) + days
    assert.ok(['regression', 'clear', 'unknown'].includes(outcome))
    if (outcome === 'regression') {
      assert.ok(day(regressedOn) >= day(merged) && day(regressedOn) <= end)
      if (day(regressedOn) > deadline) outcome = 'unknown'
    } else assert.equal(regressedOn, undefined)
    if (end < deadline) {
      if (outcome === 'regression') earlyRegressions.push(pr)
      pending.push(pr)
      outcome = 'unknown'
    }
    const row = { pr, targets, evidence, outcome }
    sources[source].push(row)
    return row
  })
  const quality = qualityReport({ fixes: cohort })
  const groups = Object.fromEntries(Object.entries(sources).map(([name, rows]) => {
    const observed = rows.filter(row => row.outcome !== 'unknown')
    return [name, { total: rows.length, regressions: rate(observed.filter(row => row.outcome === 'regression').length, observed.length) }]
  }))
  const byPr = new Map(cohort.map(row => [row.pr, row]))
  assert.ok(findings.every(row => byPr.has(row.pr)))
  const tasks = new Map()
  const ids = new Set()
  let unlinked = 0
  for (const { id, task, pr, score } of evaluations) {
    assert.ok(label(id) && !ids.has(id) && label(task) && duration(score) && score <= 1)
    ids.add(id)
    if (!tasks.has(task)) tasks.set(task, { total: 0, unlinked: 0, highScoreRegressions: [] })
    const stats = tasks.get(task)
    stats.total++
    const fix: any = byPr.get(pr)
    if (!fix) {
      stats.unlinked++
      unlinked++
    } else if (score >= threshold && fix.outcome === 'regression') stats.highScoreRegressions.push({ id, pr, score })
  }
  const checks = Object.values(quality.coverage).reduce((sum, n) => sum + n, 0)
  const report = {
    schema: 1,
    month,
    asOf,
    days,
    revision,
    groups,
    pending,
    earlyRegressions,
    quality,
    verified: rate(quality.coverage.passed, checks),
    evaluations: { threshold, tasks: Object.fromEntries(tasks), unlinked: rate(unlinked, evaluations.length) },
    reviews: findingsReport({ findings }),
    costs: skillCosts({ sessions }),
    phases: phaseTimes({ log })
  }
  assert.ok(privacy(report).clear, 'Redact monthly inputs')
  return report
}
