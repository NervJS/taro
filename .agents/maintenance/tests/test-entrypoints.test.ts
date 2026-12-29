import assert from 'node:assert/strict'
import { test } from 'node:test'

import { entryCalls, installedCalls } from '../src/test-entrypoints.ts'
import { directImports, firstPass, rankRecommendations } from '../src/test-ranking.ts'

const root = 'packages/example/src/'
const entry = root + 'index.ts'
const suite = (name: string) => root + '__tests__/' + name + '.test.ts'

test('bare relative directories and trailing slashes resolve only to index files', () => {
  const dir = root + '__tests__/index.ts'
  for (const [ref, expected] of [['..', entry], ['../', entry], ['.', dir], ['./', dir], ['../__tests__/', dir]]) {
    const path = suite('client')
    const result = directImports(path + "\0import run from '" + ref + "'", [entry, dir, root + '__tests__.ts'])
    assert.deepEqual([...(result.get(path) ?? [])], [expected], ref)
  }
  assert.equal(directImports(suite('client') + "\0require('...')", [entry]).size, 0)
})

test('an installer keeps distinct calls on its receiver and prioritizes explicit assignments', () => {
  const tests = ['alpha', 'beta', 'copy', 'negative', 'request'].map(suite)
  const symbols = new Map(tests.map(path => [path, new Set(['install'])]))
  const code = ['api.alpha()', 'await api.beta()', 'api.alpha()', '// api.skip()\nother.beta()', 'api.request()']
  const grep = (paths: string[]) => paths.includes(entry) ? entry + '\0target.request = request' : tests.flatMap((path, i) =>
    ['api.install(api)', ...code[i].split('\n')].map(line => path + '\0' + line)).join('\n')
  const clients = installedCalls(entry + '\0export function install (target) {', symbols, grep)
  assert.equal(clients.has(suite('negative')), false)
  const evidence = new Map([...clients].map(([path, { reason }]) => [path, reason]))
  const ranked = rankRecommendations([entry], tests, new Map(), [], symbols, evidence)
  for (const row of ranked) row.calls = [...(clients.get(row.path)?.calls ?? [])]
  assert.deepEqual(firstPass([entry], ranked).map(row => row.path), ['request', 'alpha'].map(suite))
  assert.deepEqual(firstPass([entry], ranked.slice(1)).map(row => row.path), ['alpha', 'beta'].map(suite))
})

test('default entry calls trace an intermediate module and distinguish destructured results', () => {
  const source = root + 'render.ts'
  const adapter = root + 'component.ts'
  const tests = [suite('alpha'), suite('beta'), suite('copy'), suite('ignored')]
  const lines = tests.map(test => test + "\0import compile from '../index'").join('\n')
  const grep = (paths: string[]) => {
    if (paths.includes(entry)) return entry + "\0import { Component } from './component'"
    if (paths.includes(adapter)) return adapter + "\0import { render } from './render'"
    return [
      tests[0] + '\0const { code, ast } = compile(input)',
      tests[1] + '\0const { css } = compile(input)',
      tests[2] + '\0const { ast, code } = compile(input)',
      tests[3] + '\0// compile(input)',
      tests[3] + '\0unrelated.compile(input)',
      tests[3] + '\0const plugin = new compile(input)'
    ].join('\n')
  }
  const usage = entryCalls(lines, [source], new Set([entry, adapter, source]), grep)
  const [first, second, copy] = tests.map(test => usage.get(test))
  assert.ok(first && second && copy)
  assert.deepEqual(first.via, [entry, adapter, source])
  assert.deepEqual(first.calls, copy.calls)
  assert.notDeepEqual(first.calls, second.calls)
  assert.equal(usage.has(tests[3]), false)
  assert.equal(entryCalls(lines, [source], new Set([entry, source]), grep).size, 0)
})

test('a fix leader keeps a busy entry caller and bounds extra return shapes in the window', () => {
  const tests = ['leader', 'alpha', 'beta', 'gamma', 'frequent'].map(suite)
  const imports = new Map(tests.map(path => [path, [entry]]))
  const history = [{ path: tests[0], revisions: ['fix'] }]
  const evidence = new Map(tests.map(path => [path, 'entry-call']))
  const usage = new Map(tests.map((path, i) => [path, { count: i === 4 ? 8 : 1 }]))
  const ranked = rankRecommendations([entry], tests, imports, history, new Map(), evidence, new Map(), new Map(), usage)
  for (const row of ranked) {
    const key = [tests[0], tests[4]].includes(row.path) ? 'code' : row.path
    row.calls = [entry + '#{' + key + '}']
  }
  assert.deepEqual(firstPass([entry], ranked).map(row => row.path), [tests[0], tests[4], tests[1], tests[2]])
  assert.deepEqual(firstPass([entry], ranked.slice(0, 2)).map(row => row.path), [tests[0], tests[4]])
})

test('an indirect entry call cannot hide a second independent fix', () => {
  const source = root + 'compiler.ts'
  const tests = ['first', 'other'].map(suite)
  const paths = new Map(tests.map(path => [path, [[entry, source]]]))
  const history = tests.map((path, i) => ({ path, revisions: i ? ['c'] : ['a', 'b'] }))
  const evidence = new Map(tests.map(path => [path, 'entry-call']))
  const ranked = rankRecommendations([source], tests, new Map(), history, new Map(), evidence, paths)
  assert.deepEqual(firstPass([source], ranked).map(row => row.path), tests)
})

