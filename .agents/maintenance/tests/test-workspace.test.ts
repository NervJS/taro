import assert from 'node:assert/strict'
import { test } from 'node:test'

import { firstPass, rankRecommendations } from '../src/test-ranking.ts'
import { annotateFailures, apiTests, coldEvidence, pxTransformTest, setupImports, workspaceLinks } from '../src/test-workspace.ts'

import type { Grep } from '../src/test-files.ts'
import type { PriorTest } from '../src/test-ranking.ts'

const source = 'packages/core/src/build/compiler.ts'
const helper = 'packages/core/src/build/options.ts'
const barrel = 'packages/client/src/adapter.ts'
const testPath = (name: string) => 'packages/client/tests/' + name + '.spec.ts'
const direct = testPath('direct')
const indirect = testPath('indirect')
const control = testPath('control')

function fixtureGrep (files: Record<string, string>): Grep {
  return paths => Object.entries(files).filter(([file]) => paths.some(p => file === p || file.startsWith(p + '/')))
    .flatMap(([file, code]) => code.split('\n').map(line => 'a'.repeat(40) + ':' + file + '\0' + line)).join('\n')
}

function fixture (entries: Record<string, string>, sources = [source]) {
  const files = {
    'packages/client/package.json': '  "@scope/core": "workspace:*",',
    'packages/core/package.json': '  "name": "@scope/core",',
    [source]: '',
    ...entries
  }
  return workspaceLinks(sources, new Set(Object.keys(files)), fixtureGrep(files))
}

test('workspace imports use the manifest name and preserve the cross-package re-export path', () => {
  const links = fixture({
    [direct]: "import Compile from '@scope/core/build/compiler'",
    [barrel]: "export { default } from '@scope/core/build/compiler.js'",
    [indirect]: "import Compile from '../src/adapter'",
    [control]: "import { other } from '@scope/core/build/compilerExtras'"
  })
  assert.deepEqual(links.get(direct)?.via, [source])
  assert.deepEqual(links.get(indirect)?.via, [barrel, source])
  assert.ok(!links.has(control))
  const ranked = rankRecommendations([source], [], new Map(), [], new Map(), new Map(), new Map(), links)
  assert.deepEqual(ranked.map(row => row.path), [direct, indirect])
  assert.deepEqual(firstPass([source], ranked).map(row => row.path), [direct])
  assert.deepEqual(firstPass([source], ranked.slice(1)).map(row => row.path), [indirect])
  assert.ok(ranked.every(row => row.imports.length === 0))
})

test('Stylelint registration changes reach rule suites and a config that runs the plugin', () => {
  const pkg = 'packages/stylelint-sample/'
  const entry = pkg + 'src/index.js'
  const registry = pkg + 'src/rules/index.js'
  const rule = (name: string) => pkg + 'src/rules/' + name + '/index.js'
  const suite = (name: string) => pkg + 'src/rules/' + name + '/__tests__/index.spec.js'
  const config = 'packages/stylelint-config-client/index.js'
  const client = 'packages/stylelint-config-client/__tests__/index.test.js'
  const registered = "import { messages, ruleName } from '../index.js'\ntestRule({ ruleName, config: true })"
  const entries = {
    [pkg + 'package.json']: '"name": "stylelint-sample",',
    [entry]: "import rules from './rules'\nexport default Object.keys(rules).map(name => stylelint.createPlugin(name, rules[name]))",
    [registry]: [
      "import width from './width/index.js'", "import height from './height'", "import unused from './unused'",
      "'width': width,", "'height': height,"
    ].join('\n'),
    [rule('width')]: '',
    [rule('height')]: '',
    [rule('unused')]: '',
    [suite('width')]: registered,
    [suite('height')]: registered,
    [suite('unused')]: registered,
    [config]: "plugins: ['stylelint-sample'],\n'sample/width': true,\n'sample/height': null,",
    [client]: "const stylelint = require('stylelint')\nreturn stylelint.lint({\nextends: './index.js'"
  }
  const links = fixture(entries, [registry])
  assert.deepEqual(links.get(client)?.via, [config, entry, registry])
  assert.deepEqual(links.get(suite('width'))?.via, [rule('width'), registry])
  assert.ok(!links.has(suite('unused')))
  const ranked = rankRecommendations([registry], [], new Map(), [], new Map(), new Map(), new Map(), links)
  assert.deepEqual(new Set(firstPass([registry], ranked).map(row => row.path)), new Set([suite('width'), suite('height'), client]))
  assert.deepEqual(fixture(entries, [entry]).get(suite('height'))?.via, [rule('height'), registry, entry])
  assert.deepEqual(fixture(entries, [rule('width')]).get(client)?.via, [config, entry, registry, rule('width')])
  assert.equal(fixture(entries, [rule('height')]).size, 0)
  assert.equal(fixture({ ...entries, [config]: entries[config].replace('true', '[null]') }, [rule('width')]).size, 0)
  assert.ok(fixture({ ...entries, [config]: entries[config].replace('true', '[\n  true,\n  {}]') }, [rule('width')]).has(client))
  assert.ok(!fixture({ ...entries, [suite('width')]: registered.replace('ruleName', 'type ruleName') }, [registry]).has(suite('width')))
  assert.ok(!fixture({ ...entries, [entry]: "import rules from './rules'" }, [registry]).has(client))
  assert.deepEqual(fixture(entries, [config]).get(client)?.via, [config])
  assert.ok(!fixture({ ...entries, [client]: entries[client].replace('./index.js', './other') }, [registry]).has(client))
  assert.ok(!fixture({ ...entries, [config]: entries[config].replace('stylelint-sample', 'stylelint-sample-extra') }, [registry]).has(client))
})

