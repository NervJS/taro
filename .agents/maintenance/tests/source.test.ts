import assert from 'node:assert/strict'
import { test } from 'node:test'

import { selectTests } from '../src/coverage.ts'
import { delta } from '../src/delta.ts'
import { failures, symbols } from '../src/source.ts'

const payment = 'packages/taro-h5/src/api/payment/index.ts'
const utils = 'packages/taro-h5/src/utils/index.ts'
const testFile = 'packages/taro-h5/__tests__/base/index.test.ts'

test('incremental context retains only applicable fingerprints and reports changed scope', () => {
  const first = delta({ task: 'api', files: [payment, payment] })
  assert.deepEqual(first.added, [payment])
  assert.ok(first.rules.length && first.notes.length)
  const previous = first.snapshot
  const again = delta({ task: 'api', files: [payment], previous })
  assert.deepEqual(again.rules, [])
  assert.deepEqual(again.notes, [])
  assert.deepEqual(again.changed, [])
  const next = delta({ files: [payment, utils, 'README.md'], previous })
  assert.deepEqual(next.unverified, ['README.md'])
  assert.ok(next.matched.some(item => item.paths.includes(utils)))
  previous.files[0].id = '0'.repeat(64)
  previous.notes[0] = '0'.repeat(64)
  const modified = delta({ files: [payment], previous })
  assert.deepEqual(modified.changed, [payment])
  assert.ok(modified.notes.length)
  const empty = delta({ files: [], previous })
  assert.deepEqual(empty.removed, [payment])
  assert.deepEqual(empty.snapshot, { files: [], rules: [], notes: [] })
  assert.throws(() => delta({ files: ['../other'] }))
})

test('resolve actual TS imports to definitions and report downstream package consumers', () => {
  const query = { files: [payment, utils], symbol: 'temporarilyNotSupport' }
  const graph = symbols(query)
  const call = graph.references.find(ref => ref.file === payment && ref.line > 1)
  assert.ok(call?.definition)
  assert.equal(call.definition.file, utils)
  assert.ok(call.definition.line > 0)
  assert.ok(graph.directConsumers.includes('@tarojs/plugin-platform-h5'))
  const limited = symbols({ ...query, limit: 1 })
  assert.ok(limited.truncated)
  assert.equal(limited.references.length, 1)
  assert.equal(limited.total, graph.total)
  assert.throws(() => symbols({ ...query, files: ['../outside.ts'] }))
  assert.throws(() => symbols({ ...query, files: ['packages/not-a-package/secrets.ts'] }))
  assert.throws(() => symbols({ ...query, symbol: '.*' }))
})

test('keep unresolved references when their definition is outside the supplied files', () => {
  const query = { files: [payment], symbol: 'temporarilyNotSupport' }
  const call = symbols(query).references.find(ref => ref.line > 1)
  assert.ok(call)
  assert.equal(call.definition, null)
  assert.throws(() => symbols({ ...query, at: call }), /No local declaration/)
})

test('map assertion and suite failures to tracked stack frames without disclosing paths or messages', () => {
  const data = {
    success: false,
    numTotalTests: 1,
    numFailedTestSuites: 2,
    numFailedTests: 1,
    numPendingTests: 0,
    numPassedTests: 0,
    numTodoTests: 0,
    testResults: [{
      name: '/private/checkout/' + testFile,
      status: 'failed',
      assertionResults: [{
        status: 'failed',
        failureMessages: ['AssertionError: private\n at /private/unknown.ts:8:2\n at pay (/private/checkout/' + payment + ':4:11)']
      }]
    }, { status: 'failed', message: 'private setup', assertionResults: [] }]
  }
  for (const runner of ['vitest', 'jest'] as const) {
    const result = failures({ runner, data, exitCode: 1 })
    assert.deepEqual(result.failures[0].location, { file: payment, line: 4, column: 11 })
    assert.equal(result.failures[0].testFile, testFile)
    assert.equal(result.failures[1].location, null)
    assert.ok(!JSON.stringify(result).includes('private'))
  }
})

test('Rust failures use frames from their own suite and retain summary line pointers', () => {
  const file = 'crates/native_binding/src/lib.rs'
  const summary = 'test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out'
  const data = ['panic at ' + file + ':5:9', summary, 'private', summary].join('\n')
  const result = failures({ runner: 'rust', data, exitCode: 101 })
  assert.deepEqual(result.failures[0].location, { file, line: 5, column: 9 })
  assert.equal(result.failures[1].location, null)
  assert.ok('line' in result.failures[1])
  assert.equal(result.failures[1].line, 4)
})

