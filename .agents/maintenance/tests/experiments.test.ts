import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

import { evaluate, questions, replayCases } from '../src/evaluation.ts'
import { coach } from '../src/feedback.ts'
import { historyReport } from '../src/history.ts'
import { experiment, replay, replaySource } from '../src/replay.ts'
import { triggerCases, triggers } from '../src/triggers.ts'

type Reports = {
  'trigger-cases': typeof triggerCases
  triggers: typeof triggers
  replay: typeof replay
  'replay-source': typeof replaySource
  experiment: typeof experiment
}
type Experiment = Parameters<typeof experiment>[0]

function report<K extends keyof Reports> (report: K, ...[input]: Parameters<Reports[K]>): ReturnType<Reports[K]> {
  const output = execFileSync(process.execPath, ['.agents/maintenance/src/report.ts', '--json'], {
    cwd: new URL('../../../', import.meta.url),
    input: JSON.stringify({ version: 1, report, input }),
    encoding: 'utf8'
  })
  return JSON.parse(output).result
}

test('route covers all skill descriptions, negatives, isolated Rspack and shared changes', () => {
  const { cases, suite, skills } = report('trigger-cases')
  assert.ok(cases.every(item => !Object.hasOwn(item, 'expected')))
  const local = report('triggers', {})
  assert.equal(local.suite, suite)
  assert.deepEqual(local.errors, [])
  assert.equal(local.exact, cases.length)
  assert.equal(local.precision, 1)
  assert.equal(local.recall, 1)
  assert.ok(local.context && local.context.cachedBytes < local.context.fullBytes)
  const none = triggers({ suite, observations: cases.map(({ id }) => ({ id, skills: [] })) })
  assert.equal(none.exact, 4)
  assert.equal(none.precision, null)
  assert.equal(none.recall, 0)
  assert.deepEqual(new Set(none.errors.flatMap(row => row.missed)), new Set(skills.map(skill => skill.name)))
})

test('missing observations never count as negative controls or correct answers', () => {
  const { suite, cases } = triggerCases()
  const missed = { id: 'isolated', skills: ['taro-runner-compatibility'] }
  const partial = triggers({ suite, observations: [missed, { id: 'notes', skills: [] }] })
  assert.equal(partial.exact, 1)
  assert.equal(partial.missing.length, cases.length - 2)
  assert.equal(partial.context, null)
  assert.deepEqual(partial.errors, [{ id: 'isolated', extra: missed.skills, missed: ['taro-rspack-validation'] }])
  assert.throws(() => triggers({ suite: 'old', observations: [] }))
  for (const observations of [[missed, missed], [{ ...missed, skills: ['invented'] }], [{ ...missed, id: 'unknown' }]]) {
    assert.throws(() => triggers({ suite, observations }))
  }
})

test('replay preserves the legacy benchmark and withholds answer keys and fix revisions', () => {
  const { cases, unavailable } = report('replay', {})
  assert.equal(questions().length, 6)
  assert.equal(evaluate([]).total, 6)
  assert.equal(cases.length, replayCases.length)
  assert.deepEqual(cases.filter(row => row.issue).map(row => row.issue), [18380, 19756, 18255, 15007, 18065])
  assert.deepEqual(unavailable, cases.filter(row => !row.base).map(row => row.id))
  for (const [i, item] of cases.entries()) {
    const { source, test, revision } = replayCases[i]
    const prompt = JSON.stringify(item)
    assert.ok(![...source, ...test, revision].some(value => prompt.includes(value)))
    if (item.base) assert.match(item.base, /^[a-f0-9]{40}$/)
  }
  for (const input of [{ ids: [] }, { ids: ['HEAD'] }, { ids: ['mini-styles', 'mini-styles'] }, { revision: 'HEAD' }]) {
    assert.throws(() => replay(input))
  }
})

test('related fixes offer only cases from the ranked local history', () => {
  const { candidates, replayIds } = historyReport({ files: ['packages/taro-runtime/src/dom/element.ts'] })
  const found = candidates.some(item => item.revision.startsWith('fd7b3569a1'))
  assert.deepEqual(replayIds, found ? ['alipay-text'] : [])
  assert.deepEqual(historyReport({ files: ['does-not-exist.ts'] }).replayIds, [])
})

