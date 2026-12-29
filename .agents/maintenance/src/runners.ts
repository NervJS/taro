import assert from 'node:assert/strict'
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util'

import { comparisonCells } from './compatibility.ts'

const runners = ['webpack5', 'vite', 'rspack']
const conditions = ['revision', 'fixture', 'target', 'framework', 'mode', 'check', 'environment'] as const
const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0

type Context = Record<typeof conditions[number], string>
type Outputs = Record<string, unknown>
type Run<T = Outputs> = Context & { runner: string, status: string, module?: string, outputs?: T }
type Log = { revision: string, environment: string, log: string }
type Pair<T> = { baseline: T, candidate: T }

function context ({ revision, fixture, target, framework, mode, check, environment }: Context): Context {
  return { revision, fixture, target, framework, mode, check, environment }
}

function observations (value: unknown): value is Outputs {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function compare (runs: Run<unknown>[], fromLog = false) {
  assert.ok(Array.isArray(runs) && runs.length, 'Supply at least one run')
  const cells = new Map<string, { status: string, outputs: Outputs }>()
  const fields = new Set<string>()
  for (const run of runs) {
    for (const key of conditions) {
      assert.ok(text(run?.[key]) && run[key] === runs[0][key], 'Missing or different ' + key)
    }
    const { runner, status, outputs = {} } = run
    assert.ok(runners.includes(runner) && !cells.has(runner), 'Unknown or repeated runner')
    assert.ok(['Verified', 'Blocked', 'Failed', 'Rejected'].includes(status), 'Invalid runner status')
    assert.ok(observations(outputs), 'Expected named observations')
    for (const [key, value] of Object.entries(outputs)) {
      assert.ok(status === 'Verified' && text(key) && value !== null, 'Only verified runs can supply observations')
      fields.add(key)
    }
    assert.ok(run.module === undefined || text(run.module), 'Expected the loaded runner module')
    cells.set(runner, { status, outputs })
  }

  const statuses = Object.fromEntries(runners.map(name => [name, cells.get(name)?.status ?? 'Open']))
  const verified = runners.filter(name => statuses[name] === 'Verified')
  const differences = []
  const missing = []
  for (const field of [...fields].sort()) {
    const groups: string[][] = []
    for (const name of verified) {
      const outputs = cells.get(name)?.outputs
      assert.ok(outputs)
      if (!Object.hasOwn(outputs, field)) {
        missing.push({ runner: name, field })
        continue
      }
      const group = groups.find(([first]) => isDeepStrictEqual(cells.get(first)?.outputs[field], outputs[field]))
      if (group) group.push(name)
      else groups.push([name])
    }
    if (groups.length > 1) differences.push({ field, groups })
  }
  const complete = verified.length === runners.length && !missing.length && (fromLog || fields.size > 0)
  let result = complete ? 'matched' : 'inconclusive'
  if (verified.length && Object.values(statuses).includes('Failed')) result = 'different-status'
  if (differences.length) result = 'different-output'
  const modules = Object.fromEntries(runs.filter(run => run.module).map(run => [run.runner, run.module]))
  return { ...context(runs[0]), modules, statuses, complete, result, fields: [...fields].sort(), missing, differences }
}

export function runnerReport (input: Log | { runs: Run<unknown>[] }) {
  assert.ok(input && typeof input === 'object' && !Array.isArray(input), 'Expected runner evidence')
  if (!Object.hasOwn(input, 'log')) {
    assert.ok('runs' in input, 'Supply at least one run')
    return [compare(input.runs)]
  }
  assert.ok('log' in input && typeof input.log === 'string' && !Object.hasOwn(input, 'runs'), 'Supply one comparison log or a run list')
  const { revision, log, environment } = input
  const results = comparisonCells(log, revision)
  const groups = new Map<string, Run[]>()
  const modules = new Map<string, string>()
  for (const raw of stripVTControlCharacters(log).split(/\r?\n/)) {
    const line = raw.trim()
    if (!/^LOADED\s/.test(line)) continue
    const [, target, framework, runner, name, ...extra] = line.split(/\s+/)
    const key = [target, framework, runner].join(' ')
    assert.ok(!extra.length && text(name) && /^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) && !modules.has(key), 'Invalid loaded runner')
    assert.ok(results.has(key), 'Missing comparison result for loaded runner')
    modules.set(key, name)
  }
  for (const [key, status] of results) {
    const [target, framework, runner] = key.split(' ')
    const id = target + ' ' + framework
    const group = groups.get(id) ?? []
    group.push({
      revision,
      environment,
      target,
      framework,
      fixture: 'tests/__tests__/fixtures/' + framework,
      mode: 'production',
      check: 'compare-mini',
      runner,
      module: modules.get(key),
      status
    })
    groups.set(id, group)
  }
  return [...groups.values()].map(group => compare(group, true))
}

