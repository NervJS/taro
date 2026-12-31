import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { catalog } from './catalog.ts'
import { privacy } from './handoffs.ts'
import { contentId } from './instructions.ts'
import { reportIndex } from './report.ts'
import { workflow } from './workflows.ts'
import { loadAjv } from './workspace-deps.ts'

import type { Catalog } from './catalog.ts'
import type { Workflows } from './workflows.ts'

type Options = { directory: string, revision: string, index: Catalog, workspace?: string }
type Step = Workflows[string]['steps'][number]
type Evidence = { observation: string, changed?: string[], check?: string, outcome?: 'passed' | 'reproduced' }
type Completion = { step: string, access: Step['access'], actor: string, evidence: Evidence }
type Run = {
  schema: 1
  id: string
  name: string
  definition: string
  revision: string
  goal: string
  files: string[]
  writable: boolean
  owner: string
  version: number
  status: 'running' | 'paused' | 'cancelled' | 'done'
  completed: Completion[]
  reason?: string
  scopeId?: string
  handoff?: { from: string, to: string, note: string }
}
type View = Run & { stale: boolean, current: Step | null }
type Progress = Pick<Run, 'files' | 'completed'>
type Packet = Omit<Run, 'status' | 'writable' | 'reason'> & { hashes?: (string | null)[] }
type Envelope = { packet: Packet, digest: string }
type Receipt = { id: string, version: number, digest: string }
type Formats = { handoff: View, packet: Envelope }
type Reports = {
  list: Pick<Run, 'id' | 'name' | 'owner' | 'status' | 'version'>[]
  archive: (Pick<Run, 'id' | 'status' | 'version'> & { stale: boolean, last: { step: string, outcome?: Evidence['outcome'] } | null })[]
  packet: Envelope
}

const root = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)))
const actions = {
  start: ['name', 'goal', 'files'],
  pause: ['reason'],
  resume: [],
  cancel: ['reason'],
  handoff: ['to', 'note'],
  complete: ['step', 'evidence'],
  packet: [],
  archive: [],
  status: [],
  list: []
}
export type Action = keyof typeof actions
const isAction = (action: string): action is Action => Object.hasOwn(actions, action)
const active = (run: Run) => ['running', 'paused'].includes(run.status)
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const label = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 1024 && !/\p{Cc}/u.test(value)
const canonical = (value: string) => value.normalize('NFC').toLowerCase()
const overlaps = (a: string, b: string) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/')

function paths (files: unknown): string[] {
  assert.ok(Array.isArray(files) && files.length && files.length <= 100 && files.every((file: unknown) =>
    text(file) && !/[\\:*?"<>|]/.test(file) && file.split('/').every(part =>
      part && part !== '.' && part !== '..' && canonical(part) !== '.git')), 'Expected literal repository paths')
  assert.ok(new Set(files.map(canonical)).size === files.length, 'Duplicate scope')
  return files
}

// Bind verification to the declared working files, including uncommitted changes.
function fileHashes (files: string[], workspace: string): [string, string | null][] {
  return files.map(file => {
    const path = join(workspace, file)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return [file, null]
    assert.ok(stat.isFile() && realpathSync(path) === path && stat.size <= 8 * 1024 * 1024, 'Invalid file for verification')
    return [file, contentId(file, readFileSync(path))]
  })
}

function fingerprint (files: string[], workspace: string) {
  return contentId('scope', JSON.stringify(fileHashes(files, workspace)))
}

function schema<Name extends keyof Formats> (name: Name) {
  let validate: (input: unknown) => boolean
  return (input: unknown): input is Formats[Name] => {
    if (!validate) {
      const Ajv = loadAjv()
      const file = new URL(`../../schemas/${name}.schema.json`, import.meta.url)
      validate = new Ajv().compile(JSON.parse(readFileSync(file, 'utf8')))
    }
    return validate(input)
  }
}

const isView = schema('handoff')
const isEnvelope = schema('packet')

function isSnapshot (input: unknown): input is Run {
  // These two fields are computed on read and are never persisted.
  return record(input) && !Object.hasOwn(input, 'stale') && !Object.hasOwn(input, 'current') &&
    isView({ ...input, stale: false, current: null })
}

