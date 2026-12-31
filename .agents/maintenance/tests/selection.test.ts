import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { measure } from '../../skills/taro-performance/scripts/measure-vitest.ts'
import { overloadConflict } from '../src/api.ts'
import { caseCheck, holdoutCases, labelAudit, patchReader, recentCases } from '../src/benchmark.ts'
import { apiKnowledge, scheduleChecks, selectTests } from '../src/coverage.ts'
import { replayCases } from '../src/evaluation.ts'
import { deviceEvidence, nativeTrace } from '../src/native-trace.ts'
import { testSummary } from '../src/results.ts'
import { matchArtifacts, recall, selectionAudit, stability, testBudget } from '../src/selection.ts'
import { weakTestChange } from '../src/test-quality.ts'

test('every consumer suite including deferred checks has a finite path from a changed package', () => {
  const { selected, deferred } = selectTests({ files: ['packages/shared/src/native-apis.ts'], limit: 1 })
  const suites = [...selected, ...deferred].filter(item => item.reasons.includes('consumer'))
  assert.ok(suites.length)
  for (const suite of suites) {
    assert.ok(suite.chains?.length)
    for (const chain of suite.chains) {
      assert.equal(chain[0], '@tarojs/shared')
      assert.equal(chain.length, new Set(chain).size)
    }
  }
})

test('score only pre-existing tests against parent history', () => {
  // @ts-expect-error The CLI must reject unknown samples at runtime too.
  assert.throws(() => recall({ sample: 'arbitrary' }))
  assert.throws(() => recall({ limit: 11 }))
  // @ts-expect-error Unknown strategies are invalid at both boundaries.
  assert.throws(() => recall({ strategy: 'unknown' }))
  const { rows, total, hits, unavailable, baseline, gained, lost, ranked, recommendations, saved, lostHits, belowLimit, notRecommended, audit, labelAudit } = recall({})
  assert.equal(labelAudit.adjusted.total + labelAudit.weak.length, labelAudit.deduplicated.total)
  assert.ok(labelAudit.deduplicated.total <= total)
  assert.equal(lostHits + belowLimit + notRecommended, total - hits)
  assert.equal(audit.scored + audit.unlabelled, recommendations)
  assert.equal(audit.unmatched + hits, audit.scored)
  assert.equal(ranked.recommendations, recommendations + saved)
  assert.equal(ranked.hits, hits + lostHits)
  assert.equal(lostHits, rows.flatMap(row => row.deferred.filter(path => row.missed.includes(path))).length)
  assert.equal(hits, baseline.hits + gained - lost)
  assert.ok(rows.length + unavailable.length)
  assert.equal(rows.flatMap(row => row.missed).length, total - hits)
  for (const row of rows) {
    assert.deepEqual([...row.selected, ...row.deferred].sort(), [...row.ranked].sort())
    assert.ok(row.selected.length <= 5 && row.baseline.length <= 5)
    assert.ok(!row.added.some(path => row.selected.includes(path) || row.baseline.includes(path)))
    assert.match(row.base, /^[a-f0-9]{40}$/)
    assert.ok(!row.added.some(path => row.missed.includes(path) || row.hits.includes(path)))
  }
})

test('budget preserves mandatory priority and reports both kinds of uncovered tests', () => {
  const tests = [1, 4, 5, null].map((seconds, i) => ({ seconds, id: String(i), required: i > 0 }))
  const result = testBudget({ tests, seconds: 4 })
  assert.deepEqual(result.selected, [tests[1]])
  assert.deepEqual(result.requiredGaps, ['2', '3'])
  assert.deepEqual(result.unknown, [tests[3]])
})

