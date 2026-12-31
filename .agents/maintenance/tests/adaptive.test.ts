import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { route } from '../src/catalog.ts'
import { contextReplay, guideBundle } from '../src/context.ts'
import { delta, pathChanges } from '../src/delta.ts'
import { brief } from '../src/feedback.ts'
import { failureContext, symbols } from '../src/source.ts'
import { triggerLanguages } from '../src/triggers.ts'

const root = new URL('../../../', import.meta.url)
const router = 'packages/taro-runtime/src/utils/router.ts'
const windowFile = 'packages/taro-runtime/src/bom/window.ts'
const payment = 'packages/taro-h5/src/api/payment/index.ts'
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const read = (file: string) => readFileSync(new URL(file, root), 'utf8')
const report = (name: string, input: unknown) => JSON.parse(execFileSync(process.execPath, ['.agents/maintenance/src/report.ts', name, '-'], {
  cwd: root, input: JSON.stringify(input), encoding: 'utf8'
}))

test('delta separates renames, moves, ambiguous copies, deletion and scope changes', () => {
  const from = 'packages/taro-h5/src/router.ts'
  const before = [{ file: from, id: 'a' }]
  const compare = (...files: string[]) => pathChanges(before, files.map(file => ({ file, id: 'a' })), new Set([from]))
  assert.equal(compare('packages/taro-h5/src/other.ts').moves[0].kind, 'rename')
  assert.equal(compare(windowFile).moves[0].kind, 'move-and-rename')
  assert.deepEqual(compare(router, windowFile).moves, [])
  assert.deepEqual(compare().deleted, [from])
  const old = delta({ files: [payment] }).snapshot
  assert.deepEqual(delta({ files: [], previous: old }).deleted, [])
  old.files[0] = { file: from, id: delta({ files: [router] }).snapshot.files[0].id }
  const next = delta({ files: [router], previous: old })
  assert.deepEqual(next.moves, [{ from, to: router, kind: 'move' }])
  assert.ok(next.rules.some(rule => rule.area === 'runtime'))
  assert.ok(!next.snapshot.rules.some(id => old.rules.includes(id)))
  assert.deepEqual(next.snapshot.files.map(row => row.file), [router])
})

test('a selected identifier resolves through an alias without including unrelated properties', () => {
  const files = [router, windowFile]
  const symbol = 'location'
  const at = symbols({ files, symbol }).references.find(row => row.file === router && row.line > 1)
  assert.ok(at)
  const result = symbols({ files, symbol, at })
  const { excerpt } = result
  assert.ok(excerpt)
  assert.equal(excerpt.file, windowFile)
  assert.match(excerpt.text, /^taroLocationProvider = /)
  assert.ok(result.references.every(row => row.definition?.line === excerpt.line))
  assert.throws(() => symbols({ files: [router], symbol, at }))
  assert.throws(() => symbols({ files, symbol, at: { ...at, column: 0 } }))
})

function failure (...lines: number[]) {
  const assertionResults = lines.map(line => ({ status: 'failed', failureMessages: ['secret at /private/' + payment + ':' + line + ':4'] }))
  return {
    runner: 'jest' as const,
    data: {
      success: false,
      numTotalTests: lines.length,
      numFailedTests: lines.length,
      numFailedTestSuites: 1,
      numPendingTests: 0,
      numPassedTests: 0,
      numTodoTests: 0,
      testResults: [{ status: 'failed', assertionResults }]
    }
  }
}

test('merge approved overlapping windows and keep the first failure on a tight UTF-8 budget', () => {
  const input = { failure: failure(5, 4, 90), files: [payment], radius: 1 }
  const result = report('failure-context', input)
  assert.equal(result.windows.length, 1)
  assert.equal(result.windows[0].text, read(payment).split('\n').slice(2, 6).join('\n'))
  assert.equal(result.bytes, Buffer.byteLength(result.windows[0].text))
  assert.deepEqual(result.unresolved, [2])
  assert.ok(!JSON.stringify(result).includes('secret'))
  const small = failureContext({ ...input, maxBytes: 12 })
  assert.equal(small.first?.line, 5)
  assert.equal(small.windows[0].start, 5)
  assert.equal(small.bytes, 12)
  assert.deepEqual(small.deferred, [1])
  assert.ok(small.truncated)
  assert.deepEqual(failureContext({ ...input, files: [router] }).windows, [])
  assert.throws(() => failureContext({ ...input, files: ['../outside.ts'] }))
})

