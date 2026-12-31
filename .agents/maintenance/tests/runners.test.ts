import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runnerMatrix, runnerReport } from '../src/runners.ts'

const context = {
  fixture: 'tests/__tests__/fixtures/react',
  revision: '76f6ae2d41',
  target: 'weapp',
  framework: 'react',
  mode: 'production',
  environment: 'Node 24.15.0 macOS arm64',
  check: 'entry points'
}
const runs = ['webpack5', 'vite', 'rspack'].map(runner => ({
  ...context, runner, status: 'Verified', outputs: { pages: ['pages/index/index'], script: true }
}))

test('group comparable output values without returning the values themselves', () => {
  const [baseline] = runnerReport({ runs })
  assert.equal(baseline.result, 'matched')
  assert.equal(baseline.complete, true)
  const [changed] = runnerReport({ runs: [runs[0], { ...runs[1], outputs: { pages: ['private path'] } }, runs[2]] })
  assert.equal(changed.result, 'different-output')
  assert.equal(changed.complete, false)
  assert.deepEqual(changed.missing, [{ runner: 'vite', field: 'script' }])
  assert.deepEqual(changed.differences, [{ field: 'pages', groups: [['webpack5', 'rspack'], ['vite']] }])
  assert.ok(!JSON.stringify(changed).includes('private path'))
})

test('reject duplicate, unknown or incomparable runner cases and invalid observations', () => {
  for (const key of Object.keys(context)) {
    assert.throws(() => runnerReport({ runs: [runs[0], { ...runs[1], [key]: 'other' }] }), new RegExp(key))
  }
  for (const bad of [{ runner: 'other' }, { status: 'PASS' }, { status: 'Failed' }, { outputs: [] }, { outputs: { a: null } }]) {
    assert.throws(() => runnerReport({ runs: [{ ...runs[0], ...bad }] }))
  }
  assert.throws(() => runnerReport({ runs: [runs[0], runs[0]] }))
  assert.throws(() => runnerReport({ runs: [] }))
  assert.throws(() => runnerReport({ runs, log: '' }))
})

test('an absent value, restriction or setup blocker cannot establish a match', () => {
  for (const item of [{ status: 'Rejected' }, { status: 'Blocked' }, { status: 'Verified', outputs: { script: true } }]) {
    const [result] = runnerReport({ runs: [runs[0], runs[1], { ...context, runner: 'rspack', ...item }] })
    assert.equal(result.result, 'inconclusive')
    assert.deepEqual(result.differences, [])
  }
})

test('compare-mini keeps target and framework boundaries, skips, failures and absent cells separate', () => {
  const log = [
    'PASS weapp react webpack5',
    'SKIP weapp react vite missing @vitejs/plugin-react',
    'PASS weapp react rspack',
    'PASS weapp vue3 webpack5',
    'FAIL weapp vue3 rspack private path',
    'PASS qq react vite'
  ].join('\r\n')
  const input = { log, revision: context.revision, environment: context.environment }
  const results = runnerReport(input)
  assert.deepEqual(results.map(item => [item.target, item.framework, item.result]), [
    ['weapp', 'react', 'inconclusive'], ['weapp', 'vue3', 'different-status'], ['qq', 'react', 'inconclusive']
  ])
  assert.equal(results[0].statuses.vite, 'Blocked')
  assert.equal(results[1].statuses.vite, 'Open')
  assert.ok(!JSON.stringify(results).includes('private path'))
  assert.throws(() => runnerReport({ ...input, log: log + '\nPASS qq react vite' }), /Repeated/)
  assert.throws(() => runnerReport({ ...input, revision: '' }), /SHA/)
})

test('colored and indented LOADED lines preserve module changes across passing builds', () => {
  const passes = runs.map(({ runner }) => 'PASS weapp react ' + runner).join('\n')
  const { revision, environment } = context
  const baseline = { revision, environment, log: '\x1b[32mLOADED weapp react vite custom\x1b[0m\n' + passes }
  const candidate = { revision: 'b123456', environment, log: '  LOADED weapp react vite custom  \n' + passes }
  assert.equal(runnerMatrix({ baseline, candidate }).unchanged, true)
  candidate.log = candidate.log.replace('custom', '@tarojs/vite-runner')
  const result = runnerMatrix({ baseline, candidate })
  assert.equal(result.unchanged, false)
  assert.deepEqual(result.rows[0].changes, [{ runner: 'vite', kind: 'different-module' }])
})

test('a loaded runner needs a result for the same target, framework and compiler', () => {
  const log = runs.map(({ runner }) => 'PASS weapp react ' + runner).join('\n')
  const baseline = { revision: context.revision, environment: context.environment, log }
  const candidate = { ...baseline, revision: 'b123456' }
  assert.equal(runnerMatrix({ baseline, candidate }).unchanged, true)
  candidate.log += '\nLOADED weapp vue3 vite @tarojs/vite-runner'
  assert.throws(() => runnerMatrix({ baseline, candidate }), /Missing comparison result/)
  candidate.log += '\nFAIL weapp vue3 vite'
  assert.equal(runnerReport(candidate)[1].statuses.vite, 'Failed')
})

test('require named observations for custom checks but accept all six verified build log cells', () => {
  const blank = runs.map(run => ({ ...run, outputs: {} }))
  assert.equal(runnerReport({ runs: blank })[0].result, 'inconclusive')
  const log = ['react', 'vue3'].flatMap(framework =>
    runs.map(({ runner }) => 'PASS weapp ' + framework + ' ' + runner)).join('\n')
  const results = runnerReport({ log, revision: context.revision, environment: context.environment })
  assert.deepEqual(results.map(item => item.result), ['matched', 'matched'])
})