test('historical source windows use only the parent blob, even with a newer working file', t => {
  const id = 'alipay-text'
  const file = 'packages/taro-runtime/src/dom/element.ts'
  for (const change of [{ file: 'packages/../secret.ts' }, { file: '.agents/maintenance/src/evaluation.ts' },
    { file: 'packages/file.ts:other.ts' }, { limit: 101 }, { start: 0 }, { base: 'HEAD' }]) {
    assert.throws(() => replaySource({ id, file, ...change }))
  }
  const { unavailable, cases } = replay({ ids: [id] })
  if (unavailable.length) {
    assert.throws(() => replaySource({ id, file }), /unavailable/)
    return t.skip('Local element history unavailable')
  }
  const slice = report('replay-source', { id, file, start: 3, limit: 2 })
  assert.equal(slice.base, cases[0].base)
  const parent = execFileSync('git', ['show', slice.base + ':' + file], { encoding: 'utf8' })
  assert.equal(slice.text, parent.split('\n').slice(2, 4).join('\n'))
  assert.equal(slice.bytes, Buffer.byteLength(slice.text))
  assert.equal(slice.text.split('\n').length, 2)
})

test('paired trials separate diagnosis, exact matches, missing answers and agreement on mistakes', t => {
  const ids = ['multi-query', 'toast-layer', 'alipay-text', 'windows-component']
  const { suite, unavailable } = replay({ ids })
  const correct = ids.map(id => {
    const item = replayCases.find(item => item.id === id)
    assert.ok(item, id)
    return { id, source: item.source[0], test: item.test[0], cause: item.cause, bytes: 100 }
  })
  const wrong = correct.map(item => ({ ...item, test: 'another.spec.ts', bytes: 50 }))
  const baseline: Experiment['baseline'] = {
    host: 'a',
    model: 'one',
    tools: 'read',
    settings: 'fixed',
    context: 'full',
    guidance: [],
    suite,
    answers: [wrong[0], correct[1], wrong[2], correct[3]]
  }
  const candidate = { ...baseline, host: 'b', answers: [wrong[2], wrong[1], correct[0]] }
  const input: Experiment = { ids, axis: 'host', baseline, candidate }
  if (unavailable.length) {
    assert.throws(() => experiment(input), /unavailable/)
    return t.skip('Local issue history unavailable')
  }
  const result = report('experiment', input)
  const { actions } = coach({ trial: input })
  assert.ok(actions.some(item => item.action === 'inspect-handoff' && item.lost?.includes('test')))
  assert.ok(actions.some(item => item.action === 'repeat-pair'))
  assert.equal(result.complete, false)
  assert.deepEqual(result.missing, [{ id: ids[3], baseline: false, candidate: true }])
  assert.equal(result.exactAgreement, 1 / 3)
  assert.equal(result.gains, 1)
  assert.equal(result.regressions, 1)
  assert.deepEqual(result.baseline, { bytes: 200, diagnosed: 3, passed: 1, bytesPerPass: 200 })
  assert.equal(result.comparisons.find(item => item.id === ids[2])?.outcome, 'both-miss')
  const compare = (patch: Partial<typeof candidate>) => experiment({ ...input, candidate: { ...candidate, ...patch } })
  assert.equal(compare({ answers: [] }).candidate.bytesPerPass, null)
  for (const patch of [{ model: 'two' }, { suite: 'old' }, { host: 'a' }, { guidance: ['unknown'] },
    { answers: [wrong[0], wrong[0]] }, { answers: [{ ...wrong[0], bytes: -1 }] }]) {
    assert.throws(() => compare(patch))
  }
  for (const [axis, value] of [['guidance', ['taro-regression-test']], ['context', 'incremental']] satisfies [Experiment['axis'], string | string[]][]) {
    const changed = { ...baseline, [axis]: value, answers: correct }
    assert.equal(experiment({ ...input, axis, candidate: changed }).gains, 2)
  }
})
