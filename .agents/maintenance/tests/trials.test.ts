import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

import { blindCheck, caseCheck } from '../src/benchmark.ts'
import { replayCases } from '../src/evaluation.ts'
import { compareReads, readTrace, trialPlan, trialReview } from '../src/trials.ts'

const root = new URL('../../../', import.meta.url)
function report (report, input) {
  const result = execFileSync(process.execPath, ['.agents/maintenance/src/report.ts', '--json'], {
    cwd: root, input: JSON.stringify({ version: 1, report, input }), encoding: 'utf8'
  })
  return JSON.parse(result).result
}

const watch = replayCases.find(row => row.id === 'watch-assets')
const payment = replayCases.find(row => row.id === 'payment-capability')
const mockFix = item => ({
  base: 'a'.repeat(40),
  revision: item.revision,
  patchId: item.id === 'backport' ? watch.revision : item.revision,
  existing: item === payment ? [] : item.test,
  added: item === payment ? item.test : []
})
const registry = caseCheck({}, mockFix)
const input = { seed: 'fixed', rounds: 4, split: 'holdout' }
const variant = { name: 'taro-platform-api-audit', baseline: 'old instructions', candidate: 'new instructions' }
const settings = { host: 'local', model: 'same', tools: ['read', 'search'], budget: 4096, settings: 'fixed' }
const material = { kind: 'material', source: 'sample', text: '支付\n' }

test('case admission rejects malformed, ambiguous and unrelated labels', () => {
  const draft = { ...watch, id: 'copy' }
  for (const change of [{ cause: null }, { cause: 4 }, { causes: ['one', ' ONE ', 'two'] },
    { source: watch.test }, { test: [] }, { symptom: '' }, { revision: 'HEAD' }]) {
    assert.throws(() => caseCheck({ drafts: [{ ...draft, ...change }] }, mockFix))
  }
  assert.throws(() => caseCheck({ drafts: [{ ...draft, test: payment.test }] }), /outside the fix|unavailable/)
})

test('stable patches keep both origins and new cases cannot move existing families', () => {
  const backport = { ...watch, id: 'backport', revision: 'd'.repeat(40) }
  const another = { ...watch, id: 'related', revision: 'e'.repeat(40) }
  const { cases } = caseCheck({ drafts: [backport, another] }, mockFix)
  assert.equal(cases.length, registry.cases.length + 1)
  assert.deepEqual(cases[0].origins.map(row => row.revision), [watch.revision, backport.revision])
  assert.equal(cases[0].family, cases.at(-1).family)
  assert.deepEqual(cases.slice(0, -1).map(row => row.split), registry.cases.map(row => row.split))
})

test('local Git classifies pre-existing and newly added tests without exposing answers to participants', () => {
  const { cases, unavailable } = report('case-check', {})
  for (const entry of cases) {
    assert.ok(entry.existing.length || entry.added.length)
    assert.match(entry.patchId, /^[a-f0-9]{40,64}$/)
  }
  if (unavailable.length) {
    assert.throws(() => trialPlan(input, { cases, unavailable }))
    return
  }
  assert.deepEqual(cases.find(row => row.id === watch.id).existing, watch.test)
  assert.deepEqual(cases.find(row => row.id === payment.id).added, payment.test)
  const plan = report('trial-plan', input)
  assert.ok(!JSON.stringify(plan).includes(watch.source[0]))
  assert.ok(!JSON.stringify(plan).includes(watch.revision))
  const review = report('trial-review', { ...input, suite: plan.suite, variant, pairs: [] })
  assert.ok(review.pending.includes('incomplete-pairs'))
  assert.ok(review.rows.every(row => row.status === 'missing'))
})

test('blind checks reveal coordinates but no prompt, answer or path', () => {
  const materials = [
    'private\n' + watch.revision.slice(0, 7),
    watch.test[0].replaceAll('/', '\\'),
    watch.causes[watch.cause - 1].split(' ').slice(0, 4).join(' '),
    JSON.stringify({ cause: watch.cause })
  ]
  const out = blindCheck({ id: watch.id, materials })
  assert.deepEqual(out.findings.map(row => row.kind), ['fix-revision', 'answer-path', 'answer-excerpt', 'answer-index'])
  assert.equal(out.findings[0].line, 2)
  for (const text of [...materials, 'private']) assert.ok(!JSON.stringify(out).includes(text))
  assert.ok(blindCheck({ id: watch.id, materials: [watch.symptom] }).clean)
  assert.ok(!blindCheck({ id: watch.id, materials: [materials[2].replace(' ', '\n')] }).clean)
})

test('record actual brief bytes including repeats, locate the first different material or permission', () => {
  const text = execFileSync(process.execPath, ['.agents/maintenance/src/report.ts', 'brief', '-'], {
    cwd: root, encoding: 'utf8', input: JSON.stringify({ task: 'compiler', files: watch.source, maxBytes: 4000 })
  })
  const reads = [{ kind: 'material', source: 'brief', text }, material, material]
  const trace = readTrace({ reads })
  assert.equal(trace.bytes, Buffer.byteLength(text) + 14)
  assert.equal(trace.repeats, 1)
  assert.equal(trace.steps[2].step, 3)
  assert.ok(!JSON.stringify(trace).includes('支付'))
  const baseline = { ...settings, reads }
  const compare = change => compareReads({ baseline, candidate: { ...baseline, ...change } }).firstDifference
  assert.equal(compare({ tools: ['search', 'read'] }), null)
  assert.deepEqual(compare({ tools: [] }), { step: 0, field: 'tools' })
  assert.equal(compare({ budget: 100 }).field, 'budget')
  assert.deepEqual(compare({ reads: [reads[0], { ...material, text: 'new' }] }), { baseline: 2, candidate: 2, field: 'id' })
  assert.equal(compare({ reads: reads.slice(0, 2) }).candidate, null)
})