test('a package root, type-only import, comment or arbitrary consumer is not a concrete dependency', () => {
  assert.equal(fixture({
    [direct]: "import type { Build } from '@scope/core/build/compiler'",
    [barrel]: "import Compile from '@scope/core/build/compiler'",
    [indirect]: "import Compile from '../src/adapter'",
    [control]: "// require('@scope/core/build/compiler')\nimport * as api from '@scope/core'"
  }).size, 0)
})

test('helper coverage requires two distinct named calls through the matching wrapper', () => {
  const links = fixture({
    [source]: "import { chooseMode, mergeOptions } from './options'",
    [helper]: 'export function chooseMode () {}',
    [barrel]: "export * from '@scope/core/build/options'",
    [indirect]: "import { chooseMode, mergeOptions } from '../src/adapter'\nchooseMode()\nmergeOptions()",
    [control]: "import { chooseMode } from '../src/adapter'\nchooseMode()\nchooseMode()\n// mergeOptions()"
  })
  assert.deepEqual([...links.keys()], [indirect])
  assert.equal(links.get(indirect)?.reason, 'workspace-helper')
})

test('helper calls must resolve to named imports from the same wrapper', () => {
  const bindings = "import { chooseMode, mergeOptions } from '../src/adapter'\n"
  const unrelated = "import { unrelated } from '../src/adapter'\n"
  const files = {
    [source]: "import { chooseMode, mergeOptions } from './options'",
    [helper]: '',
    [barrel]: "export * from '@scope/core/build/options'",
    [direct]: unrelated + 'other.chooseMode()\nother.mergeOptions()',
    [control]: bindings + 'other.chooseMode()\nmergeOptions()',
    [testPath('declarations')]: unrelated + 'function chooseMode () {}\nfunction mergeOptions () {}',
    [testPath('shadowed')]: bindings + 'function run (chooseMode) { chooseMode(); mergeOptions() }',
    [testPath('type')]: "import { type chooseMode, mergeOptions } from '../src/adapter'\nchooseMode(); mergeOptions()",
    [testPath('other')]: unrelated + "import { chooseMode, mergeOptions } from './other'\nchooseMode(); mergeOptions()",
    [indirect]: "import { chooseMode as choose, mergeOptions as merge } from '../src/adapter'\nchoose(); merge()"
  }
  const expected = [[indirect, { reason: 'workspace-helper', via: [barrel, helper, source] }]]
  assert.deepEqual([...fixture(files)], expected)
  files[source] = "import { chooseMode as pickMode, mergeOptions } from './options'"
  assert.deepEqual([...fixture(files)], expected)
})

