import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

import { blindCheck, caseCheck } from '../src/benchmark.ts'
import { replayCases } from '../src/evaluation.ts'
import { compareReads, readTrace, trialPlan, trialReview } from '../src/trials.ts'

const root = new URL('../../../', import.meta.url)
type Reports = { 'case-check': typeof caseCheck, 'trial-plan': typeof trialPlan, 'trial-review': typeof trialReview }
type Review = Parameters<typeof trialReview>[0]

function report<K extends keyof Reports> (report: K, input: Parameters<Reports[K]>[0]): ReturnType<Reports[K]> {
  const result = execFileSync(process.execPath, ['.agents/maintenance/src/report.ts', '--json'], {
    cwd: root, input: JSON.stringify({ version: 1, report, input }), encoding: 'utf8'
  })
  return JSON.parse(result).result
}

function replayFixture (id: string) {
  const item = replayCases.find(row => row.id === id)
  assert.ok(item, id)
  return item
}

const windows = replayFixture('windows-component')
const toast = replayFixture('toast-layer')
const calendar = replayFixture('calendar-time')
const mockFix = (item: typeof replayCases[number]) => ({
  base: 'a'.repeat(40),
  revision: item.revision,
  patchId: item.id === 'backport' ? windows.revision : item.revision,
  existing: item === calendar ? [] : item.test,
  added: item === calendar ? item.test : []
})
const registry = caseCheck({}, mockFix)
const input = { seed: 'fixed', rounds: 4, split: 'holdout' }
const variant = { name: 'taro-platform-api-audit', baseline: 'old instructions', candidate: 'new instructions' }
const settings = { host: 'local', model: 'same', tools: ['read', 'search'], budget: 4096, settings: 'fixed' }
const material = { kind: 'material', source: 'sample', text: '支付\n' }

test('case admission rejects malformed, ambiguous and unrelated labels', () => {
  const draft = { ...windows, id: 'copy' }
  for (const change of [{ cause: null }, { cause: 4 }, { causes: ['one', ' ONE ', 'two'] },
    { source: windows.test }, { test: [] }, { symptom: '' }, { revision: 'HEAD' }]) {
    assert.throws(() => caseCheck({ drafts: [{ ...draft, ...change }] }, mockFix))
  }
  assert.throws(() => caseCheck({ drafts: [{ ...draft, test: toast.test }] }), /outside the fix|unavailable/)
})

test('stable patches keep both origins and new cases cannot move existing families', () => {
  const backport = { ...windows, id: 'backport', revision: 'd'.repeat(40) }
  const another = { ...windows, id: 'related', revision: 'e'.repeat(40) }
  const { cases } = caseCheck({ drafts: [backport, another] }, mockFix)
  assert.equal(cases.length, registry.cases.length + 1)
  const original = cases.find(row => row.id === windows.id)
  assert.ok(original)
  assert.deepEqual(original.origins.map(row => row.revision), [windows.revision, backport.revision])
  assert.equal(original.family, cases.at(-1)?.family)
  assert.deepEqual(cases.slice(0, -1).map(row => row.split), caseCheck({}, mockFix).cases.map(row => row.split))
})

test('missing history during patch inspection blocks fixed trials without hiding validation failures', () => {
  const registry = caseCheck({}, item => {
    if (item === windows) throw Object.assign(new Error('missing blob'), { status: 128, stderr: 'fatal: unable to read abc123' })
    return mockFix(item)
  })
  assert.deepEqual(registry.unavailable, [windows.id])
  assert.throws(() => trialPlan(input, registry), /Incomplete history/)
  assert.throws(() => caseCheck({}, () => { throw new Error('invalid patch') }), /invalid patch/)
  const fatal = Object.assign(new Error('bad repository'), { status: 128, stderr: 'fatal: not a git repository' })
  assert.throws(() => caseCheck({}, () => { throw fatal }), /bad repository/)
})

