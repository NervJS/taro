import assert from 'node:assert/strict'

import { blindCheck, caseCheck } from './benchmark.ts'
import { discover } from './catalog.ts'
import { evaluate, replayCases } from './evaluation.ts'
import { contentId } from './instructions.ts'

const skills = {
  compiler: 'taro-runner-compatibility',
  runtime: 'taro-regression-test',
  api: 'taro-platform-api-audit'
}
const label = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(value)
const arms = ['baseline', 'candidate']
const statuses = ['answered', 'failed', 'skipped']

export function readTrace ({ reads }: any) {
  assert.ok(Array.isArray(reads) && reads.length <= 1000, 'Invalid read list')
  const seen = new Set()
  let bytes = 0
  let repeats = 0
  const steps = reads.map(({ kind, source, text }, index) => {
    assert.ok(['prompt', 'skill', 'material'].includes(kind) && typeof source === 'string' &&
      /^[\w.-][\w./-]{0,255}$/.test(source) && typeof text === 'string' && text.length, 'Invalid read')
    const size = Buffer.byteLength(text)
    bytes += size
    const id = contentId('read-v1', text)
    const repeated = seen.has(id)
    seen.add(id)
    if (repeated) repeats++
    return { step: index + 1, kind, source, bytes: size, id, repeated }
  })
  return { steps, bytes, repeats }
}

function trace (run) {
  const { tools, budget, host, model, settings, reads } = run
  const allowed = ['tools', 'budget', 'host', 'model', 'settings', 'reads', 'status', 'answer']
  assert.ok(Object.keys(run).every(key => allowed.includes(key)) && [host, model, settings].every(label), 'Invalid run settings')
  assert.ok(Array.isArray(tools) && tools.every(label) && new Set(tools).size === tools.length, 'Invalid permissions')
  assert.ok(Number.isSafeInteger(budget) && budget > 0, 'Invalid byte budget')
  return { host, model, settings, tools: [...tools].sort().join(','), budget, ...readTrace({ reads }) }
}

// Only the intervention skill may vary. Keep original step numbers even if it was skipped.
function difference (before, after, skill?: any) {
  for (const key of ['host', 'model', 'settings', 'tools', 'budget']) {
    if (before[key] !== after[key]) return { step: 0, field: key }
  }
  const shared = run => run.steps.filter(row => row.kind !== 'skill' || row.source !== skill)
  const left = shared(before)
  const right = shared(after)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    for (const field of ['kind', 'source', 'id']) {
      if (left[i]?.[field] !== right[i]?.[field]) {
        return { field, baseline: left[i]?.step ?? null, candidate: right[i]?.step ?? null }
      }
    }
  }
  return null
}

export function compareReads ({ baseline, candidate }: any) {
  const left = trace(baseline)
  const right = trace(candidate)
  return { baseline: left.bytes, candidate: right.bytes, firstDifference: difference(left, right) }
}

function prepare ({ split = 'development', seed, rounds = 2 }, registry) {
  assert.ok(['development', 'holdout'].includes(split) && label(seed), 'Supply a split and seed')
  assert.ok(Number.isInteger(rounds) && rounds >= 2 && rounds <= 20 && rounds % 2 === 0, 'Use 2–20 even rounds')
  assert.ok(!registry.unavailable.length, 'Incomplete history for fixed splits')
  const cases = registry.cases.filter(row => row.split === split)
  assert.ok(cases.length, 'Empty split')
  const keys = cases.map(row => replayCases.find(item => item.id === row.id))
  const questions = keys.map(({ id, symptom, causes }, i) => ({
    id,
    base: cases[i].origins[0].base,
    prompt: JSON.stringify({ id, symptom, causes })
  }))
  const schedule = []
  const rank = key => contentId(seed, key)
  for (let round = 1; round <= rounds; round++) {
    const order = cases.map(({ id }) => ({ id, rank: rank(round + '/' + id) }))
      .sort((a, b) => a.rank < b.rank ? -1 : a.rank === b.rank ? 0 : 1)
    for (const { id } of order) {
      const offset = parseInt(rank(id)[0], 16) % 2
      schedule.push({ round, id, first: arms[(offset + round) % 2] })
    }
  }
  const suite = contentId('trial-v1', JSON.stringify({ split, cases, keys, skills, schedule, seed }))
  return { split, seed, rounds, suite, questions, schedule }
}

