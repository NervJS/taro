import assert from 'node:assert/strict'

import { describe, route } from './catalog.ts'
import { delta } from './delta.ts'
import { qualityReport } from './quality.ts'
import { experiment } from './replay.ts'
import { triggers } from './triggers.ts'

type Trial = { baseline: { guidance: string[] }, candidate: { guidance: string[] }, axis: string, ids: string[] }
const dimensions = ['source', 'cause', 'test'] as const
const inspection: Record<string, string> = { guidance: 'inspect-skill-delta', host: 'inspect-handoff', context: 'inspect-deferred-context' }

export function coach ({ selection, trial }: { selection?: object, trial?: Trial }) {
  assert.ok(selection || trial, 'Supply a selection or a paired trial')
  const actions = []
  if (selection) {
    const { errors, missing } = triggers(selection)
    for (const { id, extra, missed } of errors) {
      for (const name of [...extra, ...missed]) {
        const action = extra.includes(name) ? 'narrow-trigger' : 'add-positive-example'
        actions.push({ id, action, file: describe({ kind: 'skill', name }).file })
      }
    }
    for (const id of missing) actions.push({ id, action: 'collect-selection' })
  }
  if (trial) {
    const { comparisons, missing } = experiment(trial)
    for (const { id } of missing) actions.push({ id, action: 'repeat-pair' })
    const skills = new Set([...trial.baseline.guidance, ...trial.candidate.guidance])
    const changed = [...skills].filter(name => trial.baseline.guidance.includes(name) !== trial.candidate.guidance.includes(name))
    const targets = changed.map(name => describe({ kind: 'skill', name }).file)
    for (const { id, outcome, baseline, candidate, disagreements } of comparisons) {
      const lost = dimensions.filter(key => baseline[key] && !candidate[key])
      if (lost.length) {
        const action = inspection[trial.axis]
        actions.push({ id, action, lost, targets })
      } else if (outcome === 'both-miss') {
        actions.push({ id, action: 'review-reference-and-example', missed: dimensions.filter(key => !candidate[key]) })
      } else if (outcome === 'both-pass' && disagreements.length) actions.push({ id, action: 'review-equivalent-paths' })
    }
  }
  return { actions }
}

type Change = ReturnType<typeof delta>
type Snapshot = Change['snapshot'] & { waiting?: Record<string, number> }
type BriefInput = {
  task?: string
  files: string[]
  description?: string
  previous?: Snapshot
  maxBytes: number
  phase?: 'research' | 'verify'
  reserveBytes?: number
}
type Brief = ReturnType<typeof route> & Pick<Change, 'added' | 'changed' | 'removed' | 'unverified' | 'notes'> & {
  moves?: Change['moves']
  deleted?: string[]
  snapshot: Snapshot
  deferred: string[]
  priority?: { key: string, minimumBytes: number }
}

