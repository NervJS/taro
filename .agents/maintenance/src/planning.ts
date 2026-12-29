import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { tasks } from './catalog.ts'
import { contentId, knownIds, matchingInstructions, validationPlan } from './instructions.ts'
import { testFile } from './test-files.ts'

const decisions: [heading: string, pattern: RegExp][] = [
  ['Watch dependencies', /miniPlugin\.ts|mini-e2e\.spec/i],
  ['Shared runtime', /shared-runtime|taro-cli\/src\/presets\/commands\/build\.ts/],
  ['Event lifetime', /taro-runtime\/(src\/dom\/event|tests\/event)/],
  ['React hot reload', /react-meta|taro-framework-react\/src\/runtime/],
  ['Generated projects', /crates\/(native_binding|taro_init)\/|taro-cli\/(templates|src\/create)\//],
  ['Platform support', /packages\/(taro\/types\/api|taro-api\/|taro-platform-|taro-h5\/src\/api|shared\/src\/native-apis)/],
  ['Runner selection', /packages\/(taro-(?:webpack5|vite|rspack)-runner|taro-runner-utils|taro-service\/src\/platform-plugin-base|taro\/types\/compile)/]
]

export function decisionNotes (source: string) {
  return new Map(source.replaceAll('\r\n', '\n').split('\n## ').slice(1).map(section => {
    const [heading, ...body] = section.split('\n')
    return [heading, body.join('\n').trim()]
  }))
}

const notes = decisionNotes(readFileSync(new URL('../docs/decisions.md', import.meta.url), 'utf8'))

function validate (files: string[]) {
  assert.ok(Array.isArray(files) && files.length && files.every(path => typeof path === 'string' && path.trim()),
    'Supply changed paths')
  return [...new Set(files)]
}

const priority: Record<string, string[]> = {
  api: ['Platform support'],
  compiler: ['Runner selection', 'Watch dependencies', 'Shared runtime'],
  rspack: ['Runner selection', 'Watch dependencies'],
  build: ['Runner selection', 'Generated projects'],
  performance: ['Watch dependencies', 'Event lifetime']
}

type ContextInput = { files: string[], limit?: number, task?: string, maxBytes?: number, seen?: string[] }
type Note = { heading: string, guidance: string, id?: string }
type Context<Entry = Note> = {
  instructions: string[]
  source: string
  selected: Entry[]
  deferred: string[]
  unmatched: string[]
  reused?: string[]
}

type Incremental = { task: string } | { maxBytes: number } | { seen: string[] }
type Measure = (result: Context) => number

export function contextReport (input: ContextInput & Incremental, sizeOf?: Measure): Context<Note & { id: string }> & { reused: string[] }
export function contextReport (input: ContextInput, sizeOf?: Measure): Context
export function contextReport ({ files, limit = 3, task, maxBytes, seen }: ContextInput,
  sizeOf = (result: Context) => Buffer.byteLength(JSON.stringify(result))) {
  assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= decisions.length, 'Expected 1–7 decision notes')
  assert.ok(task === undefined || (typeof task === 'string' && Object.hasOwn(tasks, task)), 'Unknown task')
  assert.ok(maxBytes === undefined || (Number.isSafeInteger(maxBytes) && maxBytes > 0), 'Invalid byte budget')
  const known = knownIds(seen === undefined ? [] : seen)
  const paths = validate(files)
  const { steps, unmatched } = matchingInstructions(paths)
  const preferred = task ? priority[task] ?? [] : []
  const matches = decisions.map(([heading, pattern]) => ({
    heading,
    preferred: preferred.includes(heading),
    hits: paths.filter(path => pattern.test(path)).length
  })).filter(item => item.hits)
  // Keep the historical order for untargeted calls and as the final tie-breaker.
  if (task) matches.sort((a, b) => Number(b.preferred) - Number(a.preferred) || b.hits - a.hits)

  const result: Context = {
    instructions: steps.map(step => step.instructions),
    source: '.agents/maintenance/docs/decisions.md',
    selected: [],
    deferred: [],
    unmatched
  }
  const incremental = task !== undefined || maxBytes !== undefined || seen !== undefined
  const pending: Note[] = []
  if (incremental) result.reused = []
  for (const { heading } of matches) {
    const guidance = notes.get(heading)
    assert.ok(guidance, 'Missing decision ' + heading)
    const id = contentId(heading, guidance)
    if (result.reused && known.has(id)) result.reused.push(heading)
    else pending.push({ heading, guidance, ...(incremental && { id }) })
  }
  // Reserve space for the complete index. Never truncate instructions or a note.
  result.deferred = pending.map(note => note.heading)
  const fits = () => maxBytes === undefined || sizeOf(result) <= maxBytes
  assert.ok(fits(), 'Budget too small for the required context index')
  for (const note of pending) {
    if (result.selected.length >= limit) break
    const index = result.deferred.indexOf(note.heading)
    result.deferred.splice(index, 1)
    result.selected.push(note)
    if (!fits()) {
      result.selected.pop()
      result.deferred.splice(index, 0, note.heading)
    }
  }
  return result
}

