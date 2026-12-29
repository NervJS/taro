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
const active = run => ['running', 'paused'].includes(run.status)
const label = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)
const text = value => typeof value === 'string' && value.trim() && value.length <= 1024 && !/\p{Cc}/u.test(value)
const canonical = value => value.normalize('NFC').toLowerCase()
const overlaps = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/')

function paths (files) {
  assert.ok(Array.isArray(files) && files.length && files.length <= 100 && files.every(file =>
    text(file) && !/[\\:*?"<>|]/.test(file) && file.split('/').every(part =>
      part && part !== '.' && part !== '..' && canonical(part) !== '.git')), 'Expected literal repository paths')
  assert.ok(new Set(files.map(canonical)).size === files.length, 'Duplicate scope')
  return files
}

// Bind verification to the declared working files, including uncommitted changes.
function fileHashes (files, workspace) {
  return files.map(file => {
    const path = join(workspace, file)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return [file, null]
    assert.ok(stat.isFile() && realpathSync(path) === path && stat.size <= 8 * 1024 * 1024, 'Invalid file for verification')
    return [file, contentId(file, readFileSync(path))]
  })
}

function fingerprint (files, workspace) {
  return contentId('scope', JSON.stringify(fileHashes(files, workspace)))
}

function complete (run, flow, input) {
  const step = flow.steps[run.completed.length]
  assert.ok(step && step.id === input.step, 'Complete the current step first')
  assert.ok((step.requires ?? []).every(id => run.completed.some(item => item.step === id)), 'Missing prerequisite')
  const evidence = input.evidence
  const allowed = ['observation']
  if (step.access === 'edit') allowed.push('changed')
  if (step.access === 'test') allowed.push('check', 'outcome')
  assert.ok(text(evidence?.observation) && Object.keys(evidence).every(key => allowed.includes(key)), 'Invalid evidence')
  if (step.access === 'edit') {
    assert.ok(paths(evidence.changed).every(path => run.files.includes(path)), 'Change outside declared files')
  }
  if (step.access === 'test') {
    assert.ok(text(evidence.check) && ['passed', 'reproduced'].includes(evidence.outcome), 'Supply a check and outcome')
    if (step.id === 'reproduce') assert.ok(evidence.outcome === 'reproduced', 'Reproduce the failure before editing')
    if (run.completed.some(item => item.access === 'edit')) {
      assert.ok(!run.completed.some(item => item.access === 'edit' && item.actor === input.actor), 'Hand off to an independent verifier')
      assert.ok(evidence.outcome === 'passed', 'Verification must pass')
    }
  }
  run.completed.push({ step: step.id, access: step.access, actor: input.actor, evidence })
  if (run.completed.length === flow.steps.length) run.status = 'done'
}

// Recheck two exported status records in memory with the same rules as a live
// session. Do not import their evidence into either host's session directory.
export function compareRuns ({ baseline, candidate }: any, index) {
  assert.ok(label(baseline?.id) && label(candidate?.id) && baseline.id !== candidate.id, 'Supply distinct runs')
  assert.ok(text(baseline.goal) && baseline.goal === candidate.goal && baseline.name === candidate.name &&
    typeof baseline.revision === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseline.revision) && baseline.revision === candidate.revision, 'Different tasks or revisions')
  assert.ok(JSON.stringify(paths(baseline.files)) === JSON.stringify(paths(candidate.files)), 'Different scope')
  const flow = workflow({ name: baseline.name }, index)
  const definition = contentId(flow.name, JSON.stringify(flow))
  for (const run of [baseline, candidate]) {
    assert.ok(run.schema === 1 && run.stale === false && run.definition === definition && run.status === 'done' &&
      Array.isArray(run.completed) && run.completed.length === flow.steps.length, 'Incomplete or stale run')
    const copy = { completed: [], files: run.files }
    for (const [i, step] of run.completed.entries()) {
      assert.ok(label(step.actor) && step.access === flow.steps[i].access, 'Unexpected actor or access')
      complete(copy, flow, step)
    }
    if (flow.steps.some(step => step.access === 'edit')) assert.match(run.scopeId, /^[a-f0-9]{64}$/)
  }
  const differences = []
  for (const [i, step] of flow.steps.entries()) {
    const a = baseline.completed[i].evidence
    const b = candidate.completed[i].evidence
    for (const key of ['check', 'outcome', 'changed']) {
      if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) differences.push({ step: step.id, field: key })
    }
  }
  if (baseline.scopeId !== candidate.scopeId) differences.push({ field: 'scopeId' })
  return { name: flow.name, steps: flow.steps.length, differences }
}