// Reserve the complete path and check index before allocating whole rule bodies and notes.
// A deferred body must never enter a cache snapshot.
export function brief ({ task, files, description, previous, maxBytes, phase = 'research', reserveBytes = 0 }: BriefInput,
  sizeOf: (result: object) => number) {
  assert.ok(['research', 'verify'].includes(phase) && Number.isSafeInteger(reserveBytes) &&
    reserveBytes >= 0 && reserveBytes <= maxBytes, 'Invalid phase or reserve')
  const reserve = phase === 'research' ? reserveBytes : 0
  const budget = maxBytes - reserve
  const waiting = previous?.waiting ?? {}
  assert.ok(waiting && typeof waiting === 'object' && !Array.isArray(waiting) &&
    Object.entries(waiting).every(([key, count]) => /^[a-f0-9]{64}$/.test(key) &&
      Number.isSafeInteger(count) && count > 0), 'Invalid deferral counts')
  assert.ok(Number.isSafeInteger(maxBytes) && maxBytes > 0 && files?.length, 'Supply paths and a byte budget')
  const change = delta({ task, files, previous })
  const summary = route({ task, files, description, detail: 'summary', seen: previous?.rules ?? [] })
  const result: Brief = {
    ...summary,
    added: change.added,
    changed: change.changed,
    removed: change.removed,
    ...(change.moves.length && { moves: change.moves }),
    ...(change.deleted.length && { deleted: change.deleted }),
    unverified: change.unverified,
    snapshot: {
      files: change.snapshot.files,
      rules: summary.steps.filter(step => step.reused).map(step => step.id),
      notes: change.snapshot.notes.filter(id => previous?.notes.includes(id))
    },
    deferred: [...change.rules.map(rule => rule.instructions), ...change.notes.map(note => note.heading)],
    notes: []
  }
  const edits = new Set([...change.added, ...change.changed])
  const queue = [...change.rules, ...change.notes]
  const priority = (item: typeof queue[number]) => (waiting[item.id] >= 3 ? waiting[item.id] : 0) +
    ('paths' in item && item.paths.some(file => edits.has(file)) ? 0.5 : 0)
  queue.sort((a, b) => priority(b) - priority(a))
  result.snapshot.waiting = Object.fromEntries(queue.map(({ id }) => [id, (waiting[id] ?? 0) + 1]))
  function shortage (minimumBytes: number) {
    const gap = { minimumBytes, shortfall: minimumBytes - maxBytes }
    assert.ok(sizeOf(gap) <= budget, 'Budget too small for the required index')
    return gap
  }
  if (sizeOf(result) > budget) return shortage(sizeOf(result) + reserve)
  for (const item of queue) {
    const rule = 'instructions' in item
    const step = rule ? summary.steps.find(step => step.id === item.id) : undefined
    const ids = step ? result.snapshot.rules : result.snapshot.notes
    const index = result.deferred.indexOf(rule ? item.instructions : item.heading)
    const [key] = result.deferred.splice(index, 1)
    const count = result.snapshot.waiting[item.id]
    delete result.snapshot.waiting[item.id]
    ids.push(item.id)
    if (rule) {
      assert.ok(step && item.body, 'Missing rule in brief')
      step.body = item.body
    } else result.notes.push(item)
    const required = sizeOf(result) + reserve
    if (required > maxBytes) {
      ids.pop()
      if (step) delete step.body
      else result.notes.pop()
      result.deferred.splice(index, 0, key)
      result.snapshot.waiting[item.id] = count
      if (count > 3 && !result.priority) {
        result.priority = { key, minimumBytes: required }
        if (sizeOf(result) > budget) return shortage(required)
      }
    }
  }
  return result
}

type Cohort = Parameters<typeof qualityReport>[0] & { month: string }
const rates = ['regressionRate', 'evidenceRate', 'observedRate', 'usefulRate'] as const
type Rates = Record<typeof rates[number], number | null>

export function qualityTrend ({ windows }: { windows: Cohort[] }) {
  assert.ok(Array.isArray(windows) && windows.length >= 2, 'Supply chronological monthly cohorts')
  const prs = new Set<number>()
  const reviews = new Set<string>()
  let previous: (Rates & { month: string }) | undefined
  const periods = windows.map(({ month, fixes, reviews: attempts = [] }) => {
    assert.ok(typeof month === 'string' && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(month) && (!previous || month > previous.month), 'Invalid month order')
    const report = qualityReport({ fixes, reviews: attempts })
    for (const { pr } of fixes) {
      assert.ok(!prs.has(pr), 'Repeated PR across cohorts')
      prs.add(pr)
    }
    for (const { id } of attempts) {
      assert.ok(!reviews.has(id), 'Repeated review across cohorts')
      reviews.add(id)
    }
    const row = {
      month,
      fixes: report.fixes,
      observed: report.observed,
      regressionRate: report.regressionRate,
      evidenceRate: report.evidence.complete / report.fixes,
      observedRate: report.observed / report.fixes,
      judged: report.reviews.judged,
      usefulRate: report.reviews.usefulRate,
      followUp: report.followUp.map(item => item.pr)
    }
    const prior = previous
    previous = row
    const change = prior && Object.fromEntries(rates.map(key => {
      const before = prior[key]
      const after = row[key]
      return [key, after === null || before === null ? null : after - before]
    }))
    return { ...row, ...(change && { change }) }
  })
  return { periods, total: prs.size }
}