test('checkout directories named tests or packages do not mask tracked suite and stack paths', () => {
  const data = {
    success: false,
    numTotalTests: 0,
    numFailedTestSuites: 2,
    numFailedTests: 0,
    numPendingTests: 0,
    numPassedTests: 0,
    numTodoTests: 0,
    testResults: [
      {
        name: '/private/tests/checkout/' + testFile,
        status: 'failed',
        assertionResults: [],
        message: ('at pay (C:/work/packages/checkout/' + payment + ':4:11)').replaceAll('/', '\\')
      },
      { name: '/private/tests/checkout/other' + testFile, status: 'failed', assertionResults: [], message: 'private' }
    ]
  }
  const failure = { runner: 'jest' as const, data }
  const result = failures(failure)
  assert.deepEqual(result.failedFiles, [testFile])
  assert.deepEqual(result.failures[0].location, { file: payment, line: 4, column: 11 })
  assert.equal(result.failures[1].testFile, undefined)
  assert.ok(!JSON.stringify(result).includes('private'))
  const selection = selectTests({ files: [utils], failure, limit: 1 })
  assert.equal(selection.selected[0].value, testFile)
  assert.ok(selection.selected[0].reasons.includes('failed-suite'))
})

test('recover tracked JS suites from the stack without replacing the first diagnostic frame', () => {
  const other = 'packages/taro-runtime/tests/class.spec.ts'
  const data = {
    success: false,
    numTotalTests: 1,
    numFailedTestSuites: 4,
    numFailedTests: 1,
    numPendingTests: 0,
    numPassedTests: 0,
    numTodoTests: 0,
    testResults: [
      {
        name: 'redacted',
        status: 'failed',
        assertionResults: [{
          status: 'failed',
          failureMessages: ['at pay (/private/' + payment + ':4:11)\n at /private/' + testFile + ':8:2']
        }]
      },
      { name: payment, status: 'failed', message: 'at /private/' + other + ':2:3', assertionResults: [] },
      { status: 'failed', message: 'at /private/' + testFile + ':3:4', assertionResults: [] },
      { name: utils, status: 'failed', message: 'at /private/packages/unknown.test.ts:1', assertionResults: [] }
    ]
  }
  for (const runner of ['jest', 'vitest'] as const) {
    const result = failures({ runner, data, limit: 4 })
    assert.deepEqual(result.failures[0].location, { file: payment, line: 4, column: 11 })
    assert.deepEqual(result.failures.map(row => row.testFile), [testFile, other, testFile, undefined])
    assert.deepEqual(result.failedFiles, [testFile, other])
    assert.equal(result.unresolvedFailures, 1)
    const selection = selectTests({ files: ['README.md'], failure: { runner, data, limit: 1 }, limit: 1 })
    assert.equal(selection.selected[0].value, testFile)
    assert.ok(selection.selected[0].reasons.includes('failed-suite'))
    assert.ok(selection.requiredGaps.some(row => row.value === other && row.reasons.includes('failed-suite')))
    assert.equal(selection.unresolvedFailures, 1)
  }
})

test('unresolved failure counts include omitted assertions, suite errors and Rust suites', () => {
  const data = {
    success: false,
    numTotalTests: 22,
    numFailedTestSuites: 3,
    numFailedTests: 22,
    numPendingTests: 0,
    numPassedTests: 0,
    numTodoTests: 0,
    testResults: [
      { name: testFile, status: 'failed', assertionResults: Array(20).fill({ status: 'failed' }) },
      {
        name: '/private/unknown.ts',
        status: 'failed',
        assertionResults: [
          { status: 'failed', failureMessages: ['private'] },
          { status: 'failed', failureMessages: [payment + ':4:1'] }
        ]
      },
      { status: 'failed', message: 'private', assertionResults: [] }
    ]
  }
  const summary = 'test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out'
  const rust = ['crates/native_binding/src/lib.rs:1', summary, 'private', summary, 'private', summary].join('\n')
  for (const input of [{ runner: 'vitest', data }, { runner: 'rust', data: rust }] as const) {
    for (const limit of [1, 20]) {
      const failure = { ...input, limit }
      const result = failures(failure)
      assert.equal(result.failures.length, Math.min(limit, input.runner === 'rust' ? 3 : 23))
      assert.equal(result.unresolvedFailures, 2)
      assert.ok(!JSON.stringify(result).includes('private'))
      assert.equal(selectTests({ files: ['README.md'], failure }).unresolvedFailures, 2)
    }
  }
})

test('shorthand properties refer to their value declaration', () => {
  const file = '.agents/maintenance/src/source.ts'
  const { references } = symbols({ files: [file], symbol: 'symbol' })
  const shorthand = references.at(-1)
  assert.ok(shorthand?.definition)
  assert.ok(shorthand.definition.line < shorthand.line)
  const focused = symbols({ files: [file], symbol: 'symbol', at: shorthand })
  assert.ok(focused.excerpt)
  assert.equal(focused.excerpt.line, shorthand.definition.line)
})