function checkEvidence (evidence: unknown, step: Step, files: string[]): asserts evidence is Evidence {
  const allowed = ['observation']
  if (step.access === 'edit') allowed.push('changed')
  if (step.access === 'test') allowed.push('check', 'outcome')
  assert.ok(record(evidence) && text(evidence.observation) && Object.keys(evidence).every(key => allowed.includes(key)), 'Invalid evidence')
  if (step.access === 'edit') {
    assert.ok(paths(evidence.changed).every(path => files.includes(path)), 'Change outside declared files')
  }
  if (step.access === 'test') {
    assert.ok(text(evidence.check) && (evidence.outcome === 'passed' || evidence.outcome === 'reproduced'), 'Supply a check and outcome')
  }
}

function complete (run: Progress, flow: Workflows[string], input: { step: unknown, evidence: unknown, actor: string }) {
  const step = flow.steps[run.completed.length]
  assert.ok(step && step.id === input.step, 'Complete the current step first')
  assert.ok((step.requires ?? []).every(id => run.completed.some(item => item.step === id)), 'Missing prerequisite')
  const { evidence } = input
  checkEvidence(evidence, step, run.files)
  if (step.access === 'test') {
    if (step.id === 'reproduce') assert.ok(evidence.outcome === 'reproduced', 'Reproduce the failure before editing')
    if (run.completed.some(item => item.access === 'edit')) {
      assert.ok(!run.completed.some(item => item.access === 'edit' && item.actor === input.actor), 'Hand off to an independent verifier')
      assert.ok(evidence.outcome === 'passed', 'Verification must pass')
    }
  }
  run.completed.push({ step: step.id, access: step.access, actor: input.actor, evidence })
  return step
}

// Recheck two exported status records in memory with the same rules as a live
// session. Do not import their evidence into either host's session directory.
export function compareRuns (input: unknown, index: Catalog) {
  assert.ok(record(input) && isView(input.baseline) && isView(input.candidate), 'Invalid status record')
  const { baseline, candidate } = input
  assert.ok(baseline.id !== candidate.id, 'Supply distinct runs')
  assert.ok(text(baseline.goal) && baseline.goal === candidate.goal && baseline.name === candidate.name &&
    baseline.revision === candidate.revision, 'Different tasks or revisions')
  assert.ok(JSON.stringify(paths(baseline.files)) === JSON.stringify(paths(candidate.files)), 'Different scope')
  const flow = workflow({ name: baseline.name }, index)
  const definition = contentId(flow.name, JSON.stringify(flow))
  for (const run of [baseline, candidate]) {
    assert.ok(!run.stale && run.definition === definition && run.status === 'done' &&
      run.completed.length === flow.steps.length, 'Incomplete or stale run')
    const copy: Progress = { completed: [], files: run.files }
    for (const [i, step] of run.completed.entries()) {
      assert.ok(step.access === flow.steps[i].access, 'Unexpected access')
      complete(copy, flow, step)
    }
    if (flow.steps.some(step => step.access === 'edit')) assert.ok(run.scopeId, 'Missing edit fingerprint')
  }
  const differences = []
  for (const [i, step] of flow.steps.entries()) {
    const a = baseline.completed[i].evidence
    const b = candidate.completed[i].evidence
    for (const key of ['check', 'outcome', 'changed'] as const) {
      if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) differences.push({ step: step.id, field: key })
    }
  }
  if (baseline.scopeId !== candidate.scopeId) differences.push({ field: 'scopeId' })
  return { name: flow.name, steps: flow.steps.length, differences }
}

// Individual immutable snapshots share a sequence across runs. Publish only after the
// complete file is on disk. A competing writer cannot replace the same sequence.
function append (directory: string, sequence: number, run: Run | Receipt) {
  const temp = join(directory, randomUUID() + '.tmp')
  const options = { flag: 'wx', mode: 0o600, flush: true }
  writeFileSync(temp, JSON.stringify(run) + '\n', options)
  try {
    linkSync(temp, join(directory, String(sequence) + '.json'))
  } catch (error) {
    if (record(error) && error.code === 'EEXIST') throw new Error('Concurrent update, reload status')
    throw error
  } finally {
    unlinkSync(temp)
  }
}

