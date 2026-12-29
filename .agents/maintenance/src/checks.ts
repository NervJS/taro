import assert from 'node:assert/strict'

import { validationPlan } from './instructions.ts'
import { evidenceReport } from './intake.ts'

import type { EvidenceRecord } from './intake.ts'

export type PullRequest = {
  number: number
  title: string
  base: string
  files: string[]
  issues: number[]
  body?: string
  author?: string
  renames?: { from: string, to: string }[]
  evidence?: EvidenceRecord
}
export type ReviewInput = { pr: PullRequest & { body: string }, related?: PullRequest[] }
export type ReviewAttempt = { id: string, pr: number, status: string, outcomes: string[] }

const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0
const positiveId = (value: number) => Number.isSafeInteger(value) && value > 0

export function review ({ pr, related = [] }: ReviewInput) {
  assert.ok(Array.isArray(related) && typeof pr.body === 'string')
  const seen = new Set<number>()
  for (const item of [pr, ...related]) {
    assert.ok(positiveId(item.number) && text(item.title) && text(item.base), 'Invalid PR metadata')
    assert.ok(Array.isArray(item.files) && item.files.length && item.files.every(text), 'Expected changed paths')
    assert.ok(Array.isArray(item.issues) && item.issues.every(positiveId), 'Expected issue numbers')
    assert.ok(!seen.has(item.number), 'Repeated PR number')
    seen.add(item.number)
  }

  const lines = pr.body.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)
  const fields = ['复现与预期', '验证范围', '验证命令', '验证结果', '未覆盖场景']
  const missing = fields.filter(field => {
    const prefix = '- **' + field + '**'
    return !lines.some(line => {
      if (!line.startsWith(prefix)) return false
      const answer = line.slice(prefix.length).replace(/^[\s:：]+/, '').trim()
      return answer && !/^(?:todo|tbd|待填写|待补充|\.{3}|…)[.。]?$/i.test(answer)
    })
  })
  const title = (item: PullRequest) => item.title.trim().toLowerCase().replace(/\s+/g, ' ')
  const overlaps = []
  for (const item of related) {
    const issues = item.issues.filter(id => pr.issues.includes(id))
    const files = item.files.filter(file => pr.files.includes(file))
    const sameTitle = title(pr) === title(item)
    if (pr.base === item.base && files.length && (issues.length || sameTitle)) {
      overlaps.push({ number: item.number, issues, files, sameTitle })
    }
  }
  const validation = validationPlan(pr.files)
  const areas = validation.steps.map(step => step.area).filter(area => ['compiler', 'runtime', 'rust'].includes(area))
  const evidence = pr.evidence === undefined ? null : evidenceReport(pr.evidence)
  return { number: pr.number, areas, missing, compared: related.length, overlaps, validation, evidence }
}

export function counterKey<T extends object> (counts: T, key: string): key is keyof T & string {
  return text(key) && Object.hasOwn(counts, key)
}

export function metrics (reviews: ReviewAttempt[]) {
  assert.ok(Array.isArray(reviews))
  const ids = new Set<string>()
  const prs = new Set<number>()
  const attempts = { completed: 0, quota: 0, failed: 0 }
  const findings = { useful: 0, duplicate: 0, dismissed: 0, falsePositive: 0, pending: 0 }
  for (const { id, pr, status, outcomes } of reviews) {
    assert.ok(text(id) && !ids.has(id) && positiveId(pr), 'Invalid or repeated review ID or invalid PR')
    ids.add(id)
    prs.add(pr)
    assert.ok(counterKey(attempts, status) && Array.isArray(outcomes), 'Invalid review')
    assert.ok(status === 'completed' || !outcomes.length, 'Failed attempts cannot score findings')
    attempts[status]++
    for (const outcome of outcomes) {
      assert.ok(counterKey(findings, outcome), 'Invalid finding outcome')
      findings[outcome]++
    }
  }
  const judged = findings.useful + findings.duplicate + findings.dismissed + findings.falsePositive
  return {
    prs: prs.size,
    attempts,
    findings,
    judged,
    usefulRate: judged ? findings.useful / judged : null,
    falsePositiveRate: judged ? findings.falsePositive / judged : null,
    duplicateRate: judged ? findings.duplicate / judged : null,
    quotaFailureRate: reviews.length ? attempts.quota / reviews.length : null
  }
}

export type Measurements<T> = { revision: string, workload: string, environment: string, samples: T[] }
type PerformanceRun = Measurements<unknown> & { metric: string, unit: string }

function summarize ({ revision, samples }: PerformanceRun) {
  assert.ok(text(revision) && Array.isArray(samples) && samples.length >= 3, 'Supply a revision and at least three samples')
  assert.ok(samples.every((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0), 'Invalid measurement')
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  return { revision, median, min: sorted[0], max: sorted[sorted.length - 1], count: sorted.length }
}

export function performanceReport ({ baseline, candidate, thresholdPercent }: {
  baseline: PerformanceRun
  candidate: PerformanceRun
  thresholdPercent: number
}) {
  assert.ok(Number.isFinite(thresholdPercent) && thresholdPercent >= 0, 'Expected a nonnegative percentage')
  for (const key of ['workload', 'environment', 'metric', 'unit'] as const) {
    assert.ok(text(baseline[key]) && baseline[key] === candidate[key], 'Missing or different ' + key)
  }
  assert.ok(baseline.revision !== candidate.revision, 'Compare distinct revisions')
  const before = summarize(baseline)
  const after = summarize(candidate)
  const deltaPercent = before.median ? (after.median - before.median) * 100 / before.median : null
  const overlap = before.max >= after.min && after.max >= before.min
  const { workload, environment, metric, unit } = baseline
  let result = 'inconclusive'
  if (deltaPercent !== null && !overlap) {
    result = deltaPercent > thresholdPercent ? 'possible regression' : 'within budget'
  }
  return { workload, environment, metric, unit, before, after, thresholdPercent, deltaPercent, result }
}
