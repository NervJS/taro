import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { describe, route } from '../src/catalog.ts'
import { contextReport } from '../src/planning.ts'
import { validateWorkflows, workflow } from '../src/workflows.ts'
import { loadYaml } from '../src/workspace-deps.ts'

import type { Catalog, discover } from '../src/catalog.ts'
import type { Workflows } from '../src/workflows.ts'

const root = new URL('../../../', import.meta.url)
const cli = '.agents/maintenance/src/report.ts'
const invoke = (args: string[], input: unknown) => execFileSync(process.execPath, [cli, ...args], {
  cwd: root, encoding: 'utf8', input: JSON.stringify(input)
})
const run = (report: string, input?: unknown) => JSON.parse(invoke(['--json'], { version: 1, report, input })).result
const index: Catalog = run('catalog')
const files = [
  'packages/taro-runner-utils/src/bundler/miniPlugin.ts',
  'packages/taro-h5/src/api/payment/index.ts',
  'packages/taro/types/api/payment/index.d.ts',
  '文档.md'
]

test('compact discovery covers the registry and looks up only trusted entries', () => {
  const small: ReturnType<typeof discover> = run('discover')
  assert.ok(JSON.stringify(small).length < JSON.stringify(index).length / 3)
  assert.deepEqual(small.reports, index.reports.map(item => item.name))
  assert.deepEqual(small.tasks, Object.keys(index.tasks))
  assert.deepEqual(small.roles, index.roles.map(item => item.name))
  assert.deepEqual(small.skills, index.skills.map(({ name, description }) => ({ name, description })))
  for (const { name } of small.skills) {
    const skill = describe({ kind: 'skill', name })
    assert.ok(skill.body && skill.file.endsWith('SKILL.md'))
  }
  assert.deepEqual(run('describe', { kind: 'report', name: 'api' }), index.reports.find(item => item.name === 'api'))
  assert.deepEqual(run('describe', { kind: 'role', name: 'issue-triage' }).capabilities, ['read', 'search', 'read-issue'])
  assert.equal(describe({ kind: 'task', name: 'review' }).role, 'regression-reviewer')
  for (const kind of ['__proto__', 'skill', 'role', 'rule', 'task']) {
    assert.throws(() => describe({ kind, name: '../../AGENTS.md' }))
  }
})

test('summary, on-demand rules and incremental full routes preserve every check', () => {
  const summary = route({ files, detail: 'summary' })
  const full = route({ files })
  assert.ok(JSON.stringify(summary).length < JSON.stringify(full).length / 2)
  assert.deepEqual(summary.steps.map(step => ({ ...step, body: describe({ kind: 'rule', name: step.area }).body })), full.steps)
  const seen = [describe({ kind: 'rule', name: summary.steps[0].area }).id]
  const next = route({ files, seen })
  assert.equal(next.steps[0].reused, true)
  assert.ok(!Object.hasOwn(next.steps[0], 'body'))
  assert.equal(next.steps[1].body, full.steps[1].body)
  assert.deepEqual(route({ files, seen: ['0'.repeat(64)] }).steps.map(step => step.body), full.steps.map(step => step.body))
  assert.deepEqual(next.unmatched, ['文档.md'])
  assert.throws(() => route({ files, detail: 'unknown' }))
  assert.throws(() => route({ files, seen: ['compiler'] }))
})

test('rank by task then distinct path count and reuse only exact notes', () => {
  const first = contextReport({ files, task: 'api', limit: 1 })
  const compiler = contextReport({ files, task: 'compiler', limit: 1 })
  const review = contextReport({ files: [...files, files[0], files[0]], task: 'review' })
  assert.equal(first.selected[0].heading, 'Platform support')
  assert.equal(compiler.selected[0].heading, 'Watch dependencies')
  assert.equal(review.selected[0].heading, 'Platform support')
  const next = contextReport({ files, task: 'api', seen: first.selected.map(note => note.id) })
  assert.deepEqual(next.reused, ['Platform support'])
  assert.deepEqual(next.selected.map(note => note.heading), first.deferred)
  assert.deepEqual(next.instructions, first.instructions)
  assert.throws(() => contextReport({ files, task: '__proto__' }))
  assert.throws(() => contextReport({ files, seen: ['outdated'] }))
})