// Compare like-for-like cells across two revisions as well as peers within each revision.
function logRuns (input: Log): Run[] {
  return runnerReport(input).flatMap(group => runners.filter(name => group.statuses[name] !== 'Open').map(runner => ({
    ...context(group),
    runner,
    module: group.modules[runner],
    status: group.statuses[runner]
  })))
}

function matrixRuns ({ baseline, candidate }: Pair<Log> | Pair<Run[]>) {
  if (Array.isArray(baseline)) {
    assert.ok(Array.isArray(candidate), 'Expected one revision per side')
    return { baseline, candidate, logs: false }
  }
  assert.ok(!Array.isArray(candidate) && typeof baseline.log === 'string' && typeof candidate.log === 'string')
  return { baseline: logRuns(baseline), candidate: logRuns(candidate), logs: true }
}

export function runnerMatrix (input: Pair<Log> | Pair<Run[]>) {
  const sides = matrixRuns(input)
  const groups = new Map<string, Pair<Run[]>>()
  const dimensions = conditions.filter(key => key !== 'revision')
  for (const phase of ['baseline', 'candidate'] as const) {
    const runs = sides[phase]
    assert.ok(Array.isArray(runs) && runs.length && runs.every(run => run.revision === runs[0].revision), 'Expected one revision per side')
    for (const run of runs) {
      const key = JSON.stringify(dimensions.map(field => run[field]))
      const pair = groups.get(key) ?? { baseline: [], candidate: [] }
      pair[phase].push(run)
      groups.set(key, pair)
    }
  }
  const { baseline, candidate, logs } = sides
  assert.notEqual(baseline[0].revision, candidate[0].revision, 'Expected distinct revisions')
  const rows = []
  for (const pair of groups.values()) {
    const before = pair.baseline.length ? compare(pair.baseline, logs) : null
    const after = pair.candidate.length ? compare(pair.candidate, logs) : null
    const changes = []
    for (const runner of runners) {
      const left = pair.baseline.find(run => run.runner === runner)
      const right = pair.candidate.find(run => run.runner === runner)
      if (left && right && left.module !== right.module && ((left.module && right.module) || (left.status === 'Verified' && right.status === 'Verified'))) {
        changes.push({ runner, kind: 'different-module' })
        if (left.status === 'Verified' && right.status === 'Verified') continue
      }
      const a = left?.status ?? 'Open'
      const b = right?.status ?? 'Open'
      if (a !== 'Verified' || b !== 'Verified') {
        const kind = a === 'Verified' && b === 'Failed' ? 'regression'
          : a === 'Verified' ? 'lost-coverage' : b === 'Verified' ? 'new-coverage' : 'unverified'
        changes.push({ runner, kind })
        continue
      }
      const previous = left?.outputs ?? {}
      const next = right?.outputs ?? {}
      const fields = new Set([...Object.keys(previous), ...Object.keys(next)])
      if (!logs && !fields.size) changes.push({ runner, kind: 'no-observations' })
      for (const field of fields) {
        const prior = Object.hasOwn(previous, field)
        const current = Object.hasOwn(next, field)
        if (!prior || !current || !isDeepStrictEqual(previous[field], next[field])) {
          const kind = !prior ? 'added-field' : !current ? 'missing-field' : 'changed-output'
          changes.push({ runner, kind, field })
        }
      }
    }
    rows.push({ before, after, changes })
  }
  return {
    rows,
    regressions: rows.flatMap(row => row.changes).filter(item => item.kind === 'regression').length,
    unchanged: rows.every(row => !row.changes.length && row.before?.result === 'matched' && row.after?.result === 'matched')
  }
}
