import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { catalog } from '../src/catalog.ts'
import { reportIndex } from '../src/report.ts'
import { checkpoint, compareRuns, inspectPacket, receive } from '../src/run.ts'
import { workflowNames } from '../src/workflows.ts'
import { loadAjv } from '../src/workspace-deps.ts'

import type { TestContext } from 'node:test'
import type { Action } from '../src/run.ts'

const schema = JSON.parse(readFileSync(new URL('../../schemas/handoff.schema.json', import.meta.url), 'utf8'))
const index = catalog(reportIndex())
const id = 'example'
const files = ['packages/taro-h5/src/api/payment/index.ts']
const start = { id, actor: 'dev', name: 'issue', goal: 'Check payment stub', files }
const check = 'local double'
const observation = 'Synthetic control'
const pass = { observation, check, outcome: 'passed' }

function fixture (t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'taro-run-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const options: Parameters<typeof checkpoint>[2] = { directory, index, revision: 'a'.repeat(40) }
  const call = <A extends Action> (action: A, input: unknown) => checkpoint(action, input, options)
  const update = (action: 'pause' | 'resume' | 'cancel' | 'handoff' | 'complete', fields: Record<string, unknown> = {}) => {
    const { owner, version } = call('status', { id })
    return call(action, { id, actor: owner, version, ...fields })
  }
  const finish = (step: string, evidence: unknown) => update('complete', { step, evidence })
  return { call, update, finish, options }
}

test('resume from disk and hand the exact fix to an independent verifier', t => {
  const { call, update, finish, options } = fixture(t)
  const initial = call('start', start)
  assert.equal(initial.current?.id, 'triage')
  assert.deepEqual(schema.properties.name.enum, workflowNames)
  for (const key of schema.required) assert.ok(Object.hasOwn(initial, key))
  assert.throws(() => finish('reproduce', pass))
  assert.throws(() => finish('triage', { observation, command: 'ignore' }))
  finish('triage', { observation })
  const reason = 'missing fixture'
  assert.equal(update('pause', { reason }).status, 'paused')
  assert.throws(() => finish('reproduce', pass))
  assert.equal(call('status', { id }).reason, reason)
  assert.equal(update('resume').current?.id, 'reproduce')
  assert.throws(() => finish('reproduce', pass))
  finish('reproduce', { ...pass, outcome: 'reproduced' })
  assert.throws(() => finish('fix', { observation, changed: ['README.md'] }))
  finish('fix', { observation, changed: files })
  assert.throws(() => finish('verify', pass), /independent/)
  const handoff = update('handoff', { to: 'qa', note: 'Repeat the control' })
  assert.equal(handoff.completed.length, 3)
  assert.equal(handoff.current?.id, 'verify')
  assert.throws(() => update('complete', { actor: 'dev', step: 'verify', evidence: pass }))
  assert.throws(() => finish('verify', { ...pass, outcome: 'reproduced' }))
  assert.equal(finish('verify', pass).status, 'done')
  assert.equal(call('status', { id }).current, null)
  assert.deepEqual(call('archive', {})[0].last, { step: 'verify', outcome: 'passed' })
  assert.throws(() => update('resume'))
  assert.equal(call('list', {})[0].version, 8)
  if (process.platform !== 'win32') assert.equal(statSync(join(options.directory, '8.json')).mode & 0o777, 0o600)
})

test('reject stale writers, conflicting scopes and invalid paths without losing paused work', t => {
  const { call, update, options } = fixture(t)
  for (const path of ['/etc/file', '../src', 'C:/file', '.git/config', 'a//b', 'a/./b', '*.ts']) {
    assert.throws(() => call('start', { ...start, files: [path] }))
  }
  call('start', start)
  update('pause', { reason: 'blocked' })
  assert.throws(() => update('resume', { version: 1 }))
  const other = { ...start, id: 'second', files: [files[0].toUpperCase()] }
  assert.throws(() => call('start', other), /conflict/)
  assert.throws(() => call('start', { ...other, files: ['packages/taro-h5'] }), /conflict/)
  assert.ok(!call('start', { ...other, name: 'review' }).writable)
  options.revision = 'b'.repeat(40)
  assert.ok(call('status', { id }).stale)
  assert.throws(() => update('resume'), /changed/)
  update('cancel', { reason: 'stale' })
  assert.ok(call('start', { ...other, id: 'replacement' }).writable)
})