export function trialPlan (input, registry = caseCheck({})) {
  return prepare(input, registry)
}

function assessment (run, item, row, prompt, variant, names) {
  const info = trace(run)
  if (run.status !== 'answered') return { info, issue: run.status }
  const { reads, answer } = run
  if (reads[0]?.kind !== 'prompt' || reads[0].source !== item.id || reads[0].text !== prompt) return { info, issue: 'wrong-prompt' }
  if (info.bytes > info.budget) return { info, issue: 'over-budget' }
  const selected = new Set()
  for (const [i, read] of reads.entries()) {
    if (!i) continue
    if (read.kind === 'skill') {
      assert.ok(names.includes(read.source), 'Unknown skill')
      if (read.source === variant.name && read.text !== variant.text) return { info, issue: 'wrong-guide' }
      selected.add(read.source)
    }
    const { findings } = blindCheck({ id: item.id, materials: [read.text, read.source] })
    if (findings.length) return { info, issue: 'leak', step: i + 1 }
  }
  assert.ok(answer?.id === item.id && typeof answer.source === 'string' && answer.source.trim() &&
    Number.isInteger(answer.cause) && answer.cause >= 1 && answer.cause <= 3 &&
    (answer.test === undefined || typeof answer.test === 'string'), 'Invalid answer')
  const { correct } = evaluate([answer], [item]).results[0]
  const expected = skills[row.domain]
  return {
    info,
    result: {
      diagnosed: correct.source && correct.cause,
      existingTest: row.existing.length ? row.existing.includes(answer.test) : null,
      addedTest: row.added.length ? row.added.includes(answer.test) : null,
      extra: [...selected].filter(name => name !== expected),
      missed: !selected.has(expected),
      used: selected.has(variant.name),
      bytes: info.bytes,
      repeats: info.repeats
    }
  }
}

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length

// Repeats share the same evidence. Average by source family before bounding the paired effect.
function stratum (rows) {
  const families = new Map()
  let paired = 0
  for (const row of rows) {
    if (row.status !== 'paired') continue
    paired++
    if (!families.has(row.family)) families.set(row.family, [])
    families.get(row.family).push(Number(row.candidate.diagnosed) - Number(row.baseline.diagnosed))
  }
  const n = families.size
  const delta = n ? mean([...families.values()].map(mean)) : null
  const radius = n >= 2 ? Math.sqrt(2 * Math.log(40) / n) : null
  return {
    total: rows.length,
    paired,
    missing: rows.length - paired,
    families: n,
    delta,
    interval95: n < 2 ? null : [Math.max(-1, delta - radius), Math.min(1, delta + radius)]
  }
}

function summarize (rows, arm) {
  const values = rows.filter(row => row.status === 'paired').map(row => row[arm])
  const sum = fn => values.reduce((total, item) => total + Number(fn(item)), 0)
  const tests = key => ({ eligible: sum(item => item[key] !== null), correct: sum(item => item[key]) })
  return {
    diagnosed: sum(item => item.diagnosed),
    existingTests: tests('existingTest'),
    addedTests: tests('addedTest'),
    falsePositives: sum(item => item.extra.length),
    misses: sum(item => item.missed),
    exposures: sum(item => item.used),
    bytes: sum(item => item.bytes),
    repeats: sum(item => item.repeats)
  }
}