test('a negative assertion on the same export survives pruning alongside its normal caller', () => {
  const imports = new Map([[direct, [source]], [indirect, [source]], [control, [source]]])
  const symbols = new Map([...imports.keys()].map(path => [path, ['compileBundle']]))
  const ranked = rankRecommendations([source], [...imports.keys()], imports, [], symbols)
  const grep = () => [
    direct + '\0await compileBundle(options)',
    indirect + '\0await expect(compileBundle(bad)).rejects.toThrow()',
    control + '\0expect(() => another()).toThrow()'
  ].join('\n')
  annotateFailures(ranked, grep)
  assert.deepEqual(firstPass([source], ranked).map(row => row.path), [control, indirect])
  assert.deepEqual(ranked.find(row => row.path === indirect)?.calls, [source + '#compileBundle:throws'])
})

test('setup consumers are local to an uncovered package even when a different package has a match', () => {
  const setup = 'packages/client/jest.setup.ts'
  const other = 'packages/core/tests/device.spec.ts'
  const tests = [direct, indirect, control, other]
  const grep = fixtureGrep({
    [setup]: "jest.doMock('@scope/device', () => fake)\njest.mock('shared')\n// jest.mock('ignored')",
    [direct]: "import { type Config, device } from '@scope/device'\nimport 'shared'",
    [indirect]: "import type { Config } from '@scope/device'\nimport 'shared'",
    [control]: "import { type Config, type Options } from '@scope/device'\nimport 'ignored'",
    [other]: "import '@scope/device'"
  })
  assert.deepEqual(setupImports([setup, source], tests, grep, [{ path: other }]), [direct])
  assert.deepEqual(setupImports([setup], tests, grep, [{ path: control }]), [])
})

test('setup consumers count distinct mock imports, bound ties and require a matching legacy suite name', () => {
  const setup = 'packages/client/vitest.setup.ts'
  const entries = {
    [setup]: "vi.mock('one')\nvi.mock('two')\nvi.mock('three')\nvi.mock('four')",
    [direct]: "import 'one'\nimport 'one'",
    [indirect]: "import 'two'",
    [control]: "import 'three'"
  }
  const select = () => setupImports([setup], [direct, indirect, control], fixtureGrep(entries), [])
  assert.deepEqual(select(), [])
  entries[indirect] += "\nimport 'four'"
  assert.deepEqual(select(), [indirect])
  entries[indirect] = "import 'four'"
  entries[control] = "import 'unrelated'"
  const matches = select()
  assert.deepEqual(matches, [direct, indirect])
  const evidence = new Map(matches.map(path => [path, 'setup-import']))
  const ranked = rankRecommendations([setup], matches, new Map(), [], new Map(), evidence)
  assert.deepEqual(firstPass([setup], ranked).map(row => row.path), matches)
  entries[setup] = "jest.requireActual('./mocks/mockDirect')\njest.requireActual('./mocks/mockControl')"
  entries[direct] = "import Device from '@scope/direct'"
  entries[indirect] = "import Other from '@scope/control'"
  assert.deepEqual(select(), [direct])
})

test('cold selection uses exact suite titles and setup mock names within the source package', () => {
  const setup = 'packages/client/src/setup.ts'
  const command = 'packages/client/src/commands/inspect.ts'
  const grep = () => [
    control + "\0describe('inspectMore', () => {})",
    direct + "\0describe('inspect', () => {})",
    setup + "\0const adapter = jest.requireActual('./__tests__/mocks/mockIndirect')"
  ].join('\n')
  const matches = coldEvidence([setup, command], [direct, indirect, control], grep)
  assert.equal(matches.get(direct), 'suite-title')
  assert.equal(matches.get(indirect), 'setup-mock')
  assert.ok(!matches.has(control))
  assert.equal(coldEvidence([source], [direct, indirect, control], grep).size, 0)
})

test('a unique suite can complement a filename match but ambiguous titles are ignored', () => {
  const command = 'packages/client/src/inspect.ts'
  const named = testPath('inspect')
  const tests = [direct, named, control]
  const title = (path: string) => path + "\0describe('inspect', () => {})"
  const evidence = coldEvidence([command], tests, () => [direct, named].map(title).join('\n'), named)
  const ranked = rankRecommendations([command], tests, new Map(), [], new Map(), evidence)
  assert.deepEqual(firstPass([command], ranked).map(row => row.path), [named, direct])
  assert.equal(coldEvidence([command], tests, () => [direct, control].map(title).join('\n')).size, 0)
})

