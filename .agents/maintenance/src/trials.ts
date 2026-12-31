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
const label = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(value)
const arms = ['baseline', 'candidate'] as const
const statuses = ['answered', 'failed', 'skipped']

export type Read = { kind: string, source: string, text: string }
type Arm = typeof arms[number]
type Settings = { host: string, model: string, settings: string, tools: string[], budget: number, reads: Read[] }
type Run = Settings & { status: string, answer?: Parameters<typeof evaluate>[0][number] }
type Pair = { round: number, id: string, first: Arm } & Partial<Record<Arm, Run>>
type PlanInput = { seed: string, split?: string, rounds?: number }
type ReviewInput = PlanInput & { suite: string, variant: { name: string } & Record<Arm, string>, pairs: Pair[] }
type Registry = ReturnType<typeof caseCheck>
type Trace = ReturnType<typeof trace>

export function readTrace ({ reads }: { reads: Read[] }) {
  assert.ok(Array.isArray(reads) && reads.length <= 1000, 'Invalid read list')
  const seen = new Set<string>()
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

function trace (run: Settings) {
  const { tools, budget, host, model, settings, reads } = run
  const allowed = ['tools', 'budget', 'host', 'model', 'settings', 'reads', 'status', 'answer']
  assert.ok(Object.keys(run).every(key => allowed.includes(key)) && [host, model, settings].every(label), 'Invalid run settings')
  assert.ok(Array.isArray(tools) && tools.every(label) && new Set(tools).size === tools.length, 'Invalid permissions')
  assert.ok(Number.isSafeInteger(budget) && budget > 0, 'Invalid byte budget')
  return { host, model, settings, tools: [...tools].sort().join(','), budget, ...readTrace({ reads }) }
}

function settingsDifference (before: Trace, after: Trace) {
  const fields = ['host', 'model', 'settings', 'tools', 'budget'] as const
  return fields.find(key => before[key] !== after[key])
}

// Only the intervention skill may vary. Keep original step numbers even if it was skipped.
function difference (before: Trace, after: Trace, skill?: string) {
  const field = settingsDifference(before, after)
  if (field) return { step: 0, field }
  const shared = (run: Trace) => run.steps.filter(row => row.kind !== 'skill' || row.source !== skill)
  const left = shared(before)
  const right = shared(after)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    for (const field of ['kind', 'source', 'id'] as const) {
      if (left[i]?.[field] !== right[i]?.[field]) {
        return { field, baseline: left[i]?.step ?? null, candidate: right[i]?.step ?? null }
      }
    }
  }
  return null
}

export function compareReads ({ baseline, candidate }: Record<Arm, Settings>) {
  const left = trace(baseline)
  const right = trace(candidate)
  return { baseline: left.bytes, candidate: right.bytes, firstDifference: difference(left, right) }
}

function replayCase (id: string) {
  const item = replayCases.find(item => item.id === id)
  assert.ok(item, 'Missing replay case')
  return item
}