// Individual immutable snapshots share a sequence across runs. Publish only after the
// complete file is on disk. A competing writer cannot replace the same sequence.
function append (directory, sequence, run) {
  const temp = join(directory, randomUUID() + '.tmp')
  writeFileSync(temp, JSON.stringify(run) + '\n', { flag: 'wx', mode: 0o600, flush: true } as any)
  try {
    linkSync(temp, join(directory, String(sequence) + '.json'))
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Concurrent update, reload status')
    throw error
  } finally {
    unlinkSync(temp)
  }
}

// Validate an exported handoff without loading or mutating a recipient's session store.
export function inspectPacket (envelope, { index, revision }) {
  const { packet, digest } = envelope
  assert.ok(Object.keys(envelope).length === 2, 'Unexpected envelope field')
  assert.ok(packet?.schema === 1 && digest === contentId('handoff-v1', JSON.stringify(packet)), 'Damaged handoff')
  assert.ok(packet.revision === revision && label(packet.id) && label(packet.owner) && text(packet.goal) &&
    Number.isSafeInteger(packet.version) && packet.version > 0, 'Wrong revision or invalid run')
  assert.ok(Object.keys(packet).every(key => ['schema', 'id', 'revision', 'definition', 'version', 'owner', 'goal', 'name',
    'completed', 'files', 'scopeId', 'handoff', 'hashes'].includes(key)), 'Unexpected packet field')
  if (packet.hashes !== undefined) {
    assert.ok(Array.isArray(packet.hashes) && packet.hashes.length === packet.files.length &&
      packet.hashes.every(value => value === null || (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))))
    if (packet.scopeId) assert.equal(contentId('scope', JSON.stringify(packet.files.map((file, i) => [file, packet.hashes[i]]))), packet.scopeId)
  }
  if (packet.handoff !== undefined) {
    const { from, to, note } = packet.handoff
    assert.ok(Object.keys(packet.handoff).length === 3 && label(from) && from !== to && to === packet.owner && text(note), 'Invalid owner change')
  }
  const flow = workflow({ name: packet.name }, index)
  assert.ok(packet.definition === contentId(flow.name, JSON.stringify(flow)), 'Workflow changed')
  assert.ok(Array.isArray(packet.completed) && packet.completed.length < flow.steps.length, 'No step remaining')
  const state = { files: paths(packet.files), completed: [] }
  for (const [i, step] of packet.completed.entries()) {
    assert.ok(Object.keys(step).length === 4 && label(step.actor) && step.access === flow.steps[i].access, 'Invalid handoff step')
    complete(state, flow, step)
  }
  const next = flow.steps[state.completed.length]
  const editors = state.completed.filter(step => step.access === 'edit')
  assert.ok(editors.length || packet.scopeId === undefined, 'Unexpected edit fingerprint')
  assert.ok(!editors.length || (next.access === 'test' && editors.every(step => step.actor !== packet.owner) &&
    typeof packet.scopeId === 'string' && /^[a-f0-9]{64}$/.test(packet.scopeId)), 'Hand off to an independent verifier')
  return { id: packet.id, owner: packet.owner, version: packet.version, next, scopeId: packet.scopeId, scopeVerified: false }
}

