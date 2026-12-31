import assert from 'node:assert/strict'
import { test } from 'node:test'

import { annotateProps, consumerCalls, outputImports } from '../src/test-consumers.ts'
import { dependencyEvidence } from '../src/test-dependencies.ts'
import { completeImports, firstPass, rankRecommendations } from '../src/test-ranking.ts'

const pkg = 'packages/demo/'
const source = pkg + 'src/api/tools/index.ts'
const client = pkg + 'src/api/geo/index.ts'
const testPath = (name: string) => pkg + 'tests/' + name + '.spec.ts'
const entry = testPath('geo')
const other = testPath('other')
const named = testPath('style')

function fixture (entries: Record<string, string>, target = source, companions: string[] = []) {
  const files = {
    [pkg + 'package.json']: '  "name": "@scope/demo",',
    [pkg + 'src/api/index.ts']: "export * from './geo'",
    [source]: 'export function normalize () {}',
    [client]: "import { normalize } from '../tools'\nexport const getLocation = normalize('getLocation')",
    ...entries
  }
  const read = (paths: string[]) => Object.entries(files).filter(([file]) => paths.some(p => file === p || file.startsWith(p + '/')))
    .flatMap(([file, code]) => code.split('\n').map(line => 'a'.repeat(40) + ':' + file + '\0' + line)).join('\n')
  const grep = (paths: string[], ...patterns: string[]) => {
    const lines = read(paths)
    if (!patterns[2]?.startsWith('^[[:space:]]*import')) return lines
    const matches = lines.split('\n').filter(line => /\0\s*import\s+[*{]/.test(line))
    return completeImports(matches.join('\n'), read)
  }
  return consumerCalls(target, [entry, other], new Set(Object.keys(files)), grep, companions)
}

test('namespace calls find a local consumer through a package name or relative entry', () => {
  const result = fixture({
    [entry]: "import * as Geo from '@scope/demo'\nawait Geo.getLocation()",
    [other]: "import * as API from '../src/api'\nAPI.getLocation()"
  })
  assert.deepEqual(result.get(entry), { via: [client, source], reason: 'factory-call' })
  assert.deepEqual(result.get(other), result.get(entry))
})

test('foreign namespaces, comments, type imports and unrelated calls do not establish consumer links', () => {
  const tests = {
    [entry]: "import * as Geo from '@scope/other'\nGeo.getLocation()",
    [other]: "import * as API from '../src/api'\n// API.getLocation()\nother.getLocation()\nAPI.getLocations()"
  }
  assert.equal(fixture(tests).size, 0)
  assert.equal(fixture({
    [entry]: "import * as Geo from '@scope/demo'\nGeo.getLocation()",
    [client]: "import type { Options } from '../tools'\nexport function getLocation () {}"
  }).size, 0)
})

test('a compiled relative path maps to a source but never counts as a direct import', () => {
  const lines = [entry + "\0import foo from '../dist/api/tools/index.js'", other + "\0import foo from '../dist/api/toolset'"].join('\n')
  assert.deepEqual([...outputImports(lines, [source])], [[entry, [[source]]]])
})

test('a filename alone cannot replace a concrete indirect consumer', () => {
  const style = pkg + 'src/inner-html/style.ts'
  const via = new Map([[entry, [[client, style]]], [other, [[client, style]]]])
  const choose = (imports: Map<string, string[]>) => firstPass([style], rankRecommendations([style], [entry, other, named], imports, [], new Map(), new Map(), via)).map(r => r.path)
  assert.deepEqual(choose(new Map()), [named, entry])
  assert.deepEqual(choose(new Map([[named, [style]]])), [named])
})

test('a named API call must use an imported export and a factory must be bound to the source', () => {
  const result = fixture({
    [entry]: "import { getLocation } from '../src/api'\ngetLocation()",
    [other]: "import { other } from '../src/api'\ngetLocation()",
    [client]: "import { validate } from '../tools'\nexport const getLocation = normalize('getLocation')"
  })
  assert.equal(result.get(entry)?.reason, 'consumer-call')
  assert.ok(!result.has(other))
})

test('a busy importer needs a matching test title, not a substring or a comment', () => {
  const source = pkg + 'src/formats/sass.ts'
  const barrel = pkg + 'src/formats/index.ts'
  const code = [
    barrel + "\0import transform from './sass'",
    ...Array.from({ length: 7 }, (_, i) => barrel + '\0export const helper' + i + ' = 1')
  ]
  const tests = [entry, other, named]
  const titles = [entry + "\0it('nested sass import', () => {})", other + "\0it('sassify', () => {})", named + "\0// it('sass')"]
  const grep = (paths: string[]) => paths.includes(barrel) ? code.join('\n') : titles.join('\n')
  const lines = tests.map(file => file + "\0import transform from '../src/formats'").join('\n')
  const { paths, titled } = dependencyEvidence(lines, [source], new Set([source, barrel, ...tests]), grep)
  assert.deepEqual([...titled], [entry])
  assert.deepEqual([...paths], [[entry, [[barrel, source]]]])
})

test('JSX rendering with props preserves another consumer but ignores plain mentions', () => {
  const source = pkg + 'src/button.tsx'
  const button = testPath('button')
  const symbols = new Map([entry, other, button].map(test => [test, ['Button']]))
  const ranked = rankRecommendations([source], [...symbols.keys()], new Map(), [], symbols)
  annotateProps(ranked, () => [
    entry + "\0<Button formType='submit' />",
    other + '\0// <Button loading={true} />',
    button + '\0<Button size="large"/>'
  ].join('\n'))
  assert.deepEqual(firstPass([source], ranked).map(row => row.path), [button, entry])
  assert.deepEqual(ranked.find(row => row.path === entry)?.calls, [pkg + 'Button#formType'])
})

test('without stronger evidence the first pass keeps one test per API implementation', () => {
  const tests = [entry, other, named]
  const routes = new Map(tests.map(test => [test, [[test === named ? pkg + 'src/api/style.ts' : client, source]]]))
  const evidence = new Map(tests.map(test => [test, 'consumer-call']))
  const ranked = rankRecommendations([source], tests, new Map(), [], new Map(), evidence, routes)
  assert.deepEqual(firstPass([source], ranked).map(row => row.path), [entry, named])
  assert.equal(firstPass([source], ranked, 3).length, 3)
})

test('named handler calls require a matching export and a changed consumer', () => {
  const handler = pkg + 'src/api/tools/handler.ts'
  const entries = {
    [handler]: 'export class Handler {}',
    [client]: "import { Handler } from '../tools/handler'\nexport function getLocation () {\n  return new Handler({ name: 'getLocation' })\n}",
    [entry]: "import * as API from '@scope/demo'\nAPI.getLocation()"
  }
  assert.equal(fixture(entries, handler, [client]).get(entry)?.reason, 'handler-call')
  assert.equal(fixture(entries, handler, [source]).size, 0)
  entries[client] = entries[client].replace("'getLocation'", "'notTheExport'")
  assert.equal(fixture(entries, handler, [client]).size, 0)
})

test('a compiled intermediary needs the same title check even for a small entry', () => {
  const source = pkg + 'src/formats/sass.ts'
  const barrel = pkg + 'src/formats/index.ts'
  const tests = [entry, other]
  const grep = (paths: string[]) => paths.includes(barrel)
    ? barrel + "\0import transform from './sass'"
    : entry + "\0it('nested sass import', () => {})"
  const lines = tests.map(file => file + "\0import transform from '../dist/formats'").join('\n')
  const { paths, titled } = dependencyEvidence(lines, [source], new Set([source, barrel, ...tests]), grep)
  assert.deepEqual([...titled], [entry])
  assert.deepEqual([...paths], [[entry, [[barrel, source]]]])
})

test('a named member test needs a common import with the changed directory index', () => {
  const index = pkg + 'src/doctor/index.ts'
  const member = pkg + 'src/doctor/configValidator.ts'
  const tests = ['doctor-config', 'doctor-missing', 'other-config'].map(testPath)
  const lines = tests.map(path => path + "\0import check from '../src/doctor/configValidator'").join('\n')
  const tracked = new Set([index, member, ...tests])
  const grep = (paths: string[]) => paths.includes(index) ? index + "\0import check from './configValidator'" : ''
  const result = dependencyEvidence(lines, [index], tracked, grep)
  assert.deepEqual([...result.members], [tests[0]])
  assert.deepEqual(result.paths.get(tests[0]), [[member, index]])
  assert.equal(dependencyEvidence(lines, [index], tracked, () => '').members.size, 0)
})

test('case titles can confirm a second changed dependency under a source or compiled index', () => {
  const index = pkg + 'src/formats/index.ts'
  const sass = pkg + 'src/formats/sass.ts'
  const lines = [entry + "\0import format from '../src/formats'", other + "\0import format from '../dist/formats'"].join('\n')
  const grep = (paths: string[]) => paths.includes(index)
    ? index + "\0import format from './sass'"
    : [entry, other].map(path => path + "\0it('sass import', () => {})").join('\n')
  const tracked = new Set([entry, other, sass, index])
  const result = dependencyEvidence(lines, [index, sass], tracked, grep)
  assert.deepEqual([...result.titled], [entry, other])
  assert.deepEqual(result.paths.get(other), [[index, sass]])
  assert.equal(dependencyEvidence(lines, [index], tracked, grep).titled.size, 0)
})

test('a named consumer keeps its integration test alongside the direct unit test', () => {
  const tests = [named, entry, other]
  const imports = new Map([[named, [source]]])
  const consumer = pkg + 'src/geo.ts'
  const paths = new Map([[entry, [[consumer, source]]], [other, [[consumer, source]]]])
  const ranked = rankRecommendations([source], tests, imports, [], new Map(), new Map(), paths)
  assert.deepEqual(firstPass([source], ranked).map(row => row.path), [named, entry])
})

test('multiple named intermediaries add only one integration check per source', () => {
  const tests = [named, entry, other]
  const imports = new Map([[named, [source]]])
  const paths = new Map([[entry, [[pkg + 'src/geo.ts', source]]], [other, [[pkg + 'src/other.ts', source]]]])
  const ranked = rankRecommendations([source], tests, imports, [], new Map(), new Map(), paths)
  assert.deepEqual(firstPass([source], ranked).map(row => row.path), [named, entry])
})

test('a shorter named consumer route is preferred even when a deeper one ranks first', () => {
  const tests = [named, entry, other]
  const imports = new Map([[named, [source]]])
  const member = pkg + 'src/other.ts'
  const paths = new Map([[entry, [[pkg + 'src/geo.ts', member, source]]], [other, [[member, source]]]])
  const ranked = rankRecommendations([source], tests, imports, [], new Map(), new Map(), paths)
  assert.deepEqual(firstPass([source], ranked).map(row => row.path), [named, other])
})

test('a top-level instance affects consumers of sibling exports in the same entry', () => {
  const model = pkg + 'src/api/geo/cache.ts'
  const callers = {
    [model]: 'export default class Cache {}',
    [entry]: "import * as Geo from '@scope/demo'\nGeo.getLocation()",
    [other]: "import { setLocation } from '@scope/demo'\nsetLocation(value)"
  }
  const use = (init: string) => fixture({
    ...callers,
    [client]: "import Cache from './cache'\n" + init + '\nexport { getLocation, setLocation }'
  }, model)
  const result = use('const cache = new Cache()')
  assert.deepEqual(result.get(entry), { via: [client, model], reason: 'module-init' })
  assert.deepEqual(result.get(other), result.get(entry))
  assert.equal(use('  const cache = new Cache()').size, 0)
  assert.equal(use('const cache = new Other()').size, 0)
  assert.equal(use('// const cache = new Cache()').size, 0)
})

test('typed handlers favor callers checking both callbacks for the matching failure', () => {
  const handler = pkg + 'src/api/tools/handler.ts'
  const api = "import { Handler } from '../tools/handler'\nexport function getLocation () {\n  return new Handler<Geo.Result>({ name: 'getLocation' })\n}"
  const check = [
    "import * as API from '@scope/demo'",
    'API.getLocation(options)',
    "const message = 'getLocation:fail invalid options'",
    'expect(fail.mock.calls[0]).toEqual(message)',
    'expect(complete).toHaveBeenCalledWith(message)'
  ].join('\n')
  const scan = (code: string, implementation = api) => fixture({
    [handler]: 'export class Handler {}',
    [client]: implementation,
    [entry]: code
  }, handler, [client]).get(entry)
  assert.deepEqual(scan(check), { reason: 'callback-case', via: [client, handler] })
  assert.equal(scan(check.replace('getLocation:fail', 'setLocation:fail'))?.reason, 'handler-call')
  assert.equal(scan(check.replace('expect(complete)', '// expect(complete)'))?.reason, 'handler-call')
  assert.equal(scan(check.replace('API.getLocation', 'other.getLocation')), undefined)
  assert.equal(scan(check, api.replace('import {', 'import type {')), undefined)
})

test('multiple changed consumers of a utility can reveal a sibling callback suite', () => {
  const network = pkg + 'src/api/network/index.ts'
  const storage = pkg + 'src/api/storage/index.ts'
  const entries = {
    [network]: "import { normalize } from '../tools'\nexport function getNetwork () {}",
    [storage]: "import { normalize } from '../tools'\nexport function getStorage () {}",
    [entry]: "import { getStorage } from '@scope/demo'\ngetStorage(options)\nexpect(fail).toHaveBeenCalledWith('getStorage:fail')\nexpect(complete).toHaveBeenCalled()",
    [other]: "import { getNetwork } from '@scope/demo'\ngetNetwork()"
  }
  assert.equal(fixture(entries, source, [client]).size, 0)
  const result = fixture(entries, source, [client, network])
  assert.deepEqual([...result], [[entry, { reason: 'shared-callback', via: [storage, source] }]])
  assert.equal(fixture(entries, source, [storage]).get(entry)?.reason, 'callback-case')
})

test('named consumers call the local alias and resolve the original export', () => {
  const result = fixture({
    [entry]: "import { type Options, getLocation as locate } from '../src/api'\nlocate()",
    [other]: "import { getLocation as locate } from '../src/api'\ngetLocation()"
  })
  assert.deepEqual(result.get(entry), { via: [client, source], reason: 'factory-call' })
  assert.ok(!result.has(other))
})

test('a named API alias survives a grep matching only the first line of its import', () => {
  const result = fixture({
    [entry]: "import {\n type Options,\n getLocation as locate } from '../src/api'\nlocate()",
    [other]: "import {\n type getLocation as locate } from '../src/api'\nlocate()"
  })
  assert.deepEqual([...result], [[entry, { via: [client, source], reason: 'factory-call' }]])
})