function prepare ({ split = 'development', seed, rounds = 2 }: PlanInput, registry: Registry) {
  assert.ok(['development', 'holdout'].includes(split) && label(seed), 'Supply a split and seed')
  assert.ok(Number.isInteger(rounds) && rounds >= 2 && rounds <= 20 && rounds % 2 === 0, 'Use 2–20 even rounds')
  assert.ok(!registry.unavailable.length, 'Incomplete history for fixed splits')
  const cases = registry.cases.filter(row => row.split === split)
  assert.ok(cases.length, 'Empty split')
  const keys = cases.map(row => replayCase(row.id))
  const questions = keys.map(({ id, symptom, causes }, i) => ({
    id,
    base: cases[i].origins[0].base,
    prompt: JSON.stringify({ id, symptom, causes })
  }))
  const schedule = []
  const rank = (key: string) => contentId(seed, key)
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

export function trialPlan (input: PlanInput, registry = caseCheck({})) {
  return prepare(input, registry)
}

const compact = (text: string) => text.trim().replace(/\s+/g, ' ')

function assessment (
  run: Run, item: typeof replayCases[number], row: Registry['cases'][number], prompt: string,
  variant: ReviewInput['variant'] & { normalized: Set<string> }, arm: Arm, names: string[]
) {
  const info = trace(run)
  if (run.status !== 'answered') return { info, issue: run.status }
  const { reads, answer } = run
  if (reads[0]?.kind !== 'prompt' || reads[0].source !== item.id || reads[0].text !== prompt) return { info, issue: 'wrong-prompt' }
  if (info.bytes > info.budget) return { info, issue: 'over-budget' }
  const selected = new Set<string>()
  for (const [i, read] of reads.entries()) {
    if (!i) continue
    if (read.kind === 'skill') {
      assert.ok(names.includes(read.source), 'Unknown skill')
      selected.add(read.source)
    }
    // Only normalize shared materials. The assigned intervention must match byte for byte.
    const intervention = read.kind === 'skill' && read.source === variant.name
    if (intervention ? read.text !== variant[arm] : variant.normalized.has(compact(read.text))) {
      return { info, issue: 'wrong-guide', step: i + 1 }
    }
    const { findings } = blindCheck({ id: item.id, materials: [read.text, read.source] })
    if (findings.length) return { info, issue: 'leak', step: i + 1 }
  }
  assert.ok(answer?.id === item.id && typeof answer.source === 'string' && answer.source.trim() &&
    typeof answer.cause === 'number' && Number.isInteger(answer.cause) && answer.cause >= 1 && answer.cause <= 3 &&
    (answer.test === undefined || typeof answer.test === 'string'), 'Invalid answer')
  const { correct } = evaluate([answer], [item]).results[0]
  const expected = skills[row.domain]
  return {
    info,
    result: {
      diagnosed: correct.source && correct.cause,
      existingTest: row.existing.length ? answer.test !== undefined && row.existing.includes(answer.test) : null,
      addedTest: row.added.length ? answer.test !== undefined && row.added.includes(answer.test) : null,
      extra: [...selected].filter(name => name !== expected),
      missed: !selected.has(expected),
      used: selected.has(variant.name),
      bytes: info.bytes,
      repeats: info.repeats
    }
  }
}

type Outcome = NonNullable<ReturnType<typeof assessment>['result']>
type TrialRow = { status: 'missing' | 'excluded' } | ({ status: 'paired', family: string } & Record<Arm, Outcome>)

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length

// Repeats share the same evidence. Average by source family before bounding the paired effect.
function stratum (rows: TrialRow[]) {
  const families = new Map<string, number[]>()
  let paired = 0
  for (const row of rows) {
    if (row.status !== 'paired') continue
    paired++
    const effects = families.get(row.family) ?? []
    effects.push(Number(row.candidate.diagnosed) - Number(row.baseline.diagnosed))
    families.set(row.family, effects)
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
    interval95: delta === null || radius === null ? null : [Math.max(-1, delta - radius), Math.min(1, delta + radius)]
  }
}

function summarize (rows: Record<Arm, Outcome>[], arm: Arm) {
  const values = rows.map(row => row[arm])
  const sum = (fn: (item: Outcome) => boolean | number | null) => values.reduce((total, item) => total + Number(fn(item)), 0)
  const tests = (key: 'existingTest' | 'addedTest') => ({ eligible: sum(item => item[key] !== null), correct: sum(item => item[key]) })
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

export function trialReview ({ split, seed, rounds, suite, variant, pairs }: ReviewInput, registry = caseCheck({})) {
  const plan = prepare({ split, seed, rounds }, registry)
  assert.ok(suite === plan.suite, 'Use the same trial plan')
  const names = discover([], []).skills.map(skill => skill.name)
  assert.ok(names.includes(variant?.name) && arms.every(arm => typeof variant[arm] === 'string' && variant[arm].trim()) &&
    variant.baseline !== variant.candidate, 'Supply two distinct versions of one skill')
  const guides = { ...variant, normalized: new Set(arms.map(arm => compact(variant[arm]))) }
  assert.ok(Array.isArray(pairs) && pairs.length <= plan.schedule.length, 'Invalid trial pairs')
  const submitted = new Map<string, Pair>()
  let last = -1
  for (const pair of pairs) {
    for (const arm of arms) {
      const run = pair[arm]
      if (run !== undefined) assert.ok(run && statuses.includes(run.status), 'Unknown trial status')
    }
    const key = pair.round + '/' + pair.id
    const position = plan.schedule.findIndex(entry => entry.id === pair.id && entry.round === pair.round && entry.first === pair.first)
    assert.ok(position > last, 'Unknown, repeated or out-of-order pair')
    last = position
    submitted.set(key, pair)
  }
  let reference: Trace | undefined
  let mixed: ReturnType<typeof settingsDifference>
  const assessed = plan.schedule.map(entry => {
    const { id, round } = entry
    const pair = submitted.get(round + '/' + id)
    const row = registry.cases.find(row => row.id === id)
    assert.ok(row, 'Missing scheduled case')
    const item = replayCase(id)
    const question = plan.questions.find(question => question.id === id)
    assert.ok(question, 'Missing scheduled question')
    const common = { ...entry, domain: row.domain, family: row.family }
    if (!pair?.baseline || !pair.candidate) {
      return { ...common, status: 'missing' as const, baseline: pair?.baseline?.status ?? 'missing', candidate: pair?.candidate?.status ?? 'missing' }
    }
    const left = assessment(pair.baseline, item, row, question.prompt, guides, 'baseline', names)
    const right = assessment(pair.candidate, item, row, question.prompt, guides, 'candidate', names)
    const mismatch = difference(left.info, right.info, variant.name)
    if (!left.result || !right.result || mismatch) {
      return {
        ...common,
        status: 'excluded' as const,
        baseline: left.issue,
        candidate: right.issue,
        baselineStep: left.step,
        candidateStep: right.step,
        firstDifference: mismatch
      }
    }
    reference ??= left.info
    mixed ??= settingsDifference(reference, left.info)
    return { ...common, status: 'paired' as const, baseline: left.result, candidate: right.result }
  })
  // The plan does not prescribe a configuration, so no subset can be preferred when settings differ.
  const rows = assessed.map(row => {
    if (!mixed || row.status !== 'paired') return row
    const firstDifference = { step: 0, field: mixed }
    return { ...row, status: 'excluded' as const, baseline: 'mixed-settings', candidate: 'mixed-settings', firstDifference }
  })
  const groups = Object.fromEntries(Object.keys(skills).map(name => [name, stratum(rows.filter(row => row.domain === name))]))
  const matched = rows.flatMap(row => row.status === 'paired' ? [row] : [])
  const targetDomain = Object.entries(skills).find(([, name]) => name === variant.name)?.[0]
  const exposureCases = targetDomain ? matched.filter(row => row.domain === targetDomain) : matched
  const baseline = summarize(matched, 'baseline')
  const candidate = summarize(matched, 'candidate')
  const regressions = matched.filter(row => row.baseline.diagnosed && !row.candidate.diagnosed).length
  const testRegressions = matched.filter(row => row.baseline.existingTest && !row.candidate.existingTest).length
  const newFalsePositives = matched.filter(row => row.candidate.extra.some(name => !row.baseline.extra.includes(name))).length
  const pending = []
  if (plan.split !== 'holdout') pending.push('development-only')
  if (mixed) pending.push('mixed-settings')
  if (matched.length !== rows.length) pending.push('incomplete-pairs')
  if (Object.values(groups).some(group => group.families < 2)) pending.push('insufficient-families')
  if (arms.some(arm => !exposureCases.some(row => row[arm].used))) pending.push('missing-exposure')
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