test('multiple changes in one package use the nearest reachable entry dependency', () => {
  const linked = root + 'render.ts'
  const unrelated = root + 'other.ts'
  const test = suite('render')
  const lines = test + "\0import compile from '../index'"
  const grep = (paths: string[]) => paths.includes(entry)
    ? entry + "\0import { render } from './render'"
    : test + '\0const { code } = compile(input)'
  const tracked = new Set([test, entry, unrelated, linked])
  const usage = entryCalls(lines, [unrelated, linked], tracked, grep)
  assert.deepEqual(usage.get(test)?.via, [entry, linked])
  assert.equal(entryCalls(lines, [unrelated], tracked, grep).size, 0)
})

test('a result-specific suite can complement an identical entry call inside the rank window', () => {
  const names = ['alpha', 'code', 'template'].map(suite)
  const evidence = new Map(names.map(path => [path, 'entry-call']))
  const imports = new Map(names.map(path => [path, [entry]]))
  const ranked = rankRecommendations([entry], names, imports, [], new Map(), evidence)
  for (const row of ranked) row.calls = [entry + '#{code,template}']
  assert.deepEqual(firstPass([entry], ranked).map(row => row.path), names.slice(0, 2))
  assert.equal(firstPass([entry], ranked.slice(0, 1)).length, 1)
})

test('an entry suite checking several field combinations survives a lower ranked specialist', () => {
  const client = (name: string, ...shapes: string[]) => ({
    path: suite(name),
    imports: [entry],
    reasons: ['entry-call'],
    fixes: 0,
    calls: shapes.map(shape => entry + '#{' + shape + '}')
  })
  const lead = client('main', 'ast,code', 'ast,code,map')
  const repeated = client('same', 'ast,code')
  const combined = client('combined', 'ast,code', 'ast,code,map')
  const extra = client('other', 'ast,code', 'ast,code,map')
  const last = client('extra', 'code,map')
  assert.deepEqual(firstPass([entry], [lead, repeated, combined, extra, last]), [lead, combined, last])
  assert.deepEqual(firstPass([entry], [lead, repeated, combined]), [lead])
})

test('without prior fixes a suite checking its own result field alone complements broad users', () => {
  const rows = ['main', 'second', 'third', 'output'].map((name, i) => ({
    path: suite(name),
    imports: [entry],
    reasons: ['entry-call'],
    fixes: 0,
    calls: [entry + '#{' + ['output', 'ast', 'code', 'output'][i] + '}']
  }))
  assert.deepEqual(firstPass([entry], rows), rows)
  rows[3].calls = [entry + '#{ast}']
  assert.deepEqual(firstPass([entry], rows), rows.slice(0, 3))
})

test('mixed patches recover only a unique repeat caller in each package', () => {
  const source = root + 'convert.ts'
  const other = 'packages/other/src/convert.ts'
  const caller = suite('convert')
  const second = suite('second')
  const tracked = new Set([entry, source, other])
  const lines = [caller, second].map(test => test + "\0import convert from '../index'")
  const content = [entry + "\0import impl from './convert'", caller + '\0convert(a)', caller + '\0// convert(b)']
  const grep = (paths: string[]) => content.filter(line => paths.includes(line.split('\0')[0])).join('\n')
  const scan = () => entryCalls(lines.join('\n'), [other, source], tracked, grep)
  assert.equal(scan().size, 0)
  content.push(caller + '\0expect(convert(b)).toBe(2)')
  assert.deepEqual(scan().get(caller)?.via, [entry, source])
  content.push(second + '\0convert(c)')
  assert.equal(scan().size, 0)
})

test('crowded installer ties favor distinct operations and returned tasks only in the default window', () => {
  const tests = ['alias', 'basic', 'combo', 'dual', 'extra', 'follow', 'late', 'more'].map(suite)
  const symbols = new Map(tests.map(path => [path, new Set(['install'])]))
  const code = [
    'api.getInfo()\napi.getInfoSync()',
    'api.read()\napi.read()\nother.close()',
    'api.read()\napi.write()',
    'api.add()\napi.remove()',
    'api.open()\napi.close()',
    'const task = await api.connect()\ntask.close()',
    'api.onData()\napi.offData()',
    'api.send()\napi.receive()'
  ]
  const grep = (paths: string[]) => paths.includes(entry) ? '' : tests.flatMap((path, i) =>
    ['api.install(api)', ...code[i].split('\n')].map(line => path + '\0' + line)).join('\n')
  const usage = installedCalls(entry + '\0export function install (target) {', symbols, grep)
  const signals = new Map([...usage].map(([path, client]) => [path, client.reason]))
  const rank = (paths: string[]) => rankRecommendations([entry], paths, new Map(), [], symbols, signals, new Map(), new Map(), usage)
    .map(row => row.path)
  assert.deepEqual(rank(tests), [...tests.slice(2, 7), tests[0], tests[1], tests[7]])
  signals.set(tests[1], 'assigned-call')
  assert.deepEqual(rank(tests), [tests[1], tests[0], ...tests.slice(2)])
})

test('default calls follow value re-exports only', () => {
  const test = suite('client')
  const source = root + 'impl.ts'
  const route = (declaration: string) => entryCalls(test + "\0import run from '..'", [source], new Set([source, entry]),
    files => files.includes(entry) ? entry + '\0' + declaration + " from './impl'" : test + '\0run()')
  assert.deepEqual(route('export { default }').get(test)?.via, [entry, source])
  assert.equal(route('export type { Options }').size, 0)
  assert.equal(route('export { type Options }').size, 0)
  assert.equal(route('export { /* doc */ type Options }').size, 0)
  assert.deepEqual(route('export { /* doc */ type Options, default }').get(test)?.via, [entry, source])
})
