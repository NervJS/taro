import assert from 'node:assert/strict'

import { apiReport } from './api.ts'
import { testFile } from './benchmark.ts'
import { replayCases } from './evaluation.ts'
import { graphReport } from './graph.ts'
import { historyAt } from './history.ts'
import { consumerSuites, downstreamPlan, validationPlan } from './instructions.ts'
import { nativeTrace } from './native-trace.ts'
import { platformReport } from './platform.ts'
import { testBudget } from './selection.ts'
import { failures, trackedSources } from './source.ts'
import { defaultTestLimit, firstPass } from './test-ranking.ts'

import type { TestRun } from './results.ts'
import type { SelectionStrategy } from './selection.ts'
import type { RankedCheck } from './test-ranking.ts'

export type SelectionCheck = {
  kind: 'file' | 'suite' | 'page'
  value: string
  reasons: string[]
  calls?: string[]
  via?: string[][]
  references?: string[]
  chains?: string[][]
}
export type SelectionBudget = { seconds: number, durations: Record<string, number | null> }
type Alternative = { original: string, alternative: string, sources: string[], seconds: number }
type ProjectQuery = { graph: unknown, limit?: number } & (
  { route: string, component?: never } | { component: string, route?: never }
)
type PageResult =
  | { status: 'found', selected: string, relatedPages: { total: number, items: { route: string, via: string, depth: number }[] } }
  | { status: 'ambiguous' | 'unresolved' | 'missing' }
export type SelectTestsOptions = {
  files: string[]
  failure?: TestRun
  project?: ProjectQuery
  limit?: number
  strategy?: SelectionStrategy
  budget?: SelectionBudget
  minFiles?: number
}
export type SelectionPlan = ReturnType<typeof scheduleChecks> & {
  replayIds: string[]
  shallow: boolean
  unmatched: string[]
  unowned: string[]
  consumers: number
  failureStatus: string | null
  unresolvedFailures: number
  pages: PageResult | null
}

const required = (row: SelectionCheck) => row.reasons.some(reason => ['failed-suite', 'changed-test', 'changed-page'].includes(reason))

function withinBudget (candidates: SelectionCheck[], options: SelectionCheck[], recommendations: RankedCheck[], { seconds, durations }: SelectionBudget) {
  assert.ok(durations && typeof durations === 'object' && !Array.isArray(durations))
  function duration (row: SelectionCheck) {
    const value = Object.hasOwn(durations, row.value) ? durations[row.value] : null
    assert.ok(value == null || (Number.isFinite(value) && value >= 0))
    return value
  }
  const tests = candidates.map((row, index) => ({
    id: String(index), required: required(row), seconds: duration(row)
  }))
  const plan = testBudget({ seconds, tests })
  const check = (item: { id: string }) => candidates[Number(item.id)]
  const selected = plan.selected.map(check)
  const overflow = plan.overflow.map(check)
  const unknown = plan.unknown.map(check)
  const alternatives: Alternative[] = []
  let remaining = plan.remaining

  // A cheaper importer provides a partial check. Keep the original gap visible
  // and never substitute for an explicit failure, changed test or page.
  const imports = new Map(recommendations.map(row => [row.path, row.imports]))
  const covered = new Set(selected.flatMap(row => imports.get(row.value) ?? []))
  for (const row of candidates) {
    if (row.kind !== 'file' || required(row) || selected.includes(row)) continue
    const sources = imports.get(row.value) ?? []
    if (sources.every(source => covered.has(source))) continue
    let best: { check: SelectionCheck, imports: string[], seconds: number } | undefined
    for (const check of options) {
      const dependencies = imports.get(check.value)
      if (!dependencies || selected.includes(check) || !sources.every(source => dependencies.includes(source))) continue
      const seconds = duration(check)
      if (seconds != null && (!best || seconds < best.seconds)) best = { check, imports: dependencies, seconds }
    }
    if (!best) continue
    const extra = testBudget({ seconds: remaining, tests: [{ id: best.check.value, required: false, seconds: best.seconds }] })
    if (!extra.selected.length) continue
    selected.push(best.check)
    for (const source of best.imports) covered.add(source)
    remaining = extra.remaining
    alternatives.push({ original: row.value, alternative: best.check.value, sources, seconds: best.seconds })
  }
  return { selected, timing: { seconds, estimatedSeconds: seconds - remaining, remaining, overflow, unknown, alternatives } }
}