test('budget alternatives skip unknown durations and keep the first equally cheap importer', () => {
  const files = ['packages/app/src/navigation.ts']
  const paths = ['slow', 'unknown', 'first', 'second'].map(name => 'packages/app/tests/' + name + '.spec.ts')
  const rows = paths.map(path => ({ path, imports: files, reasons: ['direct-import'], fixes: 0 }))
  const checks = rows.map(row => ({ kind: 'file' as const, value: row.path, reasons: row.reasons }))
  const durations = { [paths[0]]: 1, [paths[1]]: null, [paths[2]]: 0, [paths[3]]: 0 }
  const plan = scheduleChecks(checks, files, rows, 'focused', 4, { seconds: 0, durations })
  assert.deepEqual(plan.selected, [checks[2]])
  assert.deepEqual(plan.timing?.alternatives, [{ original: paths[0], alternative: paths[2], sources: files, seconds: 0 }])
})

test('alternative importers share the original decimal budget with required checks', () => {
  const files = ['packages/app/src/navigation.ts']
  const paths = ['other', 'slow', 'fast'].map(name => 'packages/app/tests/' + name + '.spec.ts')
  const rows = paths.slice(1).map(path => ({ path, imports: files, reasons: ['direct-import'], fixes: 0 }))
  const checks = paths.map((value, i) => ({ kind: 'file' as const, value, reasons: [i ? 'direct-import' : 'changed-test'] }))
  const durations = { [paths[0]]: 1.12, [paths[1]]: 2, [paths[2]]: 0.01 }
  const plan = (seconds: number) => scheduleChecks(checks, files, rows, 'focused', 3, { seconds, durations })
  assert.deepEqual(plan(1.1299).selected, [checks[0]])
  const exact = plan(1.13)
  assert.deepEqual(exact.selected, [checks[0], checks[2]])
  assert.deepEqual(exact.timing?.overflow, [checks[1]])
  assert.equal(exact.timing?.remaining, 0)
  assert.equal(exact.timing?.alternatives[0].alternative, paths[2])
})

test('changed with-weapp JSX suites stay mandatory even when the budget cannot run them', () => {
  const root = 'packages/taro-with-weapp/__tests__/'
  const suites = ['lifecycle.jsx', 'props.jsx', 'state.jsx'].map(name => root + name)
  const files = [...suites, root + 'utils.js', root + 'utils.jsx', 'packages/taro-h5/__tests__/props.jsx']
  const result = selectTests({ files, limit: 1, budget: { seconds: 0, durations: {} } })
  assert.deepEqual(result.selected, [])
  assert.deepEqual(result.requiredGaps.map(row => row.value), suites)
  assert.ok(result.requiredGaps.every(row => row.reasons.includes('changed-test')))
})

test('interrupted runs cannot establish a stable failure or intermittent result', () => {
  const context = { revision: 'abc', test: 'mini', environment: 'local', target: 'weapp' }
  const { data } = result(1)
  for (const runner of ['jest', 'vitest'] as const) {
    const pass = { ...context, runner, exitCode: 0, data }
    const interrupted = { ...pass, exitCode: 130, data: { ...data, success: false, wasInterrupted: true } }
    assert.equal(testSummary(interrupted).status, 'failed')
    assert.equal(stability({ runs: [pass, pass, pass] })[0].status, 'stable-pass')
    assert.equal(stability({ runs: [interrupted, interrupted, interrupted] })[0].status, 'inconclusive')
    const [mixed] = stability({ runs: [pass, pass, interrupted] })
    assert.deepEqual(mixed.statuses, ['passed', 'passed', 'failed'])
    assert.equal(mixed.status, 'inconclusive')
  }
})

test('group comparable repeat runs and expose stale consumer entries', () => {
  const data = {
    success: true,
    numTotalTests: 1,
    numPassedTests: 1,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    numFailedTestSuites: 0,
    testResults: [{ status: 'passed', assertionResults: [{ status: 'passed' }] }]
  }
  const runs = [1, 1, 1, 0, 1, 0, 1].map((exitCode, i) => ({
    data, exitCode, revision: 'abc', test: 'mini', environment: String(Math.floor(i / 3)), target: 'weapp', runner: 'jest' as const
  }))
  assert.deepEqual(stability({ runs }).map(row => row.status), ['stable-failure', 'intermittent', 'inconclusive'])
  const entry = 'packages/shared/dist/index.cjs.js'
  const [row] = matchArtifacts([{ entry, consumer: 'h5' }], [{ path: entry, status: 'source-newer', newer: 'src/index.ts' }])
  assert.equal(row.status, 'source-newer')
  assert.equal(row.package, 'shared')
})