test('a type-only or commented wrapper import provides no runtime evidence', () => {
  assert.equal(fixture({
    [barrel]: "export * from '@scope/core/build/compiler'",
    [direct]: "import type { Options } from '../src/adapter'",
    [indirect]: "// import Compile from '../src/adapter'"
  }).size, 0)
})

test('a consumer of two changed modules survives separate single-module checks', () => {
  const second = 'packages/client/src/options.ts'
  const files = [source, helper]
  const links = fixture({
    [helper]: '',
    [direct]: [
      "import compile from '@scope/core/build/compiler'",
      `"import type { Config } from '@scope/core/build/options'",`,
      `const fixture = "import options from '@scope/core/build/options'"`
    ].join('\n'),
    [control]: "import options from '@scope/core/build/options'",
    [barrel]: "export * from '@scope/core/build/compiler'",
    [second]: "export * from '@scope/core/build/options'",
    [indirect]: "import compile from '../src/adapter'\nimport options from '../src/options'",
    [testPath('duplicate')]: "import compile from '@scope/core/build/compiler'\nimport again from '../src/adapter'"
  }, files)
  const ranked = rankRecommendations(files, [], new Map(), [], new Map(), new Map(), new Map(), links)
  const combined = ranked.find(r => r.path === indirect)
  assert.ok(combined)
  assert.deepEqual(combined.via, [[barrel, source], [second, helper]])
  assert.deepEqual(ranked.find(row => row.path === direct)?.via, [[source]])
  assert.ok(firstPass(files, ranked).includes(combined))
  assert.equal(firstPass(files, ranked).length, 3)
  assert.equal(ranked.find(row => row.path === testPath('duplicate'))?.via.length, 1)
})

test('a single wrapper preserves both changed modules in the focused pass', () => {
  const files = [source, helper]
  const links = fixture({
    [helper]: '',
    [barrel]: "export * from '@scope/core/build/compiler'\nexport * from '@scope/core/build/options'",
    [direct]: "import { compile } from '@scope/core/build/compiler'",
    [control]: "import { chooseMode } from '@scope/core/build/options'",
    [indirect]: "import { compile, chooseMode } from '../src/adapter'"
  }, files)
  const ranked = rankRecommendations(files, [], new Map(), [], new Map(), new Map(), new Map(), links)
  const combined = ranked.find(row => row.path === indirect)
  assert.ok(combined)
  assert.deepEqual(combined.via, [[barrel, source], [barrel, helper]])
  assert.ok(firstPass(files, ranked).includes(combined))
})

test('a leading rejection check keeps another direct caller of that export', () => {
  const tests = [control, direct, indirect]
  const imports = new Map(tests.map(path => [path, [source]]))
  const symbols = new Map(tests.map(path => [path, [path === direct ? 'anotherFunction' : 'compileBundle']]))
  const ranked = rankRecommendations([source], tests, imports, [], symbols)
  annotateFailures(ranked, () => control + '\0await expect(compileBundle(bad)).rejects.toThrow()')
  assert.ok(firstPass([source], ranked).some(row => row.path === indirect))
})

test('named API calls match local factories and implementations across changed packages', () => {
  const factory = 'packages/core/tests/scaleSize.spec.ts'
  const api = testPath('scaleSize')
  const wrong = testPath('getValue')
  const commented = testPath('noCall')
  const tests = [factory, api, wrong, commented]
  const lines = [
    source + '\0export function getScaleSize (options) {',
    source + '\0export function getValue () {',
    barrel + '\0const scaleSize = function (size) {',
    barrel + '\0const noCall = () => 0',
    factory + '\0expect(Taro.scaleSize(20)).toBe(10)',
    api + '\0api.scaleSize (10)',
    wrong + '\0api.getValue()',
    commented + '\0// api.noCall()',
    commented + '\0api.noCallback()'
  ]
  const grep: Grep = paths => lines.filter(line => paths.includes(line.split('\0')[0])).join('\n')
  assert.deepEqual(apiTests([source, barrel], tests, grep), [factory, api])
  const history = Array.from({ length: 4 }, () => ({ reasons: ['prior-fix'] }))
  assert.deepEqual(apiTests([source], tests, grep, history), [factory])
  assert.deepEqual(apiTests([source], tests, grep, [...history, history[0]]), [])
  assert.deepEqual(apiTests([source], tests, grep, [history[0], { reasons: ['direct-import'] }]), [])
  assert.deepEqual(apiTests([source], [...tests, 'packages/core/tests/sub/scaleSize.test.ts'], grep), [])
})