// Keep all checks available for escalation. The first pass can be shorter
// than the limit, even when more (often much larger) suites are available.
export function scheduleChecks (
  checks: SelectionCheck[], paths: string[], recommendations: RankedCheck[],
  strategy: SelectionStrategy, limit: number, budget?: SelectionBudget, minFiles = 1
) {
  assert.ok(['focused', 'ranked'].includes(strategy))
  assert.ok(Number.isInteger(minFiles) && minFiles >= 1 && minFiles <= limit)
  const ordered = strategy === 'focused'
    ? [...checks].sort((a, b) => Number(required(b)) - Number(required(a)))
    : checks
  const window = ordered.slice(0, limit)
  let selected = window
  if (strategy === 'focused' && window.some(row => row.kind === 'file')) {
    const eligible = new Set(window.filter(row => row.kind === 'file').map(row => row.value))
    const pinned = new Set(window.filter(row => row.kind === 'file' && required(row)).map(row => row.value))
    const focus = firstPass(paths, recommendations.filter(row => eligible.has(row.path)), minFiles, pinned)
    const keep = new Set(focus.map(row => row.path))
    selected = window.filter(row => required(row) || (row.kind === 'file' && keep.has(row.value)))
  }
  let timing: ReturnType<typeof withinBudget>['timing'] | undefined
  if (budget !== undefined) {
    assert.ok(budget && typeof budget === 'object')
    const options = strategy === 'focused' ? window.filter(row => row.kind === 'file' && !selected.includes(row)) : []
    const result = withinBudget(selected, options, recommendations, budget)
    selected = result.selected
    timing = result.timing
  }
  const kept = new Set(selected)
  const deferred = checks.filter(row => !kept.has(row))
  return { strategy, minFiles, selected, deferred, requiredGaps: deferred.filter(required), timing }
}

export function selectTests ({
  files, failure, project, limit = defaultTestLimit, strategy = 'focused', budget, minFiles = 1
}: SelectTestsOptions): SelectionPlan {
  assert.ok(Array.isArray(files) && files.length && Number.isInteger(limit) && limit > 0 && limit <= 50)
  const failed = failure ? failures(failure) : null
  const frames = failed?.failures ?? []
  const failurePaths = frames.flatMap(row => [row.location?.file, row.testFile]).filter((path): path is string => !!path)
  const history = historyAt({ files }, 'HEAD', { recommend: true, failurePaths })
  const paths = [...new Set([...files, ...failurePaths])]
  const plan = validationPlan(paths)
  const impact = downstreamPlan(paths)
  const checks = new Map<string, SelectionCheck>()
  function add (kind: SelectionCheck['kind'], value: string, reason: string) {
    const key = JSON.stringify([kind, value])
    const check: SelectionCheck = checks.get(key) ?? { kind, value, reasons: [] }
    if (!check.reasons.includes(reason)) check.reasons.push(reason)
    checks.set(key, check)
    return check
  }
  for (const file of failed?.failedFiles ?? []) add('file', file, 'failed-suite')
  for (const path of files) if (testFile.test(path)) add('file', path, 'changed-test')
  for (const { path, reasons, via, references, calls } of history.recommendations) {
    for (const reason of reasons) {
      const check = add('file', path, reason)
      if (calls?.length) check.calls = calls
      if (reason === 'indirect-import' || reason.startsWith('workspace-')) check.via = via
      if (reason === 'export-reference') check.references = references
    }
  }
  for (const command of plan.packageSuites) add('suite', command, 'owner')
  for (const command of plan.downstream.packageSuites) add('suite', command, 'direct')
  const chains = new Map<string, string[]>()
  for (const consumer of impact.consumers) {
    const chain = [...(chains.get(consumer.via) ?? [consumer.via]), consumer.name]
    chains.set(consumer.name, chain)
    for (const command of consumerSuites([consumer])) {
      const suite = add('suite', command, 'consumer')
      suite.chains ??= []
      suite.chains.push(chain)
    }
  }
  const pages: PageResult | null = project ? graphReport(project) : null
  if (pages?.status === 'found') {
    if (project?.route) add('page', pages.selected, 'changed-page')
    for (const page of pages.relatedPages.items) add('page', page.route, 'component-use')
  }
  return {
    ...scheduleChecks([...checks.values()], paths, history.recommendations, strategy, limit, budget, minFiles),
    replayIds: history.replayIds,
    shallow: history.shallow,
    unmatched: plan.unmatched,
    unowned: impact.unowned,
    consumers: impact.consumers.length,
    failureStatus: failed?.status ?? null,
    unresolvedFailures: frames.filter(row => !row.location && !row.testFile).length,
    pages
  }
}