test('native examples have live source anchors without implying host support', () => {
  const trace = nativeTrace({
    apis: ['getNetworkType', 'getRenderer', 'login', 'confirm', 'lanDebug',
      'getStorage', 'getStorageSync', 'requestPayment', 'arrayBufferToBase64', 'showToast']
  })
  assert.equal(trace.runtimeVerified, false)
  for (const target of ['weapp', 'alipay', 'harmony', 'rn']) {
    const rows = trace.entries.filter(row => row.target === target && row.kind !== 'untraced')
    const expected = ['weapp', 'alipay'].includes(target) ? ['excluded', 'forward', 'override'] : ['bridge', 'implementation', 'stub']
    assert.deepEqual(rows.map(row => row.kind).sort(), expected)
    for (const row of rows) assert.ok(row.locations.every((file: string | null) => file && /:\d+$/.test(file)))
  }
})

test('API knowledge carries the reviewed platform evidence without a device claim', () => {
  const { entries, runtimeVerified } = apiKnowledge({ apis: ['login', 'getStorage'], targets: ['alipay', 'harmony', 'rn'] })
  assert.equal(runtimeVerified, false)
  assert.equal(entries.find(row => row.name === 'login' && row.target === 'alipay')?.native, 'override')
  assert.equal(entries.filter(row => row.implementation === 'bridge').length, 2)
})

test('support order does not matter and each incompatible device field blocks the merge', () => {
  const a = { at: 'api.d.ts:1', supported: ['h5', 'rn'] }
  assert.equal(overloadConflict([a, { supported: ['rn', 'h5'] }]), false)
  assert.ok(overloadConflict([a, { at: 'api.d.ts:2', supported: ['rn'] }]))
  const expected = { version: '4.3.0', baseLibrary: '3.1', build: 'abc', target: 'weapp', api: 'login' }
  const sample = { ...expected, outcome: 'passed' }
  const observations = Object.keys(expected).map(key => ({ ...sample, [key]: 'different' }))
  assert.equal(deviceEvidence({ expected, observations }).status, 'unverified')
  assert.equal(deviceEvidence({ expected, observations: [...observations, sample] }).matched.length, 1)
})

test('fractional durations fit the exact budget without admitting a real overrun', () => {
  const tests = [0.1, 0.2, 0.00001].map((seconds, index) => ({ id: String(index), required: true, seconds }))
  const result = testBudget({ tests, seconds: 0.3 })
  assert.deepEqual(result.selected, tests.slice(0, 2))
  assert.equal(result.remaining, 0)
  assert.deepEqual(result.requiredGaps, ['2'])
  assert.deepEqual(testBudget({ tests, seconds: 0.29999 }).overflow, [tests[1]])
})

test('small required checks fit after larger or repeated decimal durations', () => {
  for (const { seconds, durations } of [
    { seconds: 1.13, durations: [1.12, 0.01] },
    { seconds: 0.06, durations: Array<number>(6).fill(0.01) },
    { seconds: 10, durations: Array<number>(1000).fill(0.01) },
    { seconds: 1, durations: [1 - Number.EPSILON, Number.EPSILON] }
  ]) {
    const tests = durations.map((seconds, i) => ({ id: String(i), required: true, seconds }))
    const extra = { id: 'extra', required: true, seconds: Number.EPSILON }
    const free = { id: 'free', required: true, seconds: 0 }
    const result = testBudget({ seconds, tests: [...tests, extra, free] })
    assert.deepEqual(result.requiredGaps, ['extra'])
    assert.equal(result.remaining, 0)
    assert.ok(testBudget({ seconds: seconds - 0.0001, tests }).overflow.length)
  }
})

