import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

import { apiKnowledge, selectTests } from '../src/coverage.ts'
import { coach, qualityTrend } from '../src/feedback.ts'
import { caseDrafts, historyReport } from '../src/history.ts'
import { runnerMatrix } from '../src/runners.ts'
import { triggerCases } from '../src/triggers.ts'

import type { SelectTestsOptions } from '../src/coverage.ts'
import type { brief } from '../src/feedback.ts'

const files = ['packages/taro-runner-utils/src/bundler/miniPlugin.ts', 'packages/taro-h5/src/api/payment/index.ts']

test('draft only locally ranked fixes with source and regression evidence', () => {
  const query = { files: ['packages/taro-runtime/src/dom/element.ts'] }
  const { drafts, gaps, replayIds } = caseDrafts(query)
  assert.equal(drafts.length + gaps.length + replayIds.length, historyReport(query).candidates.length)
  for (const draft of drafts) {
    assert.ok(draft.test.length && draft.source.length)
    assert.match(draft.base, /^[a-f0-9]{40}$/)
    assert.equal(draft.cause, null)
    assert.equal(draft.symptom, null)
    assert.ok(!draft.revision.startsWith('fd7b3569a1'))
  }
  assert.throws(() => caseDrafts({ files: ['../file'] }))
})

test('recommend separate changes for over-selection and missing skills', () => {
  const { suite } = triggerCases()
  const observations = [{ id: 'isolated', skills: ['taro-runner-compatibility'] }]
  const { actions } = coach({ selection: { suite, observations } })
  assert.equal(actions[0].action, 'narrow-trigger')
  assert.ok(actions[1].file?.endsWith('taro-rspack-validation/SKILL.md'))
  assert.equal(actions[1].action, 'add-positive-example')
  assert.ok(actions.slice(2).every(item => item.action === 'collect-selection'))
})

test('brief preserves checks and delivers deferred bodies on the next read in both CLI formats', () => {
  for (const machine of [true, false]) {
    const call = (maxBytes: number, previous?: Parameters<typeof brief>[0]['previous']) => {
      const input = { files, task: 'compiler', maxBytes, previous }
      const output = execFileSync(process.execPath, ['.agents/maintenance/src/report.ts', ...(machine ? ['--json'] : ['brief', '-'])], {
        cwd: new URL('../../../', import.meta.url),
        input: JSON.stringify(machine ? { version: 1, report: 'brief', input } : input),
        stdio: 'pipe'
      })
      assert.ok(output.length <= maxBytes)
      const parsed = JSON.parse(output.toString('utf8'))
      const result: ReturnType<typeof brief> = machine ? parsed.result : parsed
      assert.ok('snapshot' in result)
      return result
    }
    assert.throws(() => call(10))
    const first = call(machine ? 2200 : 3200)
    assert.ok(first.deferred.length && first.steps.every(item => item.check))
    assert.equal(first.snapshot.rules.length, first.steps.filter(item => item.body).length)
    const second = call(15000, first.snapshot)
    assert.deepEqual(second.deferred, [])
    assert.ok(second.steps.every(step => step.reused || step.body))
    assert.equal(first.notes.length + second.notes.length, 3)
    assert.equal(call(15000, second.snapshot).notes.length, 0)
  }
})

test('failed tests are first, with reverse consumers and affected pages retained beyond the limit', () => {
  const testFile = 'packages/taro-h5/__tests__/base/index.test.ts'
  const failure: SelectTestsOptions['failure'] = {
    runner: 'jest',
    data: {
      success: false,
      numTotalTests: 0,
      numFailedTestSuites: 1,
      numFailedTests: 0,
      numPendingTests: 0,
      numPassedTests: 0,
      numTodoTests: 0,
      testResults: [{ name: '/private/' + testFile, status: 'failed', message: 'private', assertionResults: [] }]
    }
  }
  const graph = {
    schemaVersion: '2.0.0',
    pages: [{ id: 'home', routePath: '/home' }],
    components: [{ id: 'card.tsx' }],
    edges: [{ kind: 'componentUsage', from: 'home', to: 'card.tsx', localName: 'Card', rawSpecifier: './card', resolution: 'local' }]
  }
  const result = selectTests({ files, failure, limit: 1, project: { graph, component: 'card.tsx' } })
  assert.equal(result.selected[0].value, testFile)
  assert.ok(result.deferred.some(item => item.reasons.includes('direct')))
  assert.ok(result.deferred.some(item => item.kind === 'page' && item.value === '/home'))
  assert.ok(!JSON.stringify(result).includes('private'))
})

