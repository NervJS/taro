import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { budgetReport, diagnose } from '../src/diagnose.ts'

function example () {
  const doc = readFileSync(new URL('../docs/diagnose.md', import.meta.url), 'utf8')
  return JSON.parse(doc.split('```json\n')[1].split('```')[0])
}

test('triage the earliest specific signal without copying log input or treating exit codes as causes', () => {
  const raw = [
    'SKIP weapp vue3 vite missing @vitejs/plugin-vue',
    'WARN Cannot find module @vitejs/plugin-react',
    '\u001b[31mError: Cannot find module "../dist/index.mini.js"\u001b[0m private-marker',
    'AssertionError: private-marker',
    'ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL'
  ].join('\r\n')
  const result = diagnose(raw)
  assert.equal(result.status, 'candidate')
  assert.equal(result.category, 'compiled-output')
  assert.equal(result.line, 3)
  assert.ok(!JSON.stringify(result).includes('private-marker'))
  for (const text of ['', 'Process completed with exit code 137', 'ELIFECYCLE Command failed', 'PASS suite']) {
    assert.equal(diagnose(text).status, 'unknown')
  }
  assert.throws(() => diagnose({ log: raw }))
})

test('distinguish Taro prerequisites, resource limits, compiler diagnostics and test failures', () => {
  for (const [text, category] of [
    ['ERR_PNPM_OUTDATED_LOCKFILE', 'lockfile'],
    ['ERR_PNPM_UNSUPPORTED_ENGINE', 'toolchain'],
    ['Failed to load native binding', 'binding'],
    ['Error: Cannot find module @tarojs/binding-darwin-arm64', 'binding'],
    ['ENOENT: open C:\\repo\\dist\\index.js', 'compiled-output'],
    ['ENOENT: open swc_plugin_define_config.wasm', 'wasm'],
    ['Failed to resolve import "@vitejs/plugin-vue-jsx"', 'vite-peer'],
    ['Cannot find package "some-peer" from "../dist/index.js"', 'resolution'],
    ['Cannot find module "dist/index.js"', 'compiled-output'],
    ['FATAL ERROR: JavaScript heap out of memory', 'memory'],
    ['ENOSPC: no space left on device', 'disk'],
    ['ENOSPC: System limit for number of file watchers reached', 'watchers'],
    ['error TS2345: Argument of type', 'typescript'],
    ['error[E0308]: mismatched types', 'rust'],
    ['Snapshot name: render page', 'snapshot'],
    ['AssertionError: expected true', 'assertion'],
    ['Test timed out in 10000ms.', 'timeout']
  ]) assert.equal(diagnose(text).category, category)
})

test('use the documented input to compare time, peak RSS and emitted bytes independently', () => {
  const result = budgetReport(example())
  assert.equal(result.result, 'possible regression')
  assert.deepEqual(result.metrics.map(item => item.result), ['possible regression', 'inconclusive', 'within budget'])
  assert.equal(result.metrics[0].before?.median, 101)
  assert.equal(result.metrics[0].after?.median, 121)
})

test('failed builds take precedence and incomplete metrics do not discard inconvenient samples', () => {
  const input = example()
  input.candidate.samples.push({ status: 'failed' })
  delete input.baseline.samples[0].peakRssBytes
  const result = budgetReport(input)
  assert.equal(result.result, 'failed build')
  assert.deepEqual(result.failed, { baseline: 0, candidate: 1 })
  assert.deepEqual(result.metrics.map(item => item.result), ['possible regression', 'missing', 'within budget'])
  input.candidate.samples = input.candidate.samples.slice(0, 2)
  assert.equal(budgetReport(input).result, 'inconclusive')
  input.candidate.samples = []
  assert.ok(budgetReport(input).metrics.every(item => item.result === 'missing'))
})

test('reject invalid budgets, measurements and mismatched contexts even with missing metrics', () => {
  const input = example()
  for (const [key, value] of [['revision', 'base'], ['environment', 'cold'], ['workload', 'Vue'], ['samples', null]] as const) {
    assert.throws(() => budgetReport({ ...input, candidate: { ...input.candidate, [key]: value } }))
  }
  input.baseline.samples = []
  assert.throws(() => budgetReport({ ...input, thresholdPercent: { buildMs: 10 } }))
  input.candidate.samples = [{ status: 'verified', peakRssBytes: -100 }]
  assert.throws(() => budgetReport(input), /Invalid peakRssBytes/)
  input.candidate.samples = [{ status: 'unverified' }]
  assert.throws(() => budgetReport(input), /verified or failed/)
})

test('all budgets must pass and a zero baseline remains inconclusive', () => {
  const input = example()
  for (const row of input.candidate.samples) {
    row.peakRssBytes = 45000000
    row.buildMs = 95
  }
  assert.equal(budgetReport(input).result, 'within budget')
  for (const row of input.baseline.samples) row.outputBytes = 0
  assert.equal(budgetReport(input).result, 'inconclusive')
})