// Validate an exported handoff without loading or mutating a recipient's session store.
function inspect (envelope: unknown, { index, revision }: Pick<Options, 'index' | 'revision'>) {
  assert.ok(record(envelope) && Object.keys(envelope).length === 2, 'Unexpected envelope field')
  assert.ok(isEnvelope(envelope) && envelope.digest === contentId('handoff-v1', JSON.stringify(envelope.packet)), 'Damaged handoff')
  const { packet, digest } = envelope
  assert.ok(packet.revision === revision && text(packet.goal) && Number.isSafeInteger(packet.version), 'Wrong revision or invalid run')
  const { hashes } = packet
  if (hashes !== undefined) {
    assert.equal(hashes.length, packet.files.length)
    if (packet.scopeId) assert.equal(contentId('scope', JSON.stringify(packet.files.map((file, i) => [file, hashes[i]]))), packet.scopeId)
  }
  if (packet.handoff !== undefined) {
    const { from, to, note } = packet.handoff
    assert.ok(from !== to && to === packet.owner && text(note), 'Invalid owner change')
  }
  const flow = workflow({ name: packet.name }, index)
  assert.ok(packet.definition === contentId(flow.name, JSON.stringify(flow)), 'Workflow changed')
  assert.ok(packet.completed.length < flow.steps.length, 'No step remaining')
  const state: Progress = { files: paths(packet.files), completed: [] }
  for (const [i, step] of packet.completed.entries()) {
    assert.ok(step.access === flow.steps[i].access, 'Invalid handoff step')
    complete(state, flow, step)
  }
  const next = flow.steps[state.completed.length]
  const editors = state.completed.filter(step => step.access === 'edit')
  assert.ok(editors.length || packet.scopeId === undefined, 'Unexpected edit fingerprint')
  assert.ok(!editors.length || (next.access === 'test' && editors.every(step => step.actor !== packet.owner) &&
    packet.scopeId), 'Hand off to an independent verifier')
  const summary = { id: packet.id, owner: packet.owner, version: packet.version, next, scopeId: packet.scopeId, scopeVerified: false }
  return { summary, packet, digest, flow }
}

export function inspectPacket (envelope: unknown, options: Pick<Options, 'index' | 'revision'>) {
  return inspect(envelope, options).summary
}