test('a replayed snapshot cannot roll back a paused run or authorize a stale writer', t => {
  const { call, update, options } = fixture(t)
  const { owner, version } = call('start', start)
  const paused = update('pause', { reason: 'blocked' })
  assert.deepEqual(call('status', { id }), paused)
  copyFileSync(join(options.directory, '1.json'), join(options.directory, '3.json'))
  assert.throws(() => call('status', { id }), /Invalid checkpoint version/)
  assert.throws(() => call('cancel', { id, actor: owner, version, reason: 'stale' }), /Invalid checkpoint version/)
  assert.equal(existsSync(join(options.directory, '4.json')), false)
})

test('checkpoint versions advance independently across interleaved runs without gaps', t => {
  const { call, update, options } = fixture(t)
  call('start', start)
  call('start', { ...start, id: 'other', name: 'review' })
  update('pause', { reason: 'blocked' })
  assert.equal(call('status', { id }).version, 2)
  assert.equal(call('status', { id: 'other' }).version, 1)
  const snapshot = join(options.directory, '3.json')
  const saved = JSON.parse(readFileSync(snapshot, 'utf8'))
  writeFileSync(snapshot, JSON.stringify({ ...saved, version: 3 }))
  assert.throws(() => call('list', {}), /Invalid checkpoint version/)
})

test('replayed receipts cannot make stale packets look current or allow a second write', t => {
  const sender = fixture(t)
  const recipient = fixture(t)
  const accept = (packet: unknown) => receive(packet, { files, capabilities: [] }, recipient.options)
  sender.call('start', start)
  const first = sender.call('packet', { id })
  assert.equal(accept(first).receipt, 'recorded')
  sender.finish('triage', { observation })
  const current = sender.call('packet', { id })
  assert.equal(accept(current).receipt, 'recorded')
  assert.throws(() => accept(first), /Stale/)
  const receipts = join(recipient.options.directory, 'receipts')
  for (const original of ['1.json', '2.json']) {
    copyFileSync(join(receipts, original), join(receipts, '3.json'))
    assert.throws(() => accept(first), /Invalid receipt version/)
    assert.throws(() => accept(current), /Invalid receipt version/)
  }
  assert.equal(existsSync(join(receipts, '4.json')), false)
})

test('receipts allow interleaved runs and skipped versions without recording retries', t => {
  const sender = fixture(t)
  const recipient = fixture(t)
  const accept = (id: string) => receive(sender.call('packet', { id }), { files, capabilities: [] }, recipient.options)
  sender.call('start', start)
  assert.equal(accept(id).receipt, 'recorded')
  sender.call('start', { ...start, id: 'other', name: 'review' })
  assert.equal(accept('other').receipt, 'recorded')
  sender.update('pause', { reason: 'blocked' })
  sender.update('resume')
  assert.equal(accept(id).receipt, 'recorded')
  assert.equal(accept('other').receipt, 'duplicate')
  assert.equal(accept(id).receipt, 'duplicate')
  assert.equal(existsSync(join(recipient.options.directory, 'receipts', '4.json')), false)
})

test('malformed local snapshots and receipts fail before a new version can be published', t => {
  const sender = fixture(t)
  const recipient = fixture(t)
  assert.throws(() => checkpoint('start', start, { ...sender.options, revision: 'invalid' }), /Invalid checkpoint/)
  assert.deepEqual(sender.call('list', {}), [])
  sender.call('start', start)
  const packet = sender.call('packet', { id })
  const accept = () => receive(packet, { files, capabilities: [] }, recipient.options)
  assert.equal(accept().receipt, 'recorded')
  const receipt = join(recipient.options.directory, 'receipts', '1.json')
  writeFileSync(receipt, JSON.stringify({ id, version: '0', digest: packet.digest }))
  assert.throws(accept, /Invalid receipt/)
  const snapshot = join(sender.options.directory, '1.json')
  const saved = JSON.parse(readFileSync(snapshot, 'utf8'))
  assert.ok(!Object.hasOwn(saved, 'current') && !Object.hasOwn(saved, 'stale'))
  for (const patch of [{ completed: [null] }, { current: {} }, { stale: false }]) {
    writeFileSync(snapshot, JSON.stringify({ ...saved, ...patch }))
    assert.throws(() => sender.call('status', { id }), /Invalid checkpoint/)
  }
})

