import assert from 'node:assert/strict'
import { stripVTControlCharacters } from 'node:util'

import { diagnose } from './diagnose.ts'

export type TestRun = { runner: 'jest' | 'vitest' | 'rust', data: unknown, exitCode?: number, limit?: number }

type Assertion = { status?: string | null, failureMessages?: string[] | null }
type Suite = {
  name?: unknown
  message?: string | null
  status?: string | null
  assertionResults: Assertion[]
}

function record (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isAssertion (item: unknown): item is Assertion {
  if (!record(item) || (item.status != null && typeof item.status !== 'string')) return false
  const messages = item.failureMessages
  return messages == null || (Array.isArray(messages) && messages.every(message => typeof message === 'string'))
}

function isSuite (file: unknown): file is Suite {
  return record(file) && (file.message == null || typeof file.message === 'string') &&
    (file.status == null || typeof file.status === 'string') &&
    Array.isArray(file.assertionResults) && file.assertionResults.every(isAssertion)
}

function count (number: unknown) {
  assert.ok(typeof number === 'number' && Number.isSafeInteger(number) && number >= 0, 'Invalid test count')
  return number
}

// Point back to the supplied report by array index, never echo test names, paths or logs.
function javascript (runner: 'jest' | 'vitest', data: unknown, limit: number) {
  assert.ok(record(data) && Array.isArray(data.testResults) && typeof data.success === 'boolean', 'Expected Jest or Vitest JSON')
  const suites: unknown[] = data.testResults
  assert.ok(suites.every(isSuite), 'Expected test assertions')
  const passed = count(data.numPassedTests)
  const failed = count(data.numFailedTests)
  const skipped = count(data.numPendingTests) + count(data.numTodoTests)
  const failedSuites = count(data.numFailedTestSuites)
  const failures: { suite: number, index?: number, category: string }[] = []
  let passedCases = 0
  let skippedCases = 0
  let passedSuites = 0
  let pendingSuites = 0
  let incomplete = false
  let failedCases = 0
  let suiteError = false
  for (const [suite, file] of suites.entries()) {
    if (!['passed', 'failed', 'skipped'].includes(file.status ?? '') && !(runner === 'jest' && file.status === 'focused')) incomplete = true
    if (file.status === 'skipped' && file.assertionResults.some(item => item.status === 'passed')) incomplete = true
    if (runner === 'jest') {
      // Jest 27 reports an entirely pending file as passed. Newer versions mark it skipped.
      const legacySkipped = file.status === 'passed' && file.assertionResults.length > 0 &&
        file.assertionResults.every(item => item.status === 'pending')
      if (file.status === 'skipped' || legacySkipped) pendingSuites++
      else if (file.status === 'passed' || file.status === 'focused') passedSuites++
    }
    const before = failedCases
    for (const [index, item] of file.assertionResults.entries()) {
      if (item.status === 'passed') passedCases++
      else if (['skipped', 'todo', 'disabled'].includes(item.status ?? '') || (runner === 'jest' && item.status === 'pending')) skippedCases++
      else if (item.status !== 'failed') incomplete = true
      if (item.status !== 'failed') continue
      failedCases++
      if (failures.length < limit) {
        const reason = diagnose((item.failureMessages ?? []).join('\n'))
        failures.push({ suite, index, category: reason.category ?? 'unknown' })
      }
    }
    if (file.status === 'failed' && failedCases === before) {
      suiteError = true
      if (failures.length < limit) failures.push({ suite, category: diagnose(file.message ?? '').category ?? 'suite' })
    }
  }
  // Jest counts files, while Vitest also counts nested suites.
  if (runner === 'jest') {
    if (data.numTotalTestSuites !== undefined && data.numTotalTestSuites !== data.testResults.length) incomplete = true
    if (data.numPassedTestSuites !== undefined && data.numPassedTestSuites !== passedSuites) incomplete = true
    if (data.numPendingTestSuites !== undefined && data.numPendingTestSuites !== pendingSuites) incomplete = true
  }
  const total = count(data.numTotalTests)
  const complete = !incomplete && !data.wasInterrupted && passedCases === passed && failedCases === failed &&
    skippedCases === skipped && passed + failed + skipped === total
  const error = suiteError || failedCases > 0 || failedSuites > 0 || Number(data.numRuntimeErrorTestSuites) > 0 || (!data.success && !data.wasInterrupted)
  return { passed, failed, skipped, failedSuites, failures, complete, error, suites, lines: [] }
}

function rust (data: unknown, limit: number) {
  assert.ok(typeof data === 'string', 'Expected a complete libtest log')
  const lines = stripVTControlCharacters(data).split(/\r?\n/)
  const suites: Suite[] = []
  const failures: { line: number, category: string }[] = []
  const totals = { passed: 0, failed: 0, skipped: 0, filtered: 0, failedSuites: 0, failures }
  let summaries = 0
  let running
  let incomplete = false
  for (const [index, line] of lines.entries()) {
    const start = /^running (\d+) tests?$/.exec(line)
    if (start) {
      if (running !== undefined) incomplete = true
      running = Number(start[1])
    }
    if (!line.startsWith('test result:')) continue
    const match = /^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out(?:;|$)/.exec(line)
    assert.ok(match, 'Invalid libtest summary')
    const [, status, passed, failed, ignored, measured, filtered] = match
    if (running !== undefined && Number(passed) + Number(failed) + Number(ignored) + Number(measured) !== running) incomplete = true
    running = undefined
    summaries++
    totals.passed = count(totals.passed + Number(passed))
    totals.failed = count(totals.failed + Number(failed))
    totals.skipped = count(totals.skipped + Number(ignored))
    totals.filtered = count(totals.filtered + Number(filtered))
    if (status === 'FAILED' || Number(failed)) {
      totals.failedSuites++
      if (totals.failures.length < limit) totals.failures.push({ line: index + 1, category: 'suite' })
    }
  }
  return { ...totals, complete: summaries > 0 && !incomplete && running === undefined, error: totals.failedSuites > 0, lines, suites }
}

// Keep raw suites and log lines local to failure location lookup.
export function inspectTestRun ({ runner, data, exitCode, limit = 3 }: TestRun) {
  assert.ok(['jest', 'vitest', 'rust'].includes(runner), 'Unknown runner')
  assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= 20, 'Invalid failure limit')
  if (exitCode !== undefined) count(exitCode)
  const { complete, error, lines, suites, ...summary } = runner === 'rust' ? rust(data, limit) : javascript(runner, data, limit)
  const failed = error || summary.failed > 0 || (exitCode !== undefined && exitCode !== 0)
  const status = failed ? 'failed' : complete && exitCode === 0 && summary.passed > 0 ? 'passed' : 'inconclusive'
  return { summary: { runner, status, ...summary }, complete, lines, suites }
}

export function testSummary (input: TestRun) {
  return inspectTestRun(input).summary
}