test('local Git classifies pre-existing and newly added tests without exposing answers to participants', () => {
  const { cases, unavailable } = report('case-check', {})
  for (const entry of cases) {
    assert.ok(entry.existing.length || entry.added.length)
    assert.match(entry.patchId, /^[a-f0-9]{40,64}$/)
  }
  const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, encoding: 'utf8' }).trim()
  const partial = execFileSync('git', ['config', '--local', '--name-only', '--list'], { cwd: root, encoding: 'utf8' })
    .split('\n').some(key => key.endsWith('.promisor') || key === 'extensions.partialclone')
  if (shallow === 'false' && !partial) assert.deepEqual(unavailable, [])
  if (unavailable.length) {
    assert.throws(() => trialPlan(input, { cases, unavailable }))
    return
  }
  for (const entry of cases) {
    execFileSync('git', ['merge-base', '--is-ancestor', entry.origins[0].revision, 'HEAD'], { cwd: root })
  }
  assert.deepEqual(cases.find(row => row.id === windows.id)?.added, windows.test)
  assert.deepEqual(cases.find(row => row.id === toast.id)?.existing, toast.test)
  const dev = report('trial-plan', { ...input, split: 'development' })
  assert.ok(dev.questions.length && dev.schedule.length === input.rounds * dev.questions.length)
  const plan = report('trial-plan', input)
  assert.ok(plan.questions.length && plan.schedule.length === input.rounds * plan.questions.length)
  assert.ok(!JSON.stringify(plan).includes(windows.source[0]))
  assert.ok(!JSON.stringify(plan).includes(windows.revision))
  const review = report('trial-review', { ...input, suite: plan.suite, variant, pairs: [] })
  assert.ok(review.pending.includes('incomplete-pairs'))
  assert.ok(review.rows.every(row => row.status === 'missing'))
  const { pairs } = fixture('holdout', { cases, unavailable })
  const complete = report('trial-review', { ...input, suite: plan.suite, variant, pairs })
  assert.deepEqual(complete.pending, [])
})

test('blind checks reveal coordinates but no prompt, answer or path', () => {
  const materials = [
    'private\n' + windows.revision.slice(0, 7),
    windows.test[0].replaceAll('/', '\\'),
    windows.causes[windows.cause - 1].split(' ').slice(0, 4).join(' '),
    JSON.stringify({ cause: windows.cause })
  ]
  const out = blindCheck({ id: windows.id, materials })
  assert.deepEqual(out.findings.map(row => row.kind), ['fix-revision', 'answer-path', 'answer-excerpt', 'answer-index'])
  assert.equal(out.findings[0].line, 2)
  for (const text of [...materials, 'private']) assert.ok(!JSON.stringify(out).includes(text))
  assert.ok(blindCheck({ id: windows.id, materials: [windows.symptom] }).clean)
  assert.ok(!blindCheck({ id: windows.id, materials: [materials[2].replace(' ', '\n')] }).clean)
})

test('quoted answer indices exclude contaminated pairs without matching different or longer numbers', () => {
  const { pairs, review } = fixture()
  const pair = pairs[0]
  const cause = pair.baseline.answer.cause
  const materials = [String(cause % 3 + 1), cause + '0', cause * 10].map(value => JSON.stringify({ cause: value }))
  assert.ok(blindCheck({ id: pair.id, materials }).clean)
  const text = JSON.stringify({ cause: String(cause) })
  for (const run of [pair.baseline, pair.candidate]) run.reads.push({ ...material, text })
  const [row] = review().rows
  assert.equal(row.status, 'excluded')
  assert.equal(row.baseline, 'leak')
  assert.equal(row.candidate, 'leak')
})

test('split and formatted answer keys report the value line and exclude both arms', () => {
  const { pairs, review } = fixture()
  const pair = pairs[0]
  const { cause } = pair.baseline.answer
  const materials = [
    'private\r\n{"cause"\r\n:\r\n  ' + cause + '}\r\nnext',
    '**答案：** ' + cause,
    '__Answer__:\n**' + cause + '**',
    '正确选项 =\n\n"' + cause + '"'
  ]
  const findings = blindCheck({ id: pair.id, materials }).findings
  assert.deepEqual(findings, [4, 1, 2, 3].map((line, index) => ({ index, line, kind: 'answer-index' })))
  const controls = ['{"cause":\n' + cause + '0}', '**答案：** ' + (cause % 3 + 1), 'because: ' + cause,
    'cause:\nprivate\n' + cause, 'answer:', String(cause)]
  assert.ok(blindCheck({ id: pair.id, materials: controls }).clean)
  for (const run of [pair.baseline, pair.candidate]) run.reads.push({ ...material, text: materials[0] })
  const [row] = review().rows
  assert.equal(row.status, 'excluded')
  assert.equal(row.baseline, 'leak')
  assert.equal(row.candidate, 'leak')
})