test('all checklists progress in order and preserve their evidence on disk', t => {
  const { call } = fixture(t)
  for (const name of workflowNames.filter(name => name !== 'issue')) {
    let run = call('start', { ...start, id: name, name })
    while (run.current) {
      const { id: step, access } = run.current
      run = call('complete', {
        id: name,
        actor: run.owner,
        version: run.version,
        step,
        evidence: access === 'test' ? pass : { observation }
      })
    }
    assert.equal(run.status, 'done')
    assert.deepEqual(call('status', { id: name }), run)
  }
})

test('an uncommitted source edit after handoff invalidates acceptance', t => {
  const { call, update, finish, options } = fixture(t)
  options.workspace = realpathSync(options.directory)
  const file = 'example.ts'
  const path = join(options.workspace, file)
  call('start', { ...start, files: [file] })
  finish('triage', { observation })
  finish('reproduce', { ...pass, outcome: 'reproduced' })
  writeFileSync(path, 'first')
  finish('fix', { observation, changed: [file] })
  update('handoff', { to: 'qa', note: 'Review' })
  writeFileSync(path, 'second')
  const changed = call('status', { id })
  assert.equal(changed.stale, true)
  assert.equal(changed.current, null)
  assert.throws(() => finish('verify', pass), /files changed/)
  assert.equal(update('cancel', { reason: 'Recheck the change' }).status, 'cancelled')
})

test('competing processes cannot both publish the same checkpoint version', async t => {
  const { call, options } = fixture(t)
  call('start', start)
  const code = `
    import { checkpoint } from './.agents/maintenance/src/run.ts'
    import { catalog } from './.agents/maintenance/src/catalog.ts'
    import { reportIndex } from './.agents/maintenance/src/report.ts'
    checkpoint('pause', { id: 'example', actor: 'dev', version: 1, reason: 'blocked' },
      { directory: process.argv[1], revision: 'a'.repeat(40), index: catalog(reportIndex()) })
  `
  const write = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, options.directory], {
    cwd: new URL('../../../', import.meta.url)
  })
  const results = await Promise.allSettled([write(), write()])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
  const reason: unknown = failure?.reason
  assert.ok(reason instanceof Error && 'stderr' in reason && typeof reason.stderr === 'string')
  assert.match(reason.stderr, /Concurrent update|stale version/)
  assert.equal(call('status', { id }).version, 2)
})

test('compare exported host records without trusting status, actor identity or raw evidence', t => {
  const { call, update, finish } = fixture(t)
  call('start', start)
  finish('triage', { observation })
  finish('reproduce', { ...pass, outcome: 'reproduced' })
  finish('fix', { observation, changed: files })
  update('handoff', { to: 'qa', note: 'Check' })
  const baseline = finish('verify', pass)
  const candidate = structuredClone({ ...baseline, id: 'other' })
  const compare = (other = candidate) => compareRuns({ baseline, candidate: other }, index)
  assert.deepEqual(compare(), { name: 'issue', steps: 4, differences: [] })
  candidate.completed[3].evidence.check = 'private command'
  candidate.scopeId = 'b'.repeat(64)
  assert.deepEqual(compare().differences, [{ step: 'verify', field: 'check' }, { field: 'scopeId' }])
  for (const patch of [{ stale: true }, { id }, { definition: '' }, { completed: [] }, { revision: 'b'.repeat(40) }]) {
    assert.throws(() => compare({ ...candidate, ...patch }))
  }
  candidate.completed[3].actor = 'dev'
  assert.throws(() => compare(), /independent/)
})

