import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { testSummary } from '../src/results.ts'

const pass = {
  success: true,
  numTotalTests: 3,
  numPassedTests: 1,
  numFailedTests: 0,
  numFailedTestSuites: 0,
  numPendingTests: 1,
  numTodoTests: 1,
  testResults: [{ status: 'passed', assertionResults: [{ status: 'passed' }, { status: 'skipped' }, { status: 'todo' }] }]
}

test('count assertions separately from suite errors and require completion evidence', () => {
  for (const runner of ['jest', 'vitest'] as const) {
    const summary = testSummary({ runner, data: pass, exitCode: 0 })
    assert.equal(summary.status, 'passed')
    assert.equal(summary.skipped, 2)
    assert.equal(testSummary({ runner, data: pass }).status, 'inconclusive')
    assert.equal(testSummary({ runner, data: pass, exitCode: 1 }).status, 'failed')
    for (const change of [{ wasInterrupted: true }, { numTotalTests: 4 }, { testResults: [] }]) {
      assert.equal(testSummary({ runner, data: { ...pass, ...change }, exitCode: 0 }).status, 'inconclusive')
    }
    const data = { ...pass, numFailedTestSuites: 1, testResults: [{ status: 'failed', message: 'private', assertionResults: [] }] }
    const failed = testSummary({ runner, data, exitCode: 1 })
    assert.equal(failed.status, 'failed')
    assert.equal(failed.failed, 0)
    assert.deepEqual(failed.failures, [{ suite: 0, category: 'suite' }])
  }
})

test('skipped suites cannot contribute passed assertions', () => {
  for (const runner of ['jest', 'vitest'] as const) {
    const data = { ...pass, testResults: [{ ...pass.testResults[0], status: 'skipped' }] }
    assert.equal(testSummary({ runner, data, exitCode: 0 }).status, 'inconclusive')
    assert.equal(testSummary({ runner, data, exitCode: 1 }).status, 'failed')
    data.testResults = [
      { status: 'passed', assertionResults: [{ status: 'passed' }] },
      { status: 'skipped', assertionResults: [{ status: 'skipped' }, { status: 'todo' }] }
    ]
    assert.equal(testSummary({ runner, data, exitCode: 0 }).status, 'passed')
  }
})

test('Jest suite counts must match the file results even when all assertions are present', () => {
  const suites = { numTotalTestSuites: 1, numPassedTestSuites: 1, numPendingTestSuites: 0 }
  const status = (change: object, runner: 'jest' | 'vitest' = 'jest') => testSummary({ runner, data: { ...pass, ...suites, ...change }, exitCode: 0 }).status
  assert.equal(status({}), 'passed')
  assert.equal(status({ numTotalTestSuites: 2 }), 'inconclusive')
  assert.equal(status({ numTotalTestSuites: 2, numPassedTestSuites: 2 }), 'inconclusive')
  assert.equal(status({ numPassedTestSuites: 0 }), 'inconclusive')
  assert.equal(status({ numPendingTestSuites: 1 }), 'inconclusive')
  assert.equal(status({
    numPassedTestSuites: 0,
    numPendingTestSuites: 1,
    testResults: [{ ...pass.testResults[0], status: 'skipped' }]
  }), 'inconclusive')
  assert.equal(status({ numTotalTestSuites: 2, numFailedTestSuites: 1 }), 'failed')
  assert.equal(status({ numTotalTestSuites: 2, numPassedTestSuites: 2 }, 'vitest'), 'passed')
})

test('Jest counts focused suites as passed and recognizes legacy skipped files', () => {
  for (const status of ['skipped', 'passed']) {
    const data = {
      ...pass,
      numTotalTestSuites: 2,
      numPassedTestSuites: 1,
      numPendingTestSuites: 1,
      testResults: [
        { status: 'focused', assertionResults: [{ status: 'passed' }, { status: 'todo' }] },
        { status, assertionResults: [{ status: 'pending' }] }
      ]
    }
    assert.equal(testSummary({ runner: 'jest', data, exitCode: 0 }).status, 'passed')
  }
})

test('cap failure details and omit untrusted names and stack traces', () => {
  const failed = { status: 'failed', fullName: 'private', failureMessages: ['AssertionError: private'] }
  const data = {
    ...pass,
    success: false,
    numFailedTests: 2,
    numFailedTestSuites: 1,
    testResults: [{ name: '/private', status: 'failed', assertionResults: [failed, failed] }]
  }
  const result = testSummary({ runner: 'vitest', data, exitCode: 1, limit: 1 })
  assert.equal(result.failed, 2)
  assert.deepEqual(result.failures, [{ suite: 0, index: 0, category: 'assertion' }])
  assert.ok(!JSON.stringify(result).includes('private'))
  assert.throws(() => testSummary({ runner: 'jest', data, limit: 0 }))
  assert.throws(() => testSummary({ runner: 'jest', data: { ...data, numFailedTests: -1 } }))
})

test('reject malformed suites and assertion messages before locating failures', () => {
  for (const suite of [null, {}, { assertionResults: [null] }, { assertionResults: [{ failureMessages: [42] }] }]) {
    const data = { ...pass, testResults: [suite] }
    assert.throws(() => testSummary({ runner: 'jest', data }), /Expected test assertions/)
  }
})

test('Rust suite summaries retain skipped and filtered counts and flag incomplete or failed runs', () => {
  const ok = 'test result: ok. 2 passed; 0 failed; 1 ignored; 0 measured; 3 filtered out; finished in 0.00s'
  const failed = 'test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out'
  const summary = (data: string, exitCode = 0) => testSummary({ runner: 'rust', data, exitCode })
  assert.equal(summary(ok).status, 'passed')
  assert.equal(summary(ok, 101).status, 'failed')
  assert.equal(summary('running 2 tests').status, 'inconclusive')
  assert.equal(summary(ok + '\nrunning 1 test').status, 'inconclusive')
  assert.equal(summary('running 4 tests\n' + ok).status, 'inconclusive')
  assert.equal(summary(ok.replace('2 passed', '0 passed')).status, 'inconclusive')
  assert.throws(() => summary('test result: ok.'))
  const mixed = summary([ok, 'private detail', failed].join('\r\n'), 101)
  assert.deepEqual(mixed, {
    runner: 'rust',
    status: 'failed',
    passed: 2,
    failed: 1,
    skipped: 1,
    filtered: 3,
    failedSuites: 1,
    failures: [{ line: 3, category: 'suite' }]
  })
})

test('only Jest accepts focused suites with consistent completed assertions', () => {
  // Jest 29.7.0 --json --runInBand with one passing test and one test.skip, stripped of timings and absolute paths.
  const data = JSON.parse(readFileSync(new URL('./fixtures/jest-29-focused.json', import.meta.url), 'utf8'))
  assert.equal(data.testResults[0].status, 'focused')
  const result = testSummary({ runner: 'jest', data, exitCode: 0 })
  assert.deepEqual([result.status, result.passed, result.skipped], ['passed', 1, 1])
  assert.equal(testSummary({ runner: 'vitest', data, exitCode: 0 }).status, 'inconclusive')
  assert.equal(testSummary({ runner: 'jest', data: { ...data, wasInterrupted: true }, exitCode: 0 }).status, 'inconclusive')
  assert.equal(testSummary({ runner: 'jest', data: { ...data, numPendingTests: 0 }, exitCode: 0 }).status, 'inconclusive')
})