test('relative workspace imports resolve source and compiled paths without loading outputs', () => {
  const links = fixture({
    [direct]: "import compile from '../../core/src/build/compiler.js'",
    [indirect]: "const compile = require('../../core/dist/build/compiler')",
    [control]: [
      "import type { Options } from '../../core/dist/build/compiler'",
      "// require('../../core/src/build/compiler')",
      "import ignored from '../../other/dist/build/compiler'",
      "import sibling from '../../core/src/build/compiler-extra'"
    ].join('\n'),
    'packages/core/tests/local.spec.ts': "import compile from '../dist/build/compiler'"
  })
  assert.deepEqual([...links.keys()], [direct, indirect])
  for (const row of links.values()) {
    assert.deepEqual(row.via, [source])
    assert.equal(row.reason, 'workspace-relative')
  }
})

test('a test subclass follows its named base through the public entry and a directory index', () => {
  const entry = 'packages/core/src/index.ts'
  const index = 'packages/core/src/build/index.ts'
  const suite = 'tests/__tests__/runner.spec.ts'
  const files = {
    [source]: 'export abstract class Compiler<T> {}',
    [helper]: 'export class Options {}',
    [index]: "export * from './compiler'\nexport { Options } from './options'",
    [entry]: "import { Compiler, Options } from './build'\nexport { Compiler, Options }",
    [suite]: "import { Compiler as Base, Options } from '../../packages/core/src'\nclass Web extends Base {}\nclass Mini extends Options {}",
    [direct]: "import { Compiler } from '../../core/src'\nclass Runner extends Other {}",
    [control]: "import type { Compiler } from '../../core/src'\nclass Runner extends Compiler {}"
  }
  const links = fixture(files, [source, helper])
  assert.deepEqual([...links], [[suite, {
    reason: 'workspace-subclass', via: [entry, index, source], additional: [[entry, index, helper]]
  }]])
  files[entry] = "import { Compiler } from './build'\nexport { Options }"
  assert.equal(fixture(files).size, 0)
  files[entry] = "export { Compiler } from './build/compiler'"
  assert.deepEqual(fixture(files).get(suite)?.via, [entry, source])
  files[entry] = "export * from './build'"
  files[index] = "export type { Compiler } from './compiler'\nexport * from './other'"
  assert.equal(fixture(files).size, 0)
})

test('cross-package combinations win ties over prefix matches but preserve exact names and prior fixes', () => {
  const inputs = [source, helper, barrel]
  const exact = testPath('adapter')
  const prefix = testPath('adapter-extra')
  const imports = new Map([[exact, [barrel]], [prefix, [barrel]]])
  const links = new Map([
    [direct, { reason: 'workspace-import', via: [source], additional: [[helper]] }],
    [indirect, { reason: 'workspace-subclass', via: [source], additional: [[helper]] }],
    [control, { reason: 'workspace-import', via: [helper] }]
  ])
  const rank = (history: PriorTest[]) => rankRecommendations(inputs, [exact, prefix], imports, history, new Map(), new Map(), new Map(), links)
  const ranked = rank([])
  assert.deepEqual(ranked.map(row => row.path), [exact, direct, indirect, prefix, control])
  assert.equal(rank([{ path: prefix, revisions: ['fix'] }])[0].path, prefix)
})