test('the frozen selection holdout excludes tuning sources and patches, including backports', () => {
  const { cases } = caseCheck({})
  const patches = new Set(cases.map(row => row.patchId))
  const sources = new Set([...replayCases, ...recentCases(cases, patches)].flatMap(row => row.source))
  for (const [sample, size] of [['holdout', 8], ['validation', 30]]) {
    const { rows, unavailable, excluded } = holdoutCases(cases, sample)
    assert.equal(rows.length + unavailable.length + excluded.length, size)
    for (const row of rows) {
      assert.ok(row.source.every(file => !sources.has(file)))
      assert.ok(row.existing.length && !row.added.some(file => row.existing.includes(file)))
    }
    for (const row of rows) {
      for (const path of row.source) sources.add(path)
    }
  }
})

test('missing recent blobs stay visible and their sources cannot enter a frozen sample', t => {
  const missing = 'a'.repeat(40)
  const base = 'b'.repeat(40)
  const healthy = 'c'.repeat(40)
  const entry = (id: string) => '\0' + id + ' ' + base + ' fix: sample\0\nM\0packages/app/src/a.ts\0M\0packages/app/tests/a.spec.ts\0'
  let recent = entry(missing) + entry(healthy)
  const error = Object.assign(new Error('git diff failed'), { status: 128, stderr: 'fatal: unable to read abc123' })
  const mock = t.mock.method(childProcess, 'execFileSync', (_: string, args: string[]) => {
    const revision = args.at(-2)
    assert.ok(revision)
    switch (args[1]) {
      case 'rev-list': return base // No curated history.
      case 'log': return revision === 'HEAD' ? recent : entry(revision)
      case 'diff':
        if (revision === missing) throw error
        return revision
      case 'patch-id': return base
      default: throw new Error('Unexpected Git command')
    }
  })
  syncBuiltinESMExports()
  t.after(() => {
    mock.mock.restore()
    syncBuiltinESMExports()
  })
  assert.deepEqual(recentCases([], undefined).map(row => row.id), [healthy])
  recent = entry(missing)
  for (const sample of ['recent', 'holdout', 'validation'] as const) {
    const report = recall({ sample })
    assert.ok(report.unavailable.includes(missing))
    assert.deepEqual(report.rows, [])
    if (sample !== 'recent') assert.ok(report.excluded.length)
  }
  error.stderr = 'fatal: not a git repository'
  assert.throws(() => recall({ sample: 'recent' }), /git diff failed/)
})

test('blank lines inside literals, snapshots and JSX are real test data', () => {
  const path = 'packages/app/tests/demo.spec.tsx'
  for (const before of [
    'expect(text).toBe(`first\n\nlast`)',
    `expect(text).toMatchInlineSnapshot(\`first \${value}\n\nlast\`)`,
    'const element = <p>first\n\nlast</p>'
  ]) {
    assert.equal(weakTestChange(path, before, '\n' + before), 'blank-lines-only')
    assert.equal(weakTestChange(path, before, before.replace('\n\n', '\n')), null)
  }
  assert.equal(weakTestChange(path, 'test(\n\n', 'test(\n'), null)
  assert.equal(weakTestChange('tests/one.rs', 'assert_eq!(s, "a\n\nb");', 'assert_eq!(s, "a\nb");'), null)
})