test('compound answer fields exclude contaminated pairs without matching unrelated words', () => {
  const { pairs, review } = fixture()
  const keys = [
    'correct_answer', 'root_cause', 'correctAnswer', 'rootCause', 'expectedAnswer', 'correctCause',
    'correctanswer', 'rootcause', 'CORRECTANSWER', 'ROOTCAUSE'
  ]
  for (const [i, pair] of pairs.entries()) {
    const { cause } = pair.baseline.answer
    const key = keys[i % keys.length]
    const text = '{"' + key + '":' + (i % 2 ? '\n' : '') + cause + '}'
    assert.deepEqual(blindCheck({ id: pair.id, materials: [text] }).findings,
      [{ index: 0, line: i % 2 ? 2 : 1, kind: 'answer-index' }])
    for (const run of [pair.baseline, pair.candidate]) run.reads.push({ ...material, text })
    const controls = [{ because: cause }, { [key]: cause * 10 }, { [key]: cause % 3 + 1 }]
    assert.ok(blindCheck({ id: pair.id, materials: controls.map(value => JSON.stringify(value)) }).clean)
  }
  const result = review()
  assert.ok(result.rows.every(row => row.status === 'excluded' && row.baseline === 'leak' && row.candidate === 'leak'))
  assert.ok(result.pending.includes('incomplete-pairs'))
})