type ApiDeclaration = { at: string, supported: string[] }

export function apiKnowledge ({ apis, targets = ['h5', 'weapp'] }: { apis: string[], targets?: string[] }) {
  const tracked = trackedSources()
  const { profiles } = platformReport()
  assert.ok(Array.isArray(targets) && targets.length && new Set(targets).size === targets.length, 'Unknown or repeated platform')
  const selectedProfiles = targets.map(target => {
    const profile = profiles.find(profile => profile.target === target)
    assert.ok(profile, 'Unknown or repeated platform')
    return profile
  })
  const { rows, weappSources } = apiReport({ apis })
  const traces = nativeTrace({
    apis: rows.map(row => row.name),
    targets: targets.filter(target =>
      ['weapp', 'alipay', 'harmony', 'rn'].includes(target))
  })
  const entries = []
  for (const { name, declarations, h5, weapp, review } of rows) {
    for (const { target, gaps } of selectedProfiles) {
      const claimed: boolean = declarations.some((item: ApiDeclaration) => item.supported.includes(target))
      const locations: string[] = declarations.map((item: ApiDeclaration) => item.at)
      let implementation = 'untraced'
      if (target === 'h5') {
        implementation = h5.kind
        if (h5.at) locations.push(h5.at)
      } else if (target === 'weapp') {
        implementation = weapp.exclusion ? 'excluded' : weapp.assignments.length ? 'assignment' : 'check-native-dispatch'
        locations.push(...[weapp.exclusion, weapp.condition, ...weapp.assignments, ...weapp.promiseLists, weappSources.dispatch].filter(Boolean))
      }
      const trace = traces.entries.find(item => item.name === name && item.target === target)
      if (trace && trace.kind !== 'untraced') {
        if (target !== 'weapp') implementation = trace.kind
        for (const path of trace.locations) if (path && !locations.includes(path)) locations.push(path)
      }
      const files = locations.map(path => path.replace(/:\d+$/, ''))
      const related = replayCases.filter(item => item.source.some(file => files.includes(file)))
      const next = implementation === 'stub' ? 'check-failure-and-fallback'
        : ['untraced', 'excluded', 'unresolved'].includes(implementation) ? 'trace-adapter'
          : gaps ? 'check-build-inputs' : 'exercise-host-and-control'
      entries.push({
        name,
        target,
        claimed,
        implementation,
        ...(trace && { native: trace.kind }),
        locations,
        gaps,
        ...(target === 'h5' && { capabilityKey: h5.capabilityKey }),
        review: review.filter((reason: string) => {
          if (reason.includes('weapp')) return target === 'weapp'
          if (reason.includes('h5') || reason.includes('capability')) return target === 'h5'
          return true
        }),
        replayIds: related.map(item => item.id),
        tests: [...new Set(related.flatMap(item => item.test).filter(file => tracked.has(file)))],
        next
      })
    }
  }
  return { runtimeVerified: false, entries }
}