test('balanced schedules reproduce by seed and do not depend on observed outcomes', () => {
  const plan = trialPlan(input, registry)
  assert.deepEqual(trialPlan(input, registry), plan)
  assert.notDeepEqual(trialPlan({ ...input, seed: 'other' }, registry).schedule, plan.schedule)
  for (const { id } of plan.questions) {
    const slots = plan.schedule.filter(row => row.id === id)
    assert.equal(slots.length, input.rounds)
    assert.equal(slots.filter(row => row.first === 'baseline').length, input.rounds / 2)
  }
  assert.throws(() => trialPlan({ ...input, rounds: 3 }, registry))
})

function fixture (split = 'holdout') {
  const plan = trialPlan({ ...input, split }, registry)
  const pairs = plan.schedule.map(entry => {
    const item = replayCases.find(row => row.id === entry.id)
    const { prompt } = plan.questions.find(row => row.id === entry.id)
    const reads = [{ kind: 'prompt', source: item.id, text: prompt }, material]
    const answer = { id: item.id, source: item.source[0], cause: item.cause, test: item.test[0] }
    const run = arm => ({
      ...settings,
      status: 'answered',
      reads: item === payment ? [...reads, { kind: 'skill', source: variant.name, text: variant[arm] }] : [...reads],
      answer: { ...answer }
    })
    return { ...entry, baseline: run('baseline'), candidate: run('candidate') }
  })
  const review = (patch?: any) => trialReview({ ...input, split, suite: plan.suite, variant, pairs, ...patch }, registry)
  return { pairs, review }
}

test('acceptance separates diagnosis, test availability, regression, trigger and read cost', () => {
  const { pairs, review } = fixture()
  const pay = pairs.find(row => row.id === payment.id)
  delete pay.candidate.answer.test
  const watchPair = pairs.find(row => row.id === watch.id)
  watchPair.candidate.answer.cause = 1
  watchPair.candidate.reads.push({ kind: 'skill', source: variant.name, text: variant.candidate })
  const result = review()
  assert.equal(result.regressions, 1)
  assert.equal(result.groups.api.delta, 0)
  assert.equal(result.baseline.addedTests.correct - result.candidate.addedTests.correct, 1)
  assert.equal(result.baseline.existingTests.correct, result.candidate.existingTests.correct)
  assert.equal(result.groups.compiler.families, 1)
  assert.equal(result.groups.compiler.interval95, null)
  assert.equal(result.candidate.falsePositives, 1)
  for (const reason of ['check-selection', 'review-cost', 'check-regressions', 'insufficient-families']) {
    assert.ok(result.pending.includes(reason))
  }
  assert.ok(!JSON.stringify(result).includes(variant.candidate))
  const development = fixture('development').review()
  assert.ok(development.pending.includes('development-only'))
  assert.equal(development.groups.runtime.interval95.length, 2)
})

test('failed, contaminated, skipped and missing rounds stay visible and never count as paired', () => {
  const { review, pairs } = fixture()
  pairs[0].baseline.status = 'failed'
  pairs[1].candidate.status = 'skipped'
  pairs[2].candidate.reads.push({ ...material, text: replayCases.find(row => row.id === pairs[2].id).source[0] })
  pairs[3].baseline.budget++
  pairs[4].candidate.reads.push(material)
  pairs.pop()
  const result = review()
  assert.equal(result.rows[0].baseline, 'failed')
  assert.equal(result.rows[1].candidate, 'skipped')
  assert.equal(result.rows[2].candidate, 'leak')
  assert.equal(result.rows[3].firstDifference.field, 'budget')
  assert.equal(result.rows[4].firstDifference.field, 'kind')
  assert.equal(result.rows.at(-1).status, 'missing')
  assert.equal(Object.values(result.groups).reduce((sum, group) => sum + group.missing, 0), 6)
  assert.throws(() => review({ suite: 'stale' }))
  assert.throws(() => review({ pairs: pairs.toReversed() }))
  assert.throws(() => review({ pairs: [pairs[0], pairs[0]] }))
})

test('changed permissions, guide substitutions and partial pairs cannot pass review', () => {
  const { pairs, review } = fixture()
  const paymentPair = pairs.find(row => row.id === payment.id)
  paymentPair.candidate.reads.at(-1).text = variant.baseline
  const other = pairs.filter(row => row.id !== payment.id)
  other[0].candidate.tools = []
  other[1].candidate.reads[0] = { ...material, kind: 'prompt' }
  other[2].baseline.status = 'failed'
  delete other[2].candidate
  const { rows } = review()
  assert.ok(rows.some(row => row.candidate === 'wrong-guide'))
  assert.ok(rows.some(row => row.candidate === 'wrong-prompt'))
  assert.ok(rows.some(row => row.firstDifference?.field === 'tools'))
  assert.ok(rows.some(row => row.baseline === 'failed' && row.candidate === 'missing'))
  other[2].baseline.status = 'private'
  assert.throws(() => review(), /Unknown trial status/)
})