export function checkpoint<A extends Action> (action: A, input: unknown, options: Options): A extends keyof Reports ? Reports[A] : View
export function checkpoint (action: string, input: unknown, options: Options): View | Reports[keyof Reports]
export function checkpoint (action: string, input: unknown, { directory, revision, index, workspace = root }: Options): View | Reports[keyof Reports] {
  assert.ok(isAction(action) && record(input), 'Invalid action')
  const keys = ['list', 'archive'].includes(action) ? [] : ['status', 'packet'].includes(action) ? ['id'] : ['id', 'actor', 'version', ...actions[action]]
  assert.ok(Object.keys(input).every(key => keys.includes(key)), 'Unexpected field')
  const runs = new Map<string, Run>()
  let sequence = 0
  if (existsSync(directory)) {
    assert.ok(lstatSync(directory).isDirectory(), 'Invalid checkpoint directory')
    const files = readdirSync(directory).filter(name => /^\d+\.json$/.test(name))
    for (const name of files.sort((a, b) => parseInt(a, 10) - parseInt(b, 10))) {
      const path = join(directory, name)
      assert.ok(lstatSync(path).isFile(), 'Invalid checkpoint')
      const state: unknown = JSON.parse(readFileSync(path, 'utf8'))
      sequence++
      assert.ok(isSnapshot(state) && name === sequence + '.json', 'Invalid checkpoint sequence')
      // File numbers are shared by all runs, but each run starts at version 1.
      assert.equal(state.version, (runs.get(state.id)?.version ?? 0) + 1, 'Invalid checkpoint version in ' + name)
      runs.set(state.id, state)
    }
  }
  if (action === 'archive') {
    return Array.from(runs.values(), state => {
      const flow = workflow({ name: state.name }, index)
      let stale = state.revision !== revision || state.definition !== contentId(flow.name, JSON.stringify(flow))
      try {
        if (state.scopeId && state.scopeId !== fingerprint(paths(state.files), workspace)) stale = true
      } catch { stale = true }
      const last = stale ? null : state.completed.at(-1)
      return { id: state.id, status: state.status, stale, version: state.version, last: last ? { step: last.step, outcome: last.evidence.outcome } : null }
    })
  }
  if (action === 'list') return Array.from(runs.values(), ({ id, name, owner, status, version }) => ({ id, name, owner, status, version }))
  assert.ok(label(input.id), 'Invalid run ID')
  let run = runs.get(input.id)
  assert.ok(action === 'start' ? !run : run, 'Run already exists or missing')
  const name = run?.name ?? input.name
  assert.ok(typeof name === 'string', 'Workflow required')
  const flow = workflow({ name }, index)
  const definition = contentId(flow.name, JSON.stringify(flow))
  let stale = !!run && (run.revision !== revision || run.definition !== definition)
  if (!stale && run?.scopeId) {
    try {
      stale = run.scopeId !== fingerprint(run.files, workspace)
    } catch {
      // Unreadable or replaced files must block verification but still allow cancellation.
      stale = true
    }
  }
  const view = (state: Run) => ({ ...state, stale, current: active(state) && !stale ? flow.steps[state.completed.length] : null })
  if (action === 'status') {
    assert.ok(run)
    return view(run)
  }
  if (action === 'packet') {
    assert.ok(!stale && run?.status === 'running', 'Only export a current, running session')
    const { schema, id, version, owner, goal, name, completed, files, scopeId, handoff } = run
    const hashes = fileHashes(paths(files), workspace).map(([, hash]) => hash)
    const packet = { schema, id, revision, definition, version, owner, goal, name, completed, files, scopeId, handoff, hashes }
    const result = { packet, digest: contentId('handoff-v1', JSON.stringify(packet)) }
    inspectPacket(result, { index, revision })
    return result
  }
  assert.ok(label(input.actor), 'Invalid actor')
  if (action === 'start') {
    assert.ok(text(input.goal) && input.version === undefined, 'Supply a new goal')
    const files = paths(input.files)
    const writable = flow.steps.some(step => step.access === 'edit')
    for (const other of runs.values()) {
      if (active(other) && writable && other.writable) {
        assert.ok(!files.some(a => other.files.some(b => overlaps(canonical(a), canonical(b)))), 'Scope conflict with ' + other.id)
      }
    }
    run = {
      schema: 1,
      id: input.id,
      name: flow.name,
      definition,
      revision,
      goal: input.goal,
      files,
      writable,
      owner: input.actor,
      version: 0,
      status: 'running',
      completed: []
    }
  } else {
    assert.ok(run && active(run) && run.version === input.version && run.owner === input.actor, 'Closed run, stale version or wrong owner')
    assert.ok(!stale || action === 'cancel', 'Revision, workflow or files changed, inspect and restart')
    if (action === 'pause' || action === 'cancel') {
      assert.ok(text(input.reason), 'Supply a reason')
      run.status = action === 'cancel' ? 'cancelled' : 'paused'
      run.reason = input.reason
    } else if (action === 'resume') {
      assert.ok(run.status === 'paused', 'Run is not paused')
      run.status = 'running'
      delete run.reason
    } else if (action === 'handoff') {
      assert.ok(label(input.to) && input.to !== run.owner && text(input.note), 'Supply a different owner and a handoff note')
      run.handoff = { from: run.owner, to: input.to, note: input.note }
      run.owner = input.to
    } else {
      assert.ok(run.status === 'running', 'Resume before completing a step')
      const step = complete(run, flow, { actor: input.actor, step: input.step, evidence: input.evidence })
      if (run.completed.length === flow.steps.length) run.status = 'done'
      if (step.access === 'edit') run.scopeId = fingerprint(run.files, workspace)
    }
  }
  run.version++
  assert.ok(isSnapshot(run), 'Invalid checkpoint')
  if (!existsSync(directory)) mkdirSync(directory, { mode: 0o700 })
  append(directory, sequence + 1, run)
  return view(run)
}