test('API knowledge keeps host availability separate from declarations and stubs', () => {
  const { entries, runtimeVerified } = apiKnowledge({ apis: ['requestPayment'], targets: ['h5', 'weapp', 'alipay'] })
  assert.equal(runtimeVerified, false)
  assert.equal(entries[0].implementation, 'stub')
  assert.deepEqual(entries[0].tests, [])
  assert.deepEqual(entries[0].replayIds, [])
  assert.equal(entries[1].claimed, true)
  assert.equal(entries[2].implementation, 'untraced')
  assert.throws(() => apiKnowledge({ apis: ['requestPayment'], targets: ['unknown'] }))
})

test('compare both revisions even if all runners changed the same way', () => {
  const base = { revision: 'old', fixture: 'demo', mode: 'prod', framework: 'react', target: 'weapp', environment: 'local', check: 'entry', status: 'Verified' }
  const baseline = ['vite', 'webpack5', 'rspack'].map(runner => ({ ...base, runner, outputs: { entry: 'hidden' } }))
  const candidate: (typeof base & { runner: string, outputs?: { entry: string } })[] =
    baseline.map(row => ({ ...row, revision: 'new' }))
  const compare = () => runnerMatrix({ baseline, candidate })
  assert.equal(compare().unchanged, true)
  for (const row of candidate) row.outputs = { entry: 'changed' }
  assert.equal(compare().rows[0].changes.length, 3)
  assert.ok(!JSON.stringify(compare()).includes('hidden'))
  candidate[0].status = 'Failed'
  delete candidate[0].outputs
  assert.equal(compare().regressions, 1)
  Object.assign(baseline[0], { module: 'old-runner' })
  Object.assign(candidate[0], { module: 'new-runner' })
  assert.equal(compare().regressions, 1)
  assert.ok(compare().rows[0].changes.some(row => row.kind === 'different-module'))
  candidate[0].environment = 'other'
  assert.equal(compare().regressions, 0)
  assert.equal(compare().rows.length, 2)
  candidate.push(candidate[0])
  assert.throws(compare)
})

test('monthly quality excludes unknown outcomes and prevents double counting', () => {
  const window = (month: string, pr: number, outcome: string) => ({ month, fixes: [{ pr, targets: { weapp: 'passed' }, outcome }] })
  const windows = [window('2026-01', 1, 'clear'), window('2026-02', 2, 'regression'), window('2026-03', 3, 'unknown')]
  const { periods } = qualityTrend({ windows })
  assert.equal(periods[1].change?.regressionRate, 1)
  assert.equal(periods[2].change?.regressionRate, null)
  assert.equal(periods[2].observedRate, 0)
  assert.throws(() => qualityTrend({ windows: windows.toReversed() }))
  assert.throws(() => qualityTrend({ windows: [...windows, window('2026-04', 1, 'clear')] }))
})

test('failure detail limits never hide another failed suite from required checks', () => {
  const tests = ['packages/taro-runtime/tests/class.spec.ts', 'packages/taro-runtime/tests/dom.spec.ts']
  const failure: SelectTestsOptions['failure'] = {
    runner: 'jest',
    data: {
      success: false,
      numTotalTests: 3,
      numPassedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      numFailedTests: 3,
      numFailedTestSuites: 2,
      testResults: tests.map((name, i) => ({
        name, status: 'failed', assertionResults: i ? [] : Array(3).fill({ status: 'failed' })
      }))
    }
  }
  const files = ['packages/taro-runtime/src/dom/class-list.ts', ...Array.from({ length: 49 }, (_, i) => `docs/${i}.md`)]
  const result = selectTests({ files, failure, limit: 1 })
  assert.equal(result.selected[0].value, tests[0])
  assert.ok(result.requiredGaps.some(row => row.value === tests[1] && row.reasons.includes('failed-suite')))
  assert.throws(() => selectTests({ files: [...files, 'other.md'], failure }), /1–50 relative file paths/)
})
