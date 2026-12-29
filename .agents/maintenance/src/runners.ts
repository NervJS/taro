import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'

import { comparisonCells } from './compatibility.ts'

const runners = ['webpack5', 'vite', 'rspack']
const conditions = ['revision', 'fixture', 'target', 'framework', 'mode', 'check', 'environment']
const text = value => typeof value === 'string' && value.trim().length > 0

function compare (runs, fromLog = false): any {
  assert.ok(Array.isArray(runs) && runs.length, 'Supply at least one run')
  const cells = new Map()
  const fields = new Set()
  for (const run of runs) {
    for (const key of conditions) {
      assert.ok(text(run?.[key]) && run[key] === runs[0][key], 'Missing or different ' + key)
    }
    const { runner, status, outputs = {} } = run
    assert.ok(runners.includes(runner) && !cells.has(runner), 'Unknown or repeated runner')
    assert.ok(['Verified', 'Blocked', 'Failed', 'Rejected'].includes(status), 'Invalid runner status')
    assert.ok(outputs && typeof outputs === 'object' && !Array.isArray(outputs), 'Expected named observations')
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
  for (const field of [...fields].sort() as string[]) {
    const groups = []
    for (const name of verified) {
      const { outputs } = cells.get(name)
      if (!Object.hasOwn(outputs, field)) {
        missing.push({ runner: name, field })
        continue
      }
      const group = groups.find(([first]) => isDeepStrictEqual(cells.get(first).outputs[field], outputs[field]))
      if (group) group.push(name)
      else groups.push([name])
    }
    if (groups.length > 1) differences.push({ field, groups })
  }
  const complete = verified.length === runners.length && !missing.length && (fromLog || fields.size > 0)
  let result = complete ? 'matched' : 'inconclusive'
  if (verified.length && Object.values(statuses).includes('Failed')) result = 'different-status'
  if (differences.length) result = 'different-output'
  const context = Object.fromEntries(conditions.map(key => [key, runs[0][key]]))
  const modules = Object.fromEntries(runs.filter(run => run.module).map(run => [run.runner, run.module]))
  return { ...context, modules, statuses, complete, result, fields: [...fields].sort(), missing, differences }
}

export function runnerReport (input) {
  assert.ok(input && typeof input === 'object' && !Array.isArray(input), 'Expected runner evidence')
  if (!Object.hasOwn(input, 'log')) return [compare(input.runs)]
  assert.ok(typeof input.log === 'string' && !Object.hasOwn(input, 'runs'), 'Supply one comparison log or a run list')
  const { revision, log, environment } = input
  const groups = new Map()
  const modules = new Map()
  for (const line of log.split(/\r?\n/)) {
    if (!line.startsWith('LOADED ')) continue
    const [, target, framework, runner, name, ...extra] = line.split(/\s+/)
    const key = [target, framework, runner].join(' ')
    assert.ok(!extra.length && text(name) && /^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) && !modules.has(key), 'Invalid loaded runner')
    modules.set(key, name)
  }
  for (const [key, status] of comparisonCells(log, revision)) {
    const [target, framework, runner] = key.split(' ')
    const id = target + ' ' + framework
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push({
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
  }
  return [...groups.values()].map(group => compare(group, true))
}

// Compare like-for-like cells across two revisions as well as peers within each revision.
function logRuns (input) {
  return runnerReport(input).flatMap(group => runners.filter(name => group.statuses[name] !== 'Open').map(runner => ({
    ...Object.fromEntries(conditions.map(key => [key, group[key]])),
    runner,
    module: group.modules[runner],
    status: group.statuses[runner]
  })))
}

export function runnerMatrix ({ baseline, candidate }: any) {
  const logs = !Array.isArray(baseline)
  if (logs) {
    assert.ok(typeof baseline.log === 'string' && typeof candidate.log === 'string')
    baseline = logRuns(baseline)
    candidate = logRuns(candidate)
  }
  const groups = new Map()
  const dimensions = conditions.filter(key => key !== 'revision')
  for (const [phase, runs] of Object.entries({ baseline, candidate })) {
    assert.ok(Array.isArray(runs) && runs.length && runs.every(run => run.revision === runs[0].revision), 'Expected one revision per side')
    for (const run of runs) {
      const key = JSON.stringify(dimensions.map(field => run[field]))
      if (!groups.has(key)) groups.set(key, { baseline: [], candidate: [] })
      groups.get(key)[phase].push(run)
    }
  }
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
      const fields = new Set([...Object.keys(left.outputs ?? {}), ...Object.keys(right.outputs ?? {})])
      if (!logs && !fields.size) changes.push({ runner, kind: 'no-observations' })
      for (const field of fields) {
        const prior = Object.hasOwn(left.outputs ?? {}, field)
        const current = Object.hasOwn(right.outputs ?? {}, field)
        if (!prior || !current || !isDeepStrictEqual(left.outputs[field], right.outputs[field])) {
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