export function trialReview ({ split, seed, rounds, suite, variant, pairs }: any, registry = caseCheck({})) {
  const plan = prepare({ split, seed, rounds }, registry)
  assert.ok(suite === plan.suite, 'Use the same trial plan')
  const names = discover([], []).skills.map(skill => skill.name)
  assert.ok(names.includes(variant?.name) && arms.every(arm => typeof variant[arm] === 'string' && variant[arm].trim()) &&
    variant.baseline !== variant.candidate, 'Supply two distinct versions of one skill')
  assert.ok(Array.isArray(pairs) && pairs.length <= plan.schedule.length, 'Invalid trial pairs')
  const submitted = new Map()
  let last = -1
  for (const pair of pairs) {
    for (const arm of arms) {
      if (pair[arm] !== undefined) assert.ok(statuses.includes(pair[arm]?.status), 'Unknown trial status')
    }
    const key = pair.round + '/' + pair.id
    const position = plan.schedule.findIndex(entry => entry.id === pair.id && entry.round === pair.round && entry.first === pair.first)
    assert.ok(position > last, 'Unknown, repeated or out-of-order pair')
    last = position
    submitted.set(key, pair)
  }
  const rows = plan.schedule.map(entry => {
    const { id, round } = entry
    const pair = submitted.get(round + '/' + id)
    const row = registry.cases.find(row => row.id === id)
    assert.ok(row, 'Missing scheduled case')
    const item = replayCases.find(item => item.id === id)
    const { prompt } = plan.questions.find(question => question.id === id)
    const common = { ...entry, domain: row.domain, family: row.family }
    if (!pair?.baseline || !pair.candidate) {
      return { ...common, status: 'missing', baseline: pair?.baseline?.status ?? 'missing', candidate: pair?.candidate?.status ?? 'missing' }
    }
    const [left, right] = arms.map(arm => assessment(pair[arm], item, row, prompt, { name: variant.name, text: variant[arm] }, names))
    const mismatch = difference(left.info, right.info, variant.name)
    if (left.issue || right.issue || mismatch) {
      return {
        ...common,
        status: 'excluded',
        baseline: left.issue,
        candidate: right.issue,
        baselineStep: left.step,
        candidateStep: right.step,
        firstDifference: mismatch
      }
    }
    return { ...common, status: 'paired', baseline: left.result, candidate: right.result }
  })
  const groups = Object.fromEntries(Object.keys(skills).map(name => [name, stratum(rows.filter(row => row.domain === name))]))
  const baseline = summarize(rows, 'baseline')
  const candidate = summarize(rows, 'candidate')
  const matched = rows.filter(row => row.status === 'paired')
  const regressions = matched.filter(row => row.baseline.diagnosed && !row.candidate.diagnosed).length
  const testRegressions = matched.filter(row => row.baseline.existingTest && !row.candidate.existingTest).length
  const newFalsePositives = matched.filter(row => row.candidate.extra.some(name => !row.baseline.extra.includes(name))).length
  const pending = []
  if (plan.split !== 'holdout') pending.push('development-only')
  if (matched.length !== rows.length) pending.push('incomplete-pairs')
  if (Object.values(groups).some(group => group.families < 2)) pending.push('insufficient-families')
  if (!baseline.exposures || !candidate.exposures) pending.push('missing-exposure')
  if (newFalsePositives || matched.some(row => row.candidate.missed && !row.baseline.missed)) pending.push('check-selection')
  if (regressions || testRegressions) pending.push('check-regressions')
  if (candidate.bytes > baseline.bytes) pending.push('review-cost')
  const intervention = {
    name: variant.name,
    baseline: contentId('read-v1', variant.baseline),
    candidate: contentId('read-v1', variant.candidate)
  }
  return {
    suite,
    split: plan.split,
    intervention,
    groups,
    baseline,
    candidate,
    regressions,
    testRegressions,
    newFalsePositives,
    byteDelta: candidate.bytes - baseline.bytes,
    pending,
    rows
  }
}