test('both interfaces honor exact UTF-8 budgets including framing and never drop required paths', () => {
  for (const machine of [true, false]) {
    const request = (input: unknown) => machine
      ? invoke(['--json'], { version: 1, report: 'context', input })
      : invoke(['context', '-'], input)
    const options = { files, task: 'api', limit: 7 }
    const output = request(options)
    const bytes = Buffer.byteLength(output)
    assert.equal(request({ ...options, maxBytes: bytes }), output)
    const smaller = request({ ...options, maxBytes: bytes - 1 })
    assert.ok(Buffer.byteLength(smaller) < bytes)
    const reduced = machine ? JSON.parse(smaller).result : JSON.parse(smaller)
    const all = contextReport(options)
    assert.deepEqual(reduced.instructions, all.instructions)
    assert.deepEqual(reduced.unmatched, all.unmatched)
    assert.ok(reduced.deferred.length > 0)
    assert.equal(reduced.selected.length + reduced.deferred.length, all.selected.length)
    for (const note of reduced.selected) assert.ok(all.selected.some(item => item.guidance === note.guidance))
  }
  for (const maxBytes of [0, 1, 0.5]) assert.throws(() => contextReport({ files, maxBytes }))
  assert.throws(() => run('context', { files, maxBytes: '2000' }))
})

test('each workflow has concrete evidence and rejects invalid references or excess access', () => {
  const yaml = loadYaml()
  const flows: Workflows = yaml.load(readFileSync(new URL('.agents/workflows/maintenance.yml', root), 'utf8'))
  assert.deepEqual(run('workflow', {}).validated, run('discover').workflows)
  assert.equal(Object.keys(flows).length, 7)
  for (const [name, flow] of Object.entries(flows)) assert.deepEqual(workflow({ name }, index), { name, ...flow })
  assert.throws(() => workflow({ name: '__proto__' }, index))
  const unsafe = { name: 'review', command: 'run' }
  assert.throws(() => workflow(unsafe, index), /Unknown workflow field/)
  for (const change of [
    { requires: ['inspect'] }, { requires: ['scope'] }, { id: 'inspect' }, { access: 'test' }, { role: 'compiler-expert' }, { command: 'run' },
    { reports: ['unknown'] }, { evidence: ' ' }, { skill: 'unknown' }
  ]) {
    const bad = structuredClone(flows)
    Object.assign(bad.review.steps[0], change)
    assert.throws(() => validateWorkflows(bad, index))
  }
  const incomplete = structuredClone(flows)
  incomplete.issue.steps.pop()
  assert.throws(() => validateWorkflows(incomplete, index), /Verify changes/)
  const early = structuredClone(flows)
  early.issue.steps.splice(1, 1)
  early.issue.steps[1].requires = ['triage']
  assert.throws(() => validateWorkflows(early, index), /Reproduce/)
  flows.issue.steps[0].access = 'test'
  assert.throws(() => validateWorkflows(flows, index), /Read-only/)
})

test('read one workflow step with handoff boundaries and no unrelated stages', () => {
  const query = { name: 'issue', step: 'fix' }
  const current = run('workflow', query)
  assert.equal(current.previous, 'reproduce')
  assert.equal(current.next, 'verify')
  assert.equal(current.step.access, 'edit')
  assert.ok(!Object.hasOwn(current, 'steps'))
  assert.equal(workflow({ name: 'issue', step: 'triage' }, index).previous, null)
  assert.equal(workflow({ name: 'issue', step: 'verify' }, index).next, null)
  assert.throws(() => workflow({ name: 'issue', step: 'unknown' }, index))
})