export function checkpoint (action, input, { directory, revision, index, workspace = root }) {
  assert.ok(Object.hasOwn(actions, action) && input && typeof input === 'object' && !Array.isArray(input), 'Invalid action')
  const keys = ['list', 'archive'].includes(action) ? [] : ['status', 'packet'].includes(action) ? ['id'] : ['id', 'actor', 'version', ...actions[action]]
  assert.ok(Object.keys(input).every(key => keys.includes(key)), 'Unexpected field')
  const runs = new Map()
  let sequence = 0
  if (existsSync(directory)) {
    assert.ok(lstatSync(directory).isDirectory(), 'Invalid checkpoint directory')
    const files = readdirSync(directory).filter(name => /^\d+\.json$/.test(name))
    for (const name of files.sort((a, b) => parseInt(a, 10) - parseInt(b, 10))) {
      const path = join(directory, name)
      assert.ok(lstatSync(path).isFile(), 'Invalid checkpoint')
      const state = JSON.parse(readFileSync(path, 'utf8'))
      sequence++
      assert.ok(state.schema === 1 && name === sequence + '.json', 'Invalid checkpoint sequence')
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
  const flow = workflow({ name: run?.name ?? input.name }, index)
  assert.ok(flow.steps, 'Workflow required')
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
  const view = () => ({ ...run, stale, current: active(run) && !stale ? flow.steps[run.completed.length] : null })
  if (action === 'status') return view()
  if (action === 'packet') {
    assert.ok(!stale && run.status === 'running', 'Only export a current, running session')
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
    assert.ok(active(run) && run.version === input.version && run.owner === input.actor, 'Closed run, stale version or wrong owner')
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
      complete(run, flow, input)
      if (run.completed.at(-1).access === 'edit') run.scopeId = fingerprint(run.files, workspace)
    }
  }
  run.version++
  if (!existsSync(directory)) mkdirSync(directory, { mode: 0o700 })
  append(directory, sequence + 1, run)
  return view()
}

// A receipt acknowledges a version only. The active session is always owned by its sender.
export function receive (envelope, { files, capabilities }, options) {
  const { directory, workspace = root, index } = options
  const { packet, digest } = envelope
  const state = inspectPacket(envelope, options)
  assert.ok(privacy(packet).clear, 'Redact packet before transfer')
  assert.ok(Array.isArray(capabilities) && capabilities.every(key => ['read', 'test', 'edit'].includes(key)))
  const flow = workflow({ name: packet.name }, index)
  const handoffs = flow.steps.slice(packet.completed.length).filter(step => !capabilities.includes(step.access)).map(step => step.id)
  assert.ok(packet.hashes && JSON.stringify(paths(files)) === JSON.stringify(packet.files), 'Supply independently trusted matching paths')
  const scope = fileHashes(files, workspace).map(([, hash], i) => !hash ? 'missing' : hash === packet.hashes[i] ? 'same' : 'drift')
  const scopeVerified = scope.every(status => status === 'same')
  const result = { ...state, scope, scopeVerified, handoffs }
  const local = checkpoint('list', {}, options).find(run => run.id === packet.id)
  assert.ok(!local || local.version <= packet.version, 'Local version is newer')
  if (local?.version === packet.version) {
    assert.ok(checkpoint('packet', { id: packet.id }, options).digest === digest, 'Conflicting local session')
  }
  const receipts = join(directory, 'receipts')
  let sequence = 0
  if (existsSync(receipts)) {
    assert.ok(lstatSync(receipts).isDirectory())
    for (const name of readdirSync(receipts).filter(name => /^\d+\.json$/.test(name)).sort((a, b) => parseInt(b) - parseInt(a))) {
      const path = join(receipts, name)
      sequence = Math.max(sequence, parseInt(name))
      assert.ok(lstatSync(path).isFile())
      const last = JSON.parse(readFileSync(path, 'utf8'))
      if (last.id !== packet.id) continue
      assert.ok(last.version < packet.version || (last.version === packet.version && last.digest === digest), 'Stale or conflicting packet')
      if (last.version === packet.version) return { ...result, receipt: scopeVerified ? 'duplicate' : 'blocked' }
      break
    }
  }
  if (!scopeVerified) return { ...result, receipt: 'blocked' }
  mkdirSync(receipts, { recursive: true, mode: 0o700 })
  append(receipts, sequence + 1, { id: packet.id, version: packet.version, digest })
  return { ...result, receipt: 'recorded' }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const git = (...args) => execFileSync('git', ['rev-parse', ...args], {
      cwd: new URL('../../../', import.meta.url), encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }
    }).trim()
    const input = JSON.parse(readFileSync(0, 'utf8'))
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
    console.error(error instanceof SyntaxError ? 'Invalid JSON' : error.message)
    process.exitCode = 1
  }
}