const surfaces: [area: string, pattern: RegExp, check: string][] = [
  ['public-contract', /^(?:packages\/[^/]+\/types\/|packages\/[^/]+\/package\.json$|package\.json$)/,
    'Compare public types, exports, peer ranges and engines. Document old and new usage.'],
  ['compiler', /^packages\/taro-(?:runner-utils|helper|loader|service|(?:webpack5|rspack|vite)-runner)\//,
    'Check emitted paths and runner selection. Rebuild shared consumers and verify a second runner.'],
  ['runtime', /^packages\/(?:shared|taro-runtime|taro-framework-[^/]+|taro-react)\//,
    'Verify updates and events in two consumers, including cleanup after remount.'],
  ['platform', /^packages\/taro-(?:platform-[^/]+|h5|api|router(?:-rn)?|runtime-rn|components[^/]*|rn[^/]*)\//,
    'Compare API support and host behavior. Record simulated and device checks separately.'],
  ['generator', /^(?:crates\/(?:native_binding|taro_init)\/|packages\/taro-cli\/)/,
    'Generate a disposable app and compare dependencies, configuration and first build.'],
  ['native', /^(?:crates\/|npm\/|Cargo\.)/,
    'Check the loaded host binding or SWC plugin on each affected target.'],
  ['dependencies', /^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|Cargo.lock|packages\/[^/]+\/package\.json)$/,
    'Review lockfile changes, minimum tool versions and a clean install.']
]

export function isProductionPath (path: string) {
  return !/^(?:\.agents|\.github)\/|\.md$/i.test(path) &&
    !/(?:^|\/)(?:tests?|__tests__|__snapshots__|__mocks__|__fixtures__)\//i.test(path) &&
    !testFile.test(path.toLowerCase())
}

export function releaseReport ({ files }: { files: string[] }) {
  const production = validate(files).filter(isProductionPath)
  const plan = validationPlan(production)
  const risks = []
  const flagged = new Set<string>()
  for (const [area, pattern, check] of surfaces) {
    const paths = production.filter(path => pattern.test(path))
    if (!paths.length) continue
    paths.forEach(path => flagged.add(path))
    risks.push({ area, check, count: paths.length, example: paths[0] })
  }
  const targets = new Set<string>()
  for (const path of production) {
    const adapter = /^packages\/taro-platform-([^/]+)\//.exec(path)
    if (adapter) targets.add(adapter[1])
    if (/^packages\/taro-(?:h5|router)\//.test(path)) targets.add('h5')
    if (/^packages\/taro-(?:rn|(?:components|router|runtime)-rn)(?:-|\/)/.test(path)) targets.add('rn')
  }
  return {
    explicitTargets: [...targets].sort(),
    risks,
    downstream: plan.downstream,
    suites: plan.packageSuites,
    inspect: production.filter(path => !flagged.has(path))
  }
}