// A receipt acknowledges a version only. The active session is always owned by its sender.
export function receive (envelope: unknown, policy: unknown, options: Options) {
  const { directory, workspace = root } = options
  const { summary, packet, digest, flow } = inspect(envelope, options)
  assert.ok(privacy(packet).clear, 'Redact packet before transfer')
  assert.ok(record(policy), 'Invalid policy')
  const { capabilities } = policy
  assert.ok(Array.isArray(capabilities) && capabilities.every(key => ['read', 'test', 'edit'].includes(key)))
  const handoffs = flow.steps.slice(packet.completed.length).filter(step => !capabilities.includes(step.access)).map(step => step.id)
  const { hashes } = packet
  const files = paths(policy.files)
  assert.ok(hashes && JSON.stringify(files) === JSON.stringify(packet.files), 'Supply independently trusted matching paths')
  const scope = fileHashes(files, workspace).map(([, hash], i) => !hash ? 'missing' : hash === hashes[i] ? 'same' : 'drift')
  const scopeVerified = scope.every(status => status === 'same')
  const result = { ...summary, scope, scopeVerified, handoffs }
  const local = checkpoint('list', {}, options).find(run => run.id === packet.id)
  assert.ok(!local || local.version <= packet.version, 'Local version is newer')
  if (local?.version === packet.version) {
    assert.ok(checkpoint('packet', { id: packet.id }, options).digest === digest, 'Conflicting local session')
  }
  const receipts = join(directory, 'receipts')
  let sequence = 0
  if (existsSync(receipts)) {
    assert.ok(lstatSync(receipts).isDirectory())
    const latest = new Map<string, Receipt>()
    const names = readdirSync(receipts).filter(name => /^\d+\.json$/.test(name))
    for (const name of names.sort((a, b) => parseInt(a, 10) - parseInt(b, 10))) {
      const path = join(receipts, name)
      sequence++
      assert.equal(name, sequence + '.json', 'Invalid receipt sequence')
      assert.ok(lstatSync(path).isFile())
      const entry: unknown = JSON.parse(readFileSync(path, 'utf8'))
      assert.ok(record(entry) && label(entry.id) && typeof entry.version === 'number' && Number.isSafeInteger(entry.version) &&
        entry.version > 0 && typeof entry.digest === 'string' && /^[a-f0-9]{64}$/.test(entry.digest), 'Invalid receipt')
      // A run can skip exports, but each new receipt must advance its version.
      assert.ok(entry.version > (latest.get(entry.id)?.version ?? 0), 'Invalid receipt version in ' + name)
      latest.set(entry.id, { id: entry.id, version: entry.version, digest: entry.digest })
    }
    const last = latest.get(packet.id)
    if (last) {
      assert.ok(last.version < packet.version || (last.version === packet.version && last.digest === digest), 'Stale or conflicting packet')
      if (last.version === packet.version) return { ...result, receipt: scopeVerified ? 'duplicate' : 'blocked' }
    }
  }
  if (!scopeVerified) return { ...result, receipt: 'blocked' }
  mkdirSync(receipts, { recursive: true, mode: 0o700 })
  append(receipts, sequence + 1, { id: packet.id, version: packet.version, digest })
  return { ...result, receipt: 'recorded' }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const git = (...args: string[]) => execFileSync('git', ['rev-parse', ...args], {
      cwd: new URL('../../../', import.meta.url), encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }
    }).trim()
    const input: unknown = JSON.parse(readFileSync(0, 'utf8'))
    const index = catalog(reportIndex())
    const options = {
      directory: join(git('--absolute-git-dir'), 'taro-agent-runs'),
      revision: git('HEAD'),
      index
    }
    const action = process.argv[2]
    const result = action === 'compare' ? compareRuns(input, index)
      : action === 'inspect' ? inspectPacket(input, options)
        : action === 'receive' ? receive(input, JSON.parse(readFileSync(process.argv[3], 'utf8')), options)
          : checkpoint(action, input, options)
    process.stdout.write(JSON.stringify(result) + '\n')
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON' : error instanceof Error ? error.message : 'Unknown error')
    process.exitCode = 1
  }
}