test('a runner using a compiled platform entry reaches the program and its template', () => {
  const root = 'packages/taro-platform-example/src/'
  const entry = root + 'index.ts'
  const program = root + 'program.ts'
  const template = root + 'template.ts'
  const runner = 'packages/taro-build-runner/tests/mini.spec.ts'
  const files = {
    [runner]: "import { Example } from '../../taro-platform-example/dist/index.js'",
    [entry]: "import Example from './program'",
    [program]: "import { Template } from './template'",
    [template]: ''
  }
  for (const [index, path] of [entry, program, template].entries()) {
    const links = fixture(files, [path])
    assert.deepEqual(links.get(runner)?.via, [entry, program, template].slice(0, index + 1))
  }
  files[program] = "import type { Template } from './template'"
  assert.equal(fixture(files, [template]).size, 0)
})

test('runner suites use the literal adapter and prefer a focused suite when several compile it', () => {
  const cli = 'packages/taro-cli/src/presets/platforms/'
  const runner = 'packages/taro-mini-runner/tests/'
  const inputs = [cli + 'qq.ts', cli + 'tt.ts']
  const build = (adapter: string) => "await compile('app', {\n  buildAdapter: '" + adapter + "'\n})"
  const links = fixture({
    [runner + 'bytedance.spec.ts']: build('tt'),
    [runner + 'qq.spec.ts']: build('qq'),
    [runner + 'tabbar.spec.ts']: build('qq'),
    [runner + 'other.spec.ts']: build('swan'),
    [runner + 'comment.spec.ts']: "// buildAdapter: 'tt'\ncompile()",
    [runner + 'config.spec.ts']: "const config = { buildAdapter: 'tt' }",
    [control]: build('tt')
  }, inputs)
  assert.deepEqual([...links.keys()].sort(), [runner + 'bytedance.spec.ts', runner + 'qq.spec.ts'])
  assert.deepEqual(links.get(runner + 'bytedance.spec.ts')?.via, [inputs[1]])
})

test('root calls follow a named re-export and a local alias, excluding unrelated exports', () => {
  const entry = 'packages/core/src/index.ts'
  const files = {
    [entry]: "export {\n  compile as build,\n  readConfig\n} from './build/compiler'",
    [direct]: "import { build as run } from '@scope/core'\nexpect(run(input)).toEqual(output)",
    [indirect]: "import { build } from '@scope/core'\n// build(input)\nother.build(input)",
    [control]: "import { ignored } from '@scope/core'\nignored(input)"
  }
  const links = fixture(files)
  assert.deepEqual([...links.keys()], [direct])
  assert.deepEqual(links.get(direct)?.via, [entry, source])
  assert.equal(fixture({ ...files, [entry]: "export type { compile as build } from './build/compiler'" }).size, 0)
  assert.equal(fixture({ ...files, [entry]: "export { compile as build } from './build/other'" }).size, 0)
})

test('a package called as a function must delegate to the changed module', () => {
  const entry = 'packages/core/src/index.ts'
  const files = {
    [entry]: "import { compile as processSource } from './build/compiler'\nexport default function build () {\n  return processSource(input)\n}",
    [direct]: "import transform from '@scope/core'\ntransform(input)",
    [control]: "import transform from '@scope/core'\ntransform.unrelated(input)"
  }
  assert.deepEqual([...fixture(files).keys()], [direct])
  assert.equal(fixture({ ...files, [entry]: files[entry].replace('return processSource(input)', 'return other(input)') }).size, 0)
  const legacy = fixture({
    ...files,
    [entry]: files[entry].replace('default ', ''),
    'packages/core/index.js': "module.exports = require('./lib/src/index').build",
    [direct]: "import * as convert from '@scope/core'\nconvert(input)"
  })
  assert.deepEqual([...legacy.keys()], [direct])
})

test('only the busiest package-root caller per consumer uses a slot', () => {
  const entry = 'packages/core/src/index.ts'
  const another = 'packages/other/tests/build.spec.ts'
  const call = "import { compile } from '@scope/core'\ncompile(input)"
  const links = fixture({
    [entry]: "export { compile } from './build/compiler'",
    [direct]: call,
    [indirect]: call + '\ncompile(second)',
    [another]: call
  })
  assert.deepEqual([...links.keys()].sort(), [indirect, another].sort())
})