test('replay keeps distinct assertions when stable patch IDs ignore spaces inside strings', t => {
  const base = 'a'.repeat(40)
  const [first, second, copy, locked] = ['b', 'c', 'd', 'e'].map(id => id.repeat(40))
  const file = 'packages/app/tests/a.spec.ts'
  const log = [first, second, copy, locked].map(id => '\0' + id + ' ' + base +
    ' fix: space\0\nM\0packages/app/src/a.ts\0M\0' + file + '\0').join('')
  const git = childProcess.execFileSync
  let diffs = 0
  const mock = t.mock.method(childProcess, 'execFileSync', (command: string, args: string[], options: { input?: string }) => {
    if (args[1] === 'log') return log
    if (args[1] === 'patch-id') return git(command, args, options)
    assert.equal(args[1], 'diff')
    diffs++
    const exclude = args.at(-1) === ':(exclude)pnpm-lock.yaml'
    const id = args.at(exclude ? -3 : -2)
    const line = id === copy ? 2 : 1
    const diff = ['diff --git a/' + file + ' b/' + file, '--- a/' + file, '+++ b/' + file,
      '@@ -' + line + ' +' + line + ' @@', '-expect(value).toBe("old")',
      '+expect(value).toBe("' + (id === first ? 'ab' : 'a b') + '")', ''].join('\n')
    if (id !== locked || exclude) return diff
    return diff + 'diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml\n--- a/pnpm-lock.yaml\n+++ b/pnpm-lock.yaml\n@@ -1 +1 @@\n-old\n+new\n'
  })
  syncBuiltinESMExports()
  t.after(() => {
    mock.mock.restore()
    syncBuiltinESMExports()
  })
  const identify = patchReader()
  assert.deepEqual(recentCases([], undefined, undefined, identify).map(row => row.id), [first, second, locked])
  assert.notEqual(identify(base, first, true), identify(base, second, true))
  assert.equal(diffs, 4)
  assert.equal(identify(base, second, true), identify(base, locked, true))
  assert.equal(diffs, 5)
})

test('label audit removes lockfile variants and weak hits and misses only from supplementary scores', t => {
  const base = 'a'.repeat(40)
  const [first, copy, distinct] = ['b', 'c', 'd'].map(id => id.repeat(40))
  const [timing, blank, assertion] = ['timing', 'blank', 'assertion'].map(name => 'packages/app/tests/' + name + '.spec.ts')
  const original = "test('检查', () => { expect(value).toBe(1) })"
  let reads = 0
  let capacity = Infinity
  const mock = t.mock.method(childProcess, 'execFileSync', (_: string, args: string[], options: { input?: string }) => {
    if (args[1] === 'diff') {
      assert.equal(args.at(-1), ':(exclude)pnpm-lock.yaml')
      return args.at(-3) === distinct ? distinct : first
    }
    if (args[1] === 'patch-id') return options.input
    assert.equal(args[1], 'cat-file')
    reads++
    assert.ok(args.includes('--batch'))
    const refs = options.input!.trimEnd().split('\n')
    assert.equal(refs.length, new Set(refs).size)
    if (refs.length > capacity) throw Object.assign(new Error('large batch'), { code: 'ENOBUFS' })
    return Buffer.from(refs.map(ref => {
      const [id, path] = ref.split(':')
      const changed = original.slice(0, -1) + ', 30000)'
      const body = id === base ? original : path === blank ? '\n   \n' + original
        : path === timing ? changed : changed.replace('toBe(1)', 'toBe(2)')
      return base + ' blob ' + Buffer.byteLength(body) + '\n' + body + '\n'
    }).join(''))
  })
  syncBuiltinESMExports()
  t.after(() => {
    mock.mock.restore()
    syncBuiltinESMExports()
  })
  const row = { id: first, base, hits: [blank], missed: [timing, assertion] }
  const rows = [row, { ...row, id: copy }, { id: distinct, base, hits: [assertion], missed: [] }]
  const audit = labelAudit(rows)
  assert.equal(reads, 1)
  assert.deepEqual(audit.duplicates, [{ id: copy, duplicateOf: first }])
  assert.deepEqual(audit.deduplicated, { hits: 2, total: 4, recall: 0.5 })
  assert.deepEqual(audit.weak, [
    { id: first, path: blank, reason: 'blank-lines-only' },
    { id: first, path: timing, reason: 'timeout-only' }
  ])
  assert.deepEqual(audit.adjusted, { hits: 1, total: 2, recall: 0.5 })
  assert.deepEqual(labelAudit([{ ...row, missed: [timing] }]).adjusted, { hits: 0, total: 0, recall: null })
  capacity = 2
  assert.deepEqual(labelAudit(rows), audit)
})