test('record actual brief bytes including repeats, locate the first different material or permission', () => {
  const text = execFileSync(process.execPath, ['.agents/maintenance/src/report.ts', 'brief', '-'], {
    cwd: root, encoding: 'utf8', input: JSON.stringify({ task: 'compiler', files: windows.source, maxBytes: 4000 })
  })
  const reads = [{ kind: 'material', source: 'brief', text }, material, material]
  const trace = readTrace({ reads })
  assert.equal(trace.bytes, Buffer.byteLength(text) + 14)
  assert.equal(trace.repeats, 1)
  assert.equal(trace.steps[2].step, 3)
  assert.ok(!JSON.stringify(trace).includes('支付'))
  const baseline = { ...settings, reads }
  const compare = (change: Partial<typeof baseline>) => compareReads({ baseline, candidate: { ...baseline, ...change } }).firstDifference
  assert.equal(compare({ tools: ['search', 'read'] }), null)
  assert.deepEqual(compare({ tools: [] }), { step: 0, field: 'tools' })
  assert.equal(compare({ budget: 100 })?.field, 'budget')
  assert.deepEqual(compare({ reads: [reads[0], { ...material, text: 'new' }] }), { baseline: 2, candidate: 2, field: 'id' })
  assert.equal(compare({ reads: reads.slice(0, 2) })?.candidate, null)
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

function fixture (split = 'holdout', cohort = registry) {
  const plan = trialPlan({ ...input, split }, cohort)
  const pairs = plan.schedule.map(entry => {
    const item = replayFixture(entry.id)
    const question = plan.questions.find(row => row.id === entry.id)
    assert.ok(question, entry.id)
    const reads = [{ kind: 'prompt', source: item.id, text: question.prompt }, material]
    const answer: { id: string, source: string, cause: number, test?: string } = {
      id: item.id, source: item.source[0], cause: item.cause, test: item.test[0]
    }
    const run = (arm: typeof entry.first) => ({
      ...settings,
      status: 'answered',
      reads: item === calendar ? [...reads, { kind: 'skill', source: variant.name, text: variant[arm] }] : [...reads],
      answer: { ...answer }
    })
    return { ...entry, baseline: run('baseline'), candidate: run('candidate') }
  })
  const review = (patch?: Partial<Review>) => trialReview({ ...input, split, suite: plan.suite, variant, pairs, ...patch }, cohort)
  return { pairs, review }
}

test('the fixed holdout can clear review but repeated rounds cannot replace an independent family', () => {
  const { pairs, review } = fixture()
  const complete = review()
  assert.deepEqual(complete.pending, [])
  for (const group of Object.values(complete.groups)) assert.ok(group.families >= 2)
  const reduced = review({ pairs: pairs.filter(row => row.id !== windows.id) })
  assert.equal(reduced.groups.compiler.families, 1)
  assert.equal(reduced.groups.compiler.interval95, null)
  assert.ok(reduced.pending.includes('insufficient-families'))
})

test('each arm needs exposure in the target domain even when negative controls trigger the skill', () => {
  const { pairs, review } = fixture()
  for (const arm of ['baseline', 'candidate'] as const) {
    for (const pair of pairs) {
      if (pair.id === calendar.id) pair[arm].reads.pop()
      if (pair.id === windows.id) pair[arm].reads.push({ kind: 'skill', source: variant.name, text: variant[arm] })
    }
    const result = review()
    assert.equal(result[arm].exposures, input.rounds)
    assert.equal(result[arm].falsePositives, input.rounds)
    assert.ok(result.pending.includes('missing-exposure'))
  }
})

test('skills without a designated domain retain the overall exposure check', () => {
  const { pairs, review } = fixture()
  const name = 'taro-performance'
  for (const pair of pairs) {
    for (const run of [pair.baseline, pair.candidate]) {
      for (const read of run.reads) if (read.kind === 'skill') read.source = name
    }
  }
  assert.ok(!review({ variant: { ...variant, name } }).pending.includes('missing-exposure'))
})

test('mixed settings across comparable pairs block scoring without privileging the first pair', () => {
  for (const change of [{ model: 'other' }, { host: 'other' }, { settings: 'other' }, { tools: ['read'] }, { budget: 8192 }]) {
    const { pairs, review } = fixture()
    for (const arm of [pairs[0].baseline, pairs[0].candidate]) Object.assign(arm, change)
    const result = review()
    assert.ok(result.pending.includes('mixed-settings'))
    assert.ok(result.rows.every(row => row.status === 'excluded' && row.firstDifference?.field === Object.keys(change)[0]))
    assert.ok(Object.values(result.groups).every(group => group.paired === 0 && group.delta === null))
    assert.equal(result.baseline.diagnosed, 0)
    assert.equal(result.candidate.bytes, 0)
  }
})

test('tool order and already excluded pairs do not invalidate comparable trials', () => {
  const { pairs, review } = fixture()
  pairs[0].baseline.tools = pairs[0].candidate.tools = settings.tools.toReversed()
  assert.deepEqual(review().pending, [])
  pairs[0].baseline.model = pairs[0].candidate.model = 'other'
  pairs[0].candidate.status = 'skipped'
  const result = review()
  assert.equal(result.rows[0].candidate, 'skipped')
  assert.ok(result.rows.slice(1).every(row => row.status === 'paired'))
  assert.ok(!result.pending.includes('mixed-settings'))
})

test('acceptance separates diagnosis, test availability, regression, trigger and read cost', () => {
  const { pairs, review } = fixture()
  const calendarRun = pairs.find(row => row.id === calendar.id)
  assert.ok(calendarRun)
  delete calendarRun.candidate.answer.test
  const windowsPair = pairs.find(row => row.id === windows.id)
  assert.ok(windowsPair)
  windowsPair.candidate.answer.cause = 1
  windowsPair.candidate.reads.push({ kind: 'skill', source: variant.name, text: variant.candidate })
  const result = review()
  assert.equal(result.regressions, 1)
  assert.equal(result.groups.api.delta, 0)
  assert.equal(result.baseline.addedTests.correct - result.candidate.addedTests.correct, 1)
  assert.equal(result.baseline.existingTests.correct, result.candidate.existingTests.correct)
  assert.equal(result.candidate.falsePositives, 1)
  for (const reason of ['check-selection', 'review-cost', 'check-regressions']) {
    assert.ok(result.pending.includes(reason))
  }
  assert.ok(!JSON.stringify(result).includes(variant.candidate))
  const development = fixture('development').review()
  assert.ok(development.pending.includes('development-only'))
  assert.equal(development.groups.runtime.interval95?.length, 2)
})

test('failed, contaminated, skipped and missing rounds stay visible and never count as paired', () => {
  const { review, pairs } = fixture()
  pairs[0].baseline.status = 'failed'
  pairs[1].candidate.status = 'skipped'
  pairs[2].candidate.reads.push({ ...material, text: replayFixture(pairs[2].id).source[0] })
  pairs[3].baseline.budget++
  pairs[4].candidate.reads.push(material)
  pairs.pop()
  const result = review()
  assert.equal(result.rows[0].baseline, 'failed')
  assert.equal(result.rows[1].candidate, 'skipped')
  assert.equal(result.rows[2].candidate, 'leak')
  assert.equal(result.rows[3].status, 'excluded')
  assert.equal(result.rows[3].firstDifference?.field, 'budget')
  assert.equal(result.rows[4].status, 'excluded')
  assert.equal(result.rows[4].firstDifference?.field, 'kind')
  assert.equal(result.rows.at(-1)?.status, 'missing')
  assert.equal(Object.values(result.groups).reduce((sum, group) => sum + group.missing, 0), 6)
  assert.throws(() => review({ suite: 'stale' }))
  assert.throws(() => review({ pairs: pairs.toReversed() }))
  assert.throws(() => review({ pairs: [pairs[0], pairs[0]] }))
})

test('shared reads cannot disclose either trial guide under a different kind or source', () => {
  const { pairs, review } = fixture()
  const disguised = [
    { ...material, source: variant.name, text: variant.candidate },
    { ...material, text: variant.baseline },
    { ...material, text: variant.candidate + '\n' },
    { ...material, text: '  old\r\n\tinstructions ' },
    { kind: 'skill', source: 'taro-performance', text: variant.candidate }
  ]
  for (const [i, read] of disguised.entries()) {
    for (const run of [pairs[i].baseline, pairs[i].candidate]) run.reads.push(read)
  }
  const result = review()
  assert.ok(result.pending.includes('incomplete-pairs'))
  for (const row of result.rows.slice(0, disguised.length)) {
    assert.equal(row.status, 'excluded')
    assert.equal(row.baseline, 'wrong-guide')
    assert.equal(row.candidate, 'wrong-guide')
  }
  assert.ok(result.rows.slice(disguised.length).every(row => row.status === 'paired'))
  for (const text of [variant.baseline, variant.candidate]) assert.ok(!JSON.stringify(result).includes(text))
})

test('the declared skill must match exactly even when only whitespace differs', () => {
  const { pairs, review } = fixture()
  const pair = pairs.find(row => row.id === calendar.id)
  assert.ok(pair)
  const skill = pair.candidate.reads.at(-1)
  assert.ok(skill)
  skill.text += '\n'
  const result = review()
  assert.equal(result.rows[pairs.indexOf(pair)].candidate, 'wrong-guide')
})

test('changed permissions, guide substitutions and partial pairs cannot pass review', () => {
  const { pairs, review } = fixture()
  const skill = pairs.find(row => row.id === calendar.id)?.candidate.reads.at(-1)
  assert.ok(skill)
  skill.text = variant.baseline
  const other = pairs.filter(row => row.id !== calendar.id)
  other[0].candidate.tools = []
  other[1].candidate.reads[0] = { ...material, kind: 'prompt' }
  const { id, round, first, baseline } = other[2]
  baseline.status = 'failed'
  const partial = pairs.map(pair => pair === other[2] ? { id, round, first, baseline } : pair)
  const { rows } = review({ pairs: partial })
  assert.ok(rows.some(row => row.candidate === 'wrong-guide'))
  assert.ok(rows.some(row => row.candidate === 'wrong-prompt'))
  assert.ok(rows.some(row => row.status === 'excluded' && row.firstDifference?.field === 'tools'))
  assert.ok(rows.some(row => row.baseline === 'failed' && row.candidate === 'missing'))
  baseline.status = 'private'
  assert.throws(() => review({ pairs: partial }), /Unknown trial status/)
})
