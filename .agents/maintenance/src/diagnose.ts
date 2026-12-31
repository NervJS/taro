import assert from 'node:assert/strict'
import { stripVTControlCharacters } from 'node:util'

import { performanceReport } from './checks.ts'

import type { Measurements } from './checks.ts'

type Signal = [category: string, pattern: RegExp, check: string]
const signals: Signal[] = [
  ['lockfile', /ERR_PNPM_(?:OUTDATED_LOCKFILE|FROZEN_LOCKFILE_WITH_OUTDATED_LOCKFILE|LOCKFILE_CONFIG_MISMATCH)/i,
    'Compare workspace manifests with the lockfile using the repository pnpm version.'],
  ['toolchain', /ERR_PNPM_UNSUPPORTED_ENGINE|Unsupported environment.*(?:Node|pnpm)/i,
    'Compare the Node and pnpm versions with the root package.json.'],
  ['memory', /heap out of memory|allocation failed.*heap limit|OOMKilled/i,
    'Check peak RSS and worker count on a local run of the failing workload.'],
  ['disk', /ENOSPC.*no space left on device/i,
    'Inspect available space and inode counts for the output and cache directories.'],
  ['watchers', /ENOSPC.*file watchers|EMFILE.*too many open files/i,
    'Check watcher cleanup across repeated local builds and inspect the open file count.'],
  ['binding', /failed to load native binding|ERR_DLOPEN_FAILED/i,
    'Check the host architecture, native package and local binding with the artifacts report.'],
  ['typescript', /\bTS\d{4,5}:/i,
    'Inspect the first compiler diagnostic with the same tsconfig and resolved declarations.'],
  ['rust', /error\[E\d{4}\]/,
    'Identify the affected crate and reproduce its first compiler diagnostic locally.'],
  ['snapshot', /Snapshot (?:name:|.*mismatched)|toMatch(?:Inline)?Snapshot\(\)/i,
    'Compare the expected and emitted values and check the fixture before updating snapshots.'],
  ['assertion', /AssertionError\b|expect\(received\)\.(?:not\.)?to[A-Z]/,
    'Run the focused case and a working control, checking the actual runner and target.'],
  ['timeout', /(?:test|hook) timed out|exceeded timeout of \d+|exceeded the maximum execution time/i,
    'Check the last completed build step, asynchronous callbacks and watcher cleanup.']
]

// Refine resolution failures only when the same line identifies an input.
const resolution: Signal[] = [
  ['wasm', /\.wasm\b/i, 'Compare installed SWC plugins with local builds and backups in the artifacts report.'],
  ['binding', /\.node\b|@tarojs\/binding\b/i, 'Check the binding loader and host platform package.'],
  ['vite-peer', /@vitejs\/plugin-(?:react|vue)\b/i, 'Check missingVitePeers in the artifacts report for the framework.'],
  ['compiled-output', /\bdist[\\/]/i, 'Identify the producer, inspect artifacts and rebuild its local prerequisites.'],
  ['resolution', /./, 'Check dependency declarations and resolution from the importing package.']
]

function assertLog (log: unknown): asserts log is string {
  assert.equal(typeof log, 'string', 'Supply a redacted text log')
}

export function diagnose (log: unknown) {
  assertLog(log)
  const lines = stripVTControlCharacters(log).split(/\r\n?|\n/)
  for (const [index, line] of lines.entries()) {
    if (/^\s*(?:SKIP|WARN(?:ING)?|Run |\$ |##\[command\])/i.test(line)) continue
    const missing = /cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|ENOENT|failed to resolve import|can't resolve/i.exec(line)
    const target = missing ? line.slice(missing.index).split(/ (?:from|imported by) /i, 1)[0] : line
    const match = (missing ? resolution : signals).find(([, pattern]) => pattern.test(target))
    if (match) {
      const [category, , check] = match
      return { status: 'candidate', category, line: index + 1, check }
    }
  }
  return { status: 'unknown', check: 'Inspect the first failing step and its preceding diagnostics in the original log.' }
}

const units = [['buildMs', 'ms'], ['peakRssBytes', 'bytes'], ['outputBytes', 'bytes']] as const
type Metric = typeof units[number][0]
type BuildSample = { status: 'verified' | 'failed' } & Partial<Record<Metric, number>>
type BuildRun = Measurements<BuildSample>

const text = (value: unknown) => typeof value === 'string' && value.trim()
function measurements ({ samples }: BuildRun) {
  assert.ok(Array.isArray(samples), 'Supply an array of build samples')
  for (const sample of samples) {
    assert.ok(['verified', 'failed'].includes(sample?.status), 'Expected a verified or failed build')
    for (const [key] of units) {
      if (!Object.hasOwn(sample, key)) continue
      const value = sample[key]
      assert.ok(typeof value === 'number' && Number.isFinite(value) && value >= 0, 'Invalid ' + key)
    }
  }
  return samples.filter(sample => sample.status === 'verified')
}

export function budgetReport ({ baseline, candidate, thresholdPercent }: {
  baseline: BuildRun
  candidate: BuildRun
  thresholdPercent: Record<Metric, number>
}) {
  for (const key of ['workload', 'environment'] as const) {
    assert.ok(text(baseline?.[key]) && baseline[key] === candidate?.[key], 'Missing or different ' + key)
  }
  assert.ok(text(baseline.revision) && text(candidate.revision) &&
    baseline.revision.trim() !== candidate.revision.trim(), 'Compare distinct revisions')
  const before = measurements(baseline)
  const after = measurements(candidate)
  const failed = { baseline: baseline.samples.length - before.length, candidate: candidate.samples.length - after.length }
  const metrics = units.map(([metric, unit]) => {
    const threshold = thresholdPercent?.[metric]
    assert.ok(Number.isFinite(threshold) && threshold >= 0, 'Expected a percentage budget for ' + metric)
    const left = before.map(row => row[metric]).filter((value): value is number => value !== undefined)
    const right = after.map(row => row[metric]).filter((value): value is number => value !== undefined)
    const counts = { baseline: left.length, candidate: right.length }
    if (!left.length || !right.length || left.length !== before.length || right.length !== after.length) {
      return { metric, unit, counts, result: 'missing' }
    }
    if (Math.min(left.length, right.length) < 3) return { metric, unit, counts, result: 'inconclusive' }
    const comparison = performanceReport({
      thresholdPercent: threshold,
      baseline: { ...baseline, metric, unit, samples: left },
      candidate: { ...candidate, metric, unit, samples: right }
    })
    const { result, deltaPercent, before: base, after: head } = comparison
    return { metric, unit, result, thresholdPercent: threshold, deltaPercent, before: base, after: head }
  })
  const results = metrics.map(item => item.result)
  let result = results.every(item => item === 'within budget') ? 'within budget' : 'inconclusive'
  if (results.includes('possible regression')) result = 'possible regression'
  if (failed.baseline || failed.candidate) result = 'failed build'
  return { workload: baseline.workload, environment: baseline.environment, result, failed, metrics }
}