test('proxy misses require explicit review and unlabelled cases cannot create false positives', () => {
  const rows: Parameters<typeof selectionAudit>[0] = [
    { id: 'one', selected: ['a', 'b', 'c'], hits: ['a'], missed: [], reasons: { a: ['name'], b: ['name', 'history'], c: ['name'] } },
    { id: 'two', selected: ['c'], hits: [], missed: [], reasons: { c: ['name'] } }
  ]
  const review = { id: 'one', path: 'b', verdict: 'irrelevant' } as const
  const audit = selectionAudit(rows, [review])
  assert.equal(audit.proxyPrecision, 1 / 3)
  assert.equal(audit.unlabelled, 1)
  assert.equal(audit.unmatched, 2)
  assert.equal(audit.unreviewed, 1)
  assert.equal(audit.confirmedFalsePositives, 1)
  assert.deepEqual(audit.byReason.map(row => row.unmatched), [2, 1])
  assert.equal(selectionAudit(rows, [{ ...review, verdict: 'relevant' }]).confirmedFalsePositives, 0)
  assert.equal(selectionAudit(rows.slice(1)).proxyPrecision, null)
  assert.throws(() => selectionAudit(rows, [review, review]))
  assert.throws(() => selectionAudit(rows, [{ ...review, path: 'a' }]))
  assert.throws(() => selectionAudit(rows, [{ ...review, id: 'stale' }]))
})

const file = 'packages/taro-runtime/tests/class.spec.ts'
function result (seconds: number, path = file) {
  return {
    seconds,
    data: {
      success: true,
      numTotalTests: 1,
      numPassedTests: 1,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      numFailedTestSuites: 0,
      testResults: [{
        name: fileURLToPath(new URL('../../../' + path, import.meta.url)),
        status: 'passed',
        assertionResults: [{ status: 'passed' }]
      }]
    }
  }
}

test('measured durations omit warmup and feed the test budget unchanged', () => {
  const values = [30, 3, 1, 2]
  let sample = 0
  const { rows, durations } = measure([file], () => result(values[sample++]))
  assert.deepEqual(rows[0].samples, [3, 1, 2])
  assert.equal(rows[0].warmup, 30)
  assert.deepEqual(durations, { [file]: 2 })
  const plan = selectTests({ files: [file], budget: { seconds: 2, durations } })
  assert.equal(plan.timing?.remaining, 0)
  assert.equal(plan.selected[0].value, file)
})

test('timing rejects invalid paths before launch and rejects failed or mismatched samples', () => {
  let calls = 0
  for (const files of [[file, '--help'], [file, file], ['packages/taro-runtime/../tests/x.spec.ts']]) {
    assert.throws(() => measure(files, () => {
      calls++
      return result(1)
    }))
  }
  assert.equal(calls, 0)
  assert.throws(() => measure([file], () => result(1, 'other.spec.ts')))
  const unnamed = result(1)
  assert.throws(() => measure([file], () => ({
    ...unnamed, data: { ...unnamed.data, testResults: [{ ...unnamed.data.testResults[0], name: null }] }
  })), /Expected exactly the requested passing test file/)
  assert.throws(() => measure([file], () => result(NaN)))
  const failed = result(1)
  failed.data.success = false
  assert.throws(() => measure([file], () => failed))
})

test('Vitest paths compare by segments across Windows separators', () => {
  const sample = result(1)
  sample.data.testResults[0].name = sample.data.testResults[0].name.replaceAll('/', '\\')
  assert.equal(measure([file], () => sample).rows[0].passed, 1)
})