test('reserve verification capacity, disclose shortfall and promote a three-round deferral', () => {
  const input = { files: [payment], maxBytes: 2100, reserveBytes: 650 }
  const shortage = brief({ ...input, maxBytes: 800 }, size)
  assert.ok('shortfall' in shortage)
  assert.equal(shortage.minimumBytes, shortage.shortfall + 800)
  let previous
  for (let round = 0; round < 3; round++) {
    const result = brief({ ...input, previous }, size)
    assert.ok('snapshot' in result)
    assert.ok(size(result) <= input.maxBytes - input.reserveBytes)
    assert.ok(result.deferred.length && !result.priority)
    previous = result.snapshot
  }
  const fourth = brief({ ...input, previous }, size)
  assert.ok('priority' in fourth && fourth.priority)
  assert.ok(fourth.priority.minimumBytes > input.maxBytes)
  const expanded = brief({ ...input, previous, maxBytes: fourth.priority.minimumBytes }, size)
  assert.ok('deferred' in expanded)
  assert.ok(!expanded.deferred.includes(fourth.priority.key))
  const verify = brief({ ...input, previous, phase: 'verify' }, size)
  assert.ok('snapshot' in verify)
  assert.deepEqual(verify.deferred, [])
  assert.deepEqual(verify.snapshot.waiting, {})
  assert.throws(() => brief({ ...input, reserveBytes: -1 }, size))
})

test('shared paragraphs retain per-guide scope, order and independent cache IDs', () => {
  const guides = ['role', 'profile'].map(kind => ({ kind, name: 'compiler-expert' }))
  guides.push({ kind: 'rule', name: 'compiler' })
  const { blocks, documents } = guideBundle({ guides })
  const common = blocks.find(block => new Set(block.origins.map(row => row.document)).size > 1)
  assert.ok(common?.text)
  assert.ok('patterns' in documents[2] && Array.isArray(documents[2].patterns) && documents[2].patterns.length)
  assert.ok('selection' in documents[0])
  assert.equal(documents[0].selection, 'explicit')
  assert.ok('disable-model-invocation' in documents[1])
  assert.equal(documents[1]['disable-model-invocation'], true)
  for (const { document, index } of common.origins) assert.equal(documents[document].ids[index], common.id)
  const repeat = guideBundle({ guides, seen: [common.id] })
  const cached = repeat.blocks.find(row => row.id === common.id)
  assert.ok(cached && !cached.text)
  assert.throws(() => guideBundle({ guides: [{ kind: 'profile', name: '../secret' }] }))
})

test('score language variants independently and keep unanswered controls separate from disagreements', () => {
  const { suite, cases } = report('trigger-languages', {})
  assert.equal(cases.length, 45)
  const chosen = ['taro-rspack-validation']
  const observations = [
    { language: 'en', id: 'isolated', skills: chosen },
    { language: 'zh', id: 'isolated', skills: [] },
    { language: 'short', id: 'near-runner', skills: [] }
  ]
  const { scores, differences } = triggerLanguages({ suite, observations })
  assert.ok(scores && differences)
  assert.equal(scores.en.exact, 1)
  assert.equal(scores.zh.falseNegatives, 1)
  assert.equal(scores.short.exact, 1)
  assert.equal(scores.short.missing.length, 14)
  assert.deepEqual(differences.map(row => row.id), ['isolated'])
  assert.throws(() => triggerLanguages({ suite, observations: [...observations, observations[0]] }))
  assert.throws(() => triggerLanguages({ suite: 'stale', observations }))
})

test('narrow task descriptions add verification checks without suppressing path rules', () => {
  const files = ['README.md', router]
  for (const description of ['仅修改文档', 'docs only', 'Only update the documentation']) {
    const { conflicts, steps } = route({ files, description })
    assert.ok(conflicts)
    assert.equal(conflicts.length, 1)
    assert.equal(conflicts[0].file, router)
    const runtime = steps.find(step => step.area === 'runtime')
    assert.ok(runtime && conflicts[0].checks.includes(runtime.check))
  }
  const scoped = brief({ files, description: '仅修改文档', maxBytes: 6000 }, size)
  assert.ok('conflicts' in scoped && scoped.conflicts)
  assert.equal(scoped.conflicts[0].file, router)
  assert.deepEqual(route({ files, description: '不只改文档，也改运行时' }).conflicts, [])
  assert.deepEqual(route({ files: ['README.md'], description: '只改文档' }).conflicts, [])
  assert.deepEqual(route({ files: ['packages/taro-runtime/tests/dom.spec.ts'], description: 'tests-only' }).conflicts, [])
})

test('replay reconstructs both window read inventories and accounts for every input byte', () => {
  const { windows } = failureContext({ failure: failure(4), files: [payment] })
  const window = { kind: 'material', source: payment, text: windows[0].text }
  const guide = { kind: 'material', source: 'brief', text: '检查\n\n```ts\nfirst\n\nsecond\n```' }
  const baseline = { task: 'h5', reads: [guide, window] }
  const candidate = { task: 'h5', reads: [window, guide, window] }
  const result: ReturnType<typeof contextReplay> = report('context-replay', { baseline, candidate })
  assert.equal(result.largestIncrease?.source, payment)
  assert.equal(result.candidate.repeats, 1)
  assert.equal(result.candidate.steps[1].blocks.length, 2)
  assert.equal(result.byteDelta, Buffer.byteLength(window.text))
  assert.equal(result.changes.reduce((n, row) => n + row.delta, 0), result.byteDelta)
  assert.ok(!JSON.stringify(result).includes('检查'))
  assert.throws(() => contextReplay({ baseline, candidate: { ...candidate, task: 'other' } }))
})
