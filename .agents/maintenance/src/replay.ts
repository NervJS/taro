import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

import { describe, discover } from './catalog.ts'
import { evaluate, replayCases } from './evaluation.ts'
import { contentId } from './instructions.ts'

function select (ids = replayCases.map(item => item.id)) {
  assert.ok(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length, 'Supply distinct case IDs')
  const selected = replayCases.filter(item => ids.includes(item.id))
  assert.equal(selected.length, ids.length, 'Unknown case')
  return selected
}

// Only use revisions from the answer key. Never fetch, switch trees or run historical code.
function git (...args: string[]) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: new URL('../../../', import.meta.url),
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

function localBase ({ revision, source, test }: typeof replayCases[number]) {
  let base, files
  try {
    base = git('rev-parse', '--verify', revision + '^1').trim()
    files = git('diff-tree', '--no-commit-id', '--no-renames', '--name-only', '-r', base, revision).trim().split('\n')
  } catch {
    return null
  }
  assert.ok(source.every(file => files.includes(file)) && test.every(file => files.includes(file)), 'Case no longer matches its fix')
  return base
}

export function replay (input: { ids?: string[] }) {
  const { ids, ...extra } = input
  assert.ok(!Array.isArray(input) && typeof input === 'object' && !Object.keys(extra).length, 'Supply only case IDs')
  const pool = select(ids)
  const cases = pool.map(item => {
    const { id, symptom, causes, issue } = item
    return { id, symptom, causes, issue, base: localBase(item) }
  })
  const unavailable = cases.filter(item => !item.base).map(item => item.id)
  const guides = discover([], []).skills.map(({ name }) => describe({ kind: 'skill', name }))
  const suite = contentId('taro-replay-v1', JSON.stringify({ pool, cases, guides }))
  return { suite, cases, unavailable }
}

// Let a blind reader request a slice without seeing the fix diff or the current checkout.
type SourceWindow = { id: string, file: string, start?: number, limit?: number }
export function replaySource ({ id, file, start = 1, limit = 60, ...extra }: SourceWindow) {
  assert.ok(!Object.keys(extra).length && typeof file === 'string' && file.length <= 512 &&
    /^(packages|crates|tests)\/[\w./-]+\.(?:[cm]?[jt]sx?|rs)$/.test(file) &&
    file.split('/').every(part => part && part !== '.' && part !== '..'), 'Invalid historical source path')
  assert.ok(Number.isSafeInteger(start) && start > 0 && Number.isInteger(limit) && limit > 0 && limit <= 100, 'Invalid source window')
  const base = localBase(select([id])[0])
  assert.ok(base, 'Base revision unavailable')
  let body
  try {
    body = git('cat-file', 'blob', base + ':' + file)
  } catch {
    throw new Error('Source unavailable at base revision')
  }
  const lines = body.split(/\r?\n/)
  assert.ok(start <= lines.length, 'Window outside source')
  const text = lines.slice(start - 1, start - 1 + limit).join('\n')
  assert.ok(Buffer.byteLength(text) <= 32768, 'Reduce the source window')
  return { id, base, file, start, lines: lines.length, text, bytes: Buffer.byteLength(text) }
}

const label = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(value)
const fields = ['host', 'model', 'tools', 'settings', 'context'] as const
const dimensions = ['source', 'cause', 'test'] as const
type Answer = Required<Parameters<typeof evaluate>[0][number]> & { bytes: number }
type Run = Record<typeof fields[number], string> & { suite: string, guidance: string[], answers: Answer[] }
type Experiment = { axis: 'guidance' | 'context' | 'host', ids?: string[], baseline: Run, candidate: Run }
type Diagnosis = ReturnType<typeof evaluate>['results'][number]['correct']
type Comparison = {
  id: string
  outcome: 'both-pass' | 'both-miss' | 'gain' | 'regression'
  disagreements: (keyof Diagnosis)[]
  baseline: Diagnosis
  candidate: Diagnosis
  byteDelta: number
}