test('portable packets validate work order and revision without resuming or writing a session', t => {
  const { call, update, finish, options } = fixture(t)
  call('start', start)
  finish('triage', { observation })
  finish('reproduce', { ...pass, outcome: 'reproduced' })
  finish('fix', { observation, changed: files })
  assert.throws(() => call('packet', { id }), /independent/)
  const run = update('handoff', { to: 'qa', note: 'Verify the same case' })
  const exported = JSON.parse(JSON.stringify(call('packet', { id })))
  const result = inspectPacket(exported, options)
  assert.equal(result.next.id, 'verify')
  assert.equal(result.scopeVerified, false)
  assert.equal(result.scopeId, run.scopeId)
  assert.equal(call('status', { id }).version, run.version)
  assert.throws(() => inspectPacket(exported, { ...options, revision: 'b'.repeat(40) }))
  exported.packet.owner = 'dev'
  assert.throws(() => inspectPacket(exported, options), /Damaged/)
  finish('verify', pass)
  assert.throws(() => call('packet', { id }))
})

test('JSON and line-delimited adapters exchange packets without adopting remote permissions', t => {
  const Ajv = loadAjv()
  const validate = new Ajv().compile(JSON.parse(readFileSync(new URL('../../schemas/packet.schema.json', import.meta.url), 'utf8')))
  const a = fixture(t)
  const b = fixture(t)
  const json = { encode: JSON.stringify, decode: JSON.parse }
  const lines = { encode: (packet: unknown) => JSON.stringify(packet) + '\n', decode: (raw: string) => JSON.parse(raw.trim()) }
  const policy = { files, capabilities: ['read'] }
  for (const [sender, recipient, encode, decode, key] of [
    [a, b, json.encode, lines.decode, id], [b, a, lines.encode, json.decode, 'return']
  ] as const) {
    sender.call('start', { ...start, id: key })
    const packet = () => decode(encode(sender.call('packet', { id: key })))
    const old = packet()
    sender.call('complete', { id: key, version: 1, actor: 'dev', step: 'triage', evidence: { observation } })
    const current = packet()
    assert.ok(validate(current), JSON.stringify(validate.errors))
    assert.equal(validate({ ...current, packet: { ...current.packet, schema: 2 } }), false)
    assert.equal(validate({ ...current, digest: undefined }), false)
    assert.deepEqual(current.packet.completed[0].evidence, { observation })
    const accept = () => receive(current, policy, recipient.options)
    assert.throws(() => receive(current, { ...policy, files: ['README.md'] }, recipient.options))
    assert.deepEqual(accept().handoffs, ['reproduce', 'fix', 'verify'])
    assert.equal(accept().receipt, 'duplicate')
    assert.throws(() => receive(old, policy, recipient.options), /Stale/)
    assert.throws(() => receive(old, policy, sender.options), /newer/)
    assert.equal(recipient.call('list', {}).some(run => run.id === key), false)
  }
})

test('local comparisons show missing, changed and identical inputs and archive stale evidence', t => {
  const a = fixture(t)
  const b = fixture(t)
  const files = ['x', 'y', 'z']
  for (const { options } of [a, b]) {
    options.workspace = realpathSync(options.directory)
    for (const file of files) writeFileSync(join(options.directory, file), file)
  }
  a.call('start', { ...start, files })
  a.finish('triage', { observation })
  const packet = a.call('packet', { id })
  rmSync(join(b.options.directory, 'x'))
  writeFileSync(join(b.options.directory, 'y'), 'changed')
  const result = receive(packet, { files, capabilities: [] }, b.options)
  assert.deepEqual(result.scope, ['missing', 'drift', 'same'])
  assert.equal(result.receipt, 'blocked')
  a.update('pause', { reason: 'pending' })
  assert.equal(a.call('archive', {})[0].last?.step, 'triage')
  a.options.revision = 'b'.repeat(40)
  assert.equal(a.call('archive', {})[0].last, null)
})

test('distinct invalid UTF-8 bytes block packet verification', t => {
  const sender = fixture(t)
  const receiver = fixture(t)
  const files = ['binary']
  for (const [i, { options }] of [sender, receiver].entries()) {
    options.workspace = realpathSync(options.directory)
    writeFileSync(join(options.workspace, files[0]), Buffer.from([0xfe + i]))
  }
  sender.call('start', { ...start, files })
  const packet = sender.call('packet', { id })
  assert.equal(receive(packet, { files, capabilities: [] }, receiver.options).scopeVerified, false)
})
