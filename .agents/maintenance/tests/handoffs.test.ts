import assert from 'node:assert/strict'
import { test } from 'node:test'

import { acceptance, conflicts, privacy, recovery } from '../src/handoffs.ts'

const a = 'a'.repeat(64)
const b = 'b'.repeat(64)
test('redaction preview never prints personal values or object keys', () => {
  const result = privacy({ 'me@example.com': [{ token: 'private' }, '/Users/me/project', 'Bearer xyz'] })
  assert.deepEqual(result.findings.map(row => row.kind), ['personal', 'sensitive-field', 'path', 'credential'])
  assert.doesNotMatch(JSON.stringify(result), /me@|private|Users|xyz/)
})
test('only invalidate dependent checks and link independent acceptance to inputs', () => {
  const checks = ['build', 'suite', 'docs'].map((id, i) => ({
    id, inputs: i ? { guide: b } : { src: a }, requires: i === 1 ? ['build'] : [], passed: true
  }))
  const result = recovery({ checks, current: { src: b, guide: b } })
  assert.deepEqual(result.resume, ['build'])
  assert.deepEqual(result.rows.map(row => row.valid), [false, false, true])
  const record = { patch: a, assertion: 'order', control: 'cancel', editor: 'dev', verifier: 'qa', passed: true, controlPassed: true }
  const previous = acceptance(record).binding
  assert.ok(acceptance({ ...record, previous }).valid)
  for (const change of [{ patch: b }, { assertion: 'other' }, { control: 'other' }, { controlPassed: false }]) {
    assert.ok(!acceptance({ ...record, ...change, previous }).valid)
  }
  assert.throws(() => acceptance({ ...record, verifier: 'dev' }))
})
test('shared generated artifacts and entry files have a deterministic order', () => {
  const tasks = ['a', 'b'].map(id => ({ id, files: [id], entries: ['index.ts'], outputs: ['dist/x'] }))
  assert.deepEqual(conflicts({ tasks }).map(row => row.order), [['a', 'b'], ['a', 'b']])
  tasks[0].outputs = ['DIST/']
  assert.equal(conflicts({ tasks }).find(row => row.file === 'dist/x').matches[0].parent, 'dist')
})

test('rebuilding cannot revive stale downstream evidence', () => {
  const build = { id: 'build', attempt: 'first', inputs: { src: a }, passed: true }
  const current = { src: a, tests: b }
  const binding = recovery({ checks: [build], current }).rows[0].binding
  const suite = { id: 'suite', inputs: { tests: b }, requires: ['build'], dependencies: { build: binding }, passed: true }
  const check = () => recovery({ checks: [build, suite], current })
  assert.deepEqual(check().resume, [])
  current.src = b
  assert.deepEqual(check().resume, ['build'])
  build.inputs.src = b
  assert.deepEqual(check().resume, ['suite'])
  suite.dependencies.build = check().rows[0].binding
  assert.deepEqual(check().resume, [])
  build.attempt = 'next'
  assert.deepEqual(check().resume, ['suite'])
})