function score (run: Run, suite: string, pool: typeof replayCases) {
  assert.ok(run?.suite === suite && fields.every(field => label(run[field])), 'Missing or incompatible run metadata')
  assert.ok(Object.keys(run).every(key => [...fields, 'suite', 'guidance', 'answers'].includes(key)), 'Unknown run setting')
  const names = discover([], []).skills.map(skill => skill.name)
  assert.ok(Array.isArray(run.guidance) && new Set(run.guidance).size === run.guidance.length &&
    run.guidance.every(name => names.includes(name)), 'Supply distinct catalog skills')
  const { results } = evaluate(run.answers, pool)
  for (const answer of run.answers) {
    assert.ok(Number.isSafeInteger(answer.bytes) && answer.bytes > 0 && answer.bytes <= 1e9, 'Supply measured UTF-8 input bytes')
    assert.ok([answer.source, answer.test].every(path => typeof path === 'string' && path.trim()) &&
      Number.isInteger(answer.cause) && answer.cause >= 1 && answer.cause <= 3, 'Invalid diagnosis')
  }
  const answers = new Map(run.answers.map(item => [item.id, item]))
  return { results, answers, guidance: [...run.guidance].sort().join(',') }
}

// Compare the same task on the same base. Only one declared experimental axis may vary.
export function experiment ({ axis, ids, baseline, candidate, ...extra }: Experiment) {
  assert.ok(!Object.keys(extra).length, 'Unknown experiment setting')
  assert.ok(['guidance', 'context', 'host'].includes(axis), 'Choose one comparison axis')
  const pool = select(ids)
  const { suite, unavailable } = replay({ ids })
  assert.ok(!unavailable.length, 'Base revisions unavailable')
  const before = score(baseline, suite, pool)
  const after = score(candidate, suite, pool)
  for (const key of fields) assert.ok((baseline[key] !== candidate[key]) === (key === axis), 'Unexpected difference in ' + key)
  assert.ok((before.guidance !== after.guidance) === (axis === 'guidance'), 'Unexpected skill selection')
  const missing = []
  const comparisons: Comparison[] = []
  let baselineBytes = 0
  let candidateBytes = 0
  for (const [i, { id }] of pool.entries()) {
    const left = before.answers.get(id)
    const right = after.answers.get(id)
    if (!left || !right) {
      missing.push({ id, baseline: !left, candidate: !right })
      continue
    }
    const a = before.results[i]
    const b = after.results[i]
    baselineBytes += left.bytes
    candidateBytes += right.bytes
    const disagreements = dimensions.filter(key => left[key] !== right[key])
    const outcome = a.passed === b.passed ? (a.passed ? 'both-pass' : 'both-miss') : b.passed ? 'gain' : 'regression'
    comparisons.push({ id, outcome, disagreements, baseline: a.correct, candidate: b.correct, byteDelta: right.bytes - left.bytes })
  }
  const count = (outcome: Comparison['outcome']) => comparisons.filter(row => row.outcome === outcome).length
  const paired = comparisons.length
  const gains = count('gain')
  const regressions = count('regression')
  const cost = (key: 'baseline' | 'candidate', bytes: number, passed: number) => ({
    bytes,
    diagnosed: comparisons.filter(row => row[key].source && row[key].cause).length,
    passed,
    bytesPerPass: passed ? bytes / passed : null
  })
  return {
    suite,
    axis,
    total: pool.length,
    paired,
    missing,
    complete: paired === pool.length,
    gains,
    regressions,
    exactAgreement: paired ? comparisons.filter(row => !row.disagreements.length).length / paired : null,
    baseline: cost('baseline', baselineBytes, count('both-pass') + regressions),
    candidate: cost('candidate', candidateBytes, count('both-pass') + gains),
    comparisons
  }
}