test('comments and shadowed imports cannot displace a real package-root caller', () => {
  const entry = 'packages/core/src/index.ts'
  const imported = "import { compile as run } from '@scope/core'"
  const links = fixture({
    [entry]: "export { compile } from './build/compiler'",
    [direct]: imported + '\nrun(input)',
    [indirect]: imported + '\n/*\nrun(first)\nrun(second)\n*/\nfunction helper (run) { run(first); run(second) }'
  })
  assert.deepEqual([...links.keys()], [direct])
})

test('package-root ranking counts constructors bound to direct and aliased imports', () => {
  for (const alias of ['', ' as Params']) {
    const imported = 'import { URLSearchParams' + alias + " } from '@scope/core'"
    const name = alias ? 'Params' : 'URLSearchParams'
    const construct = 'new ' + name + '("n=2")'
    const links = fixture({
      'packages/core/src/index.ts': "export { URLSearchParams } from './build/compiler'",
      [direct]: imported + '\n' + construct,
      [indirect]: imported + '\n/*\n' + construct + '\n' + construct + '\n*/',
      [control]: imported + '\nfunction shadow (' + name + ') { ' + construct + '; ' + construct + ' }'
    })
    assert.deepEqual([...links.keys()], [direct])
    assert.equal(links.get(direct)?.reason, 'workspace-call')
  }
})

test('a helper called only outside the exported function does not establish delegation', () => {
  const links = fixture({
    'packages/core/src/index.ts': [
      "import { compile } from './build/compiler'",
      'export default function run () {',
      '  return unrelated()',
      '}',
      'function internal () {',
      '  return compile()',
      '}'
    ].join('\n'),
    [direct]: "import run from '@scope/core'\nrun()"
  })
  assert.equal(links.size, 0)
})

test('a one-line callable entry stops at its own closing brace', () => {
  const entry = 'packages/core/src/index.ts'
  const calls = (code: string) => fixture({
    [entry]: "import { compile } from './build/compiler'\nexport default function run () { " + code + ' }\nfunction internal () { compile() }',
    [direct]: "import run from '@scope/core'\nrun()"
  })
  assert.equal(calls('return compile()').get(direct)?.reason, 'workspace-call')
  assert.equal(calls('return nums.map(n => compile(n))').get(direct)?.reason, 'workspace-call')
  assert.equal(calls('return nums.map(compile => compile())').size, 0)
  assert.equal(calls('const unused = () => compile(); return {}').size, 0)
  assert.equal(calls('return {}').size, 0)
})

test('pixel conversion and PostCSS registration identify one tracked plugin suite', () => {
  const plugin = 'packages/postcss-pxtransform/__tests__/index.test.js'
  const input = 'packages/taro-runtime-rn/src/compute.ts'
  const find = (code: string, tests = [plugin], count = 2) => pxTransformTest([input], new Set(tests), () =>
    code.split('\n').map(line => 'a'.repeat(40) + ':' + input + '\0' + line).join('\n'), count)
  assert.equal(find('return config.deviceRatio[designWidth(input)] * size'), plugin)
  assert.equal(find("['postcss-pxtransform', opts, require('postcss-pxtransform')]"), plugin)
  assert.equal(find("import transform from 'postcss-pxtransform'"), plugin)
  assert.equal(find("import transform from 'postcss-pxtransform'", [plugin], 3), undefined)
  assert.equal(find('return size / deviceRatio[designWidth]', [plugin], 3), plugin)
  assert.equal(find('return size // deviceRatio[designWidth]'), undefined)
  assert.equal(find('return deviceRatio[designWidth]', []), undefined)
  assert.equal(find('const { designWidth, deviceRatio } = options'), undefined)
  assert.equal(find('return deviceRatio[designWidthOverride]'), undefined)
  assert.equal(find("// deviceRatio[designWidth]\nimport type { Options } from 'postcss-pxtransform'"), undefined)
  assert.equal(find("require('postcss-pxtransform-extra')"), undefined)
})

test('workspace edges require at least one value binding', () => {
  const links = fixture({
    [direct]: "import { type Options, /* doc */ type Config as C } from '@scope/core/build/compiler'",
    [barrel]: "export { /* doc */ type Options } from '@scope/core/build/compiler'",
    [indirect]: "import { Options } from '../src/adapter'",
    [control]: "import { type Options, compile } from '@scope/core/build/compiler'"
  })
  assert.deepEqual([...links.keys()], [control])
})
