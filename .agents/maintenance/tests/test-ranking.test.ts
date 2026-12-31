import assert from 'node:assert/strict'
import { test } from 'node:test'

import { selectRecentCases } from '../src/benchmark.ts'
import { scheduleChecks, selectTests } from '../src/coverage.ts'
import { annotateCalls, annotateExportChecks, dependencyEvidence, independentFixes, templateTest } from '../src/test-dependencies.ts'
import { appendHint, completeImports, directImports, exportedNames, firstPass, jointTests, methodTest, packageTests, rankRecommendations, retainCompanions } from '../src/test-ranking.ts'

import type { SelectionBudget, SelectionCheck, SelectionPlan } from '../src/coverage.ts'
import type { SelectionStrategy } from '../src/selection.ts'
import type { HistoricalTest, RankedCheck, WorkspaceLink } from '../src/test-ranking.ts'

const files = ['packages/app/src/ui/navigationBar.ts', 'packages/app/src/storage/index.ts']
const testPath = (name: string | number) => 'packages/app/tests/' + name + '.spec.ts'
const sha = 'a'.repeat(40)

test('cold-start signals stay in the owning package and skip unrelated generic index files', () => {
  const candidates = ['navigation-bar', 'navigation-bar-events', 'storage', 'ui/index', 'other/index', 'nav'].map(testPath)
  const local = packageTests(files, new Set([...candidates, 'packages/other/tests/navigation-bar.spec.ts', ...files]))
  assert.deepEqual(local, candidates)
  const ranked = rankRecommendations(files, local, new Map(), [])
  assert.deepEqual(ranked.map(row => row.reasons[0]), ['same-name', 'name-prefix', 'directory-index', 'source-directory'])
  assert.deepEqual(ranked.map(row => row.path), [candidates[0], candidates[1], candidates[3], candidates[2]])
})

test('resolve index and historical relative imports, including module extensions and implicit index', () => {
  const lines = [
    sha + ':' + testPath('a') + "\0import { read } from '../src/storage'",
    testPath('b') + "\0const bar = require('../src/ui/navigationBar.js')",
    testPath('c') + "\0import('../src/ui/navigationBarExtra')"
  ].join('\n')
  const imports = directImports(lines, files)
  assert.deepEqual([...imports.keys()], [testPath('a'), testPath('b')])
  const exports = exportedNames(sha + ':' + files[1] + '\0export async function fetchItem () {}')
  assert.deepEqual(exports.get('packages/app/'), ['fetchItem'])
  const symbol = testPath('integration')
  const rows = rankRecommendations(files, [symbol, testPath('a'), testPath('storage')], imports, [], new Set([symbol]))
  assert.deepEqual(rows.map(row => row.reasons), [['direct-import'], ['source-directory'], ['export-reference']])
})

test('broad patches do not drown out direct tests and repeated integration evidence', () => {
  const broad = Array.from({ length: 20 }, (_, i) => ({ path: testPath('other-' + i), revisions: ['bulk'] }))
  const integration = 'tests/cross.spec.ts'
  const history = [
    ...broad, { path: integration, revisions: ['one', 'two', 'three'] },
    { path: testPath('other'), revisions: ['one', 'two', 'three'] },
    { path: testPath('isolated'), revisions: ['four', 'five'] }
  ]
  const local = [testPath('one'), testPath('two'), testPath('three')]
  const ranked = rankRecommendations(files, local, new Map(local.map(path => [path, files])), history)
  assert.equal(ranked.length, 10)
  assert.ok(ranked.slice(0, 5).some(row => row.path === integration))
  assert.ok(local.every(path => ranked.slice(0, 5).some(row => row.path === path)))
})

test('additional replay deduplicates patches, excludes curated fixes and separates labels from inputs', () => {
  const make = (id: string, status: string) => '\0' + id.repeat(40) + ' ' + sha + ' fix(app): repair\0\nM\0' +
    files[0] + '\0' + status + '\0' + testPath('existing') + '\0A\0' + testPath('added') + '\0'
  const log = make('b', 'M') + make('c', 'M') + make('d', 'M') + make('e', 'A')
  const rows = selectRecentCases(log, [{ patchId: 'known' }], (_, revision) => revision[0] === 'b' ? 'known' : 'shared')
  assert.deepEqual(rows, [{ id: 'c'.repeat(40), base: sha, source: [files[0]], existing: [testPath('existing')], added: [testPath('added')] }])
})

test('the live planner exposes ranking evidence and keeps changed tests first', () => {
  const test = 'packages/taro-runtime/tests/class.spec.ts'
  const result = selectTests({ files: ['packages/taro-runtime/src/dom/class-list.ts', test], limit: 1 })
  assert.equal(result.selected[0].value, test)
  assert.deepEqual(result.selected[0].reasons.slice(0, 2), ['changed-test', 'name-prefix'])
})

test('focused selection keeps distinct source imports and repeated cross-package checks', () => {
  const names = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'].map(testPath)
  const imports = new Map([[names[0], [files[0]]], [names[1], [files[0]]], [names[2], [files[1]]]])
  const history = [
    { path: 'tests/integration.spec.ts', revisions: ['a', 'b'] },
    { path: 'tests/broad.spec.ts', revisions: ['a'] }
  ]
  const ranked = rankRecommendations(files, names, imports, history)
  const picked = firstPass(files, ranked).map(row => row.path)
  assert.deepEqual(picked, [names[0], names[2], history[0].path])
  assert.deepEqual(firstPass(files, []), [])
})

test('specific matches defer broader directory checks without discarding other directories', () => {
  const paths = ['navigation-bar', 'ui', 'storage', 'ui/index'].map(testPath)
  const ranked = rankRecommendations(files, paths, new Map(), [])
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), [paths[0], paths[2]])
  assert.equal(ranked.length, 4)
})

test('a missing consumer route keeps the leader without hiding distinct implementation evidence', () => {
  const base = { imports: [], reasons: ['consumer-call'], fixes: 0 }
  const rows: RankedCheck[] = [
    { ...base, path: testPath('leader') },
    { ...base, path: testPath('client'), via: [[files[0]]] },
    { ...base, path: testPath('copy'), via: [[files[0]]] }
  ]
  assert.deepEqual(firstPass([files[0]], rows), rows.slice(0, 2))
})

test('focused plans keep the full fallback and leave unused slots empty', () => {
  const files = ['packages/taro-runtime/src/dom/class-list.ts']
  const focused = selectTests({ files })
  const ranked = selectTests({ files, strategy: 'ranked' })
  assert.equal(focused.strategy, 'focused')
  assert.ok(focused.selected.every(row => row.kind === 'file'))
  assert.ok(focused.deferred.some(row => row.kind === 'suite' && row.reasons.includes('owner')))
  assert.ok(focused.selected.length < ranked.selected.length)
  const all = (plan: SelectionPlan) => [...plan.selected, ...plan.deferred].map(row => JSON.stringify(row)).sort()
  assert.deepEqual(all(focused), all(ranked))
})

test('time and count limits expose every required gap, including unknown durations', () => {
  const files = ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts']
  const budget = { seconds: 4, durations: { 'a.test.ts': 4, 'b.test.ts': 3 } }
  const plan = selectTests({ files, limit: 3, budget })
  assert.deepEqual(plan.selected.map(row => row.value), [files[0]])
  assert.ok(plan.timing)
  assert.deepEqual(plan.timing.overflow.map(row => row.value), [files[1]])
  assert.deepEqual(plan.timing.unknown.map(row => row.value), [files[2]])
  assert.equal(plan.timing.estimatedSeconds, 4)
  assert.deepEqual(plan.requiredGaps.map(row => row.value), files.slice(1))
  assert.throws(() => selectTests({ files, budget: { seconds: -1, durations: {} } }))
})

test('a multi-package window keeps a check for a package with only weak evidence', () => {
  const paths = [testPath('navigation-bar'), 'packages/lib/tests/barrel.spec.ts', 'packages/lib/tests/public.spec.ts']
  const sources = [...files, 'packages/lib/src/parser.ts']
  const ranked = rankRecommendations(sources, paths, new Map(), [], new Set(paths.slice(1)))
  assert.deepEqual(firstPass(sources, ranked).map(row => row.path), paths.slice(0, 2))
})

test('a matching export breaks import ties and does not suppress a separate source', () => {
  const names = ['a', 'b', 'c'].map(testPath)
  const imports = new Map([[names[0], [files[1]]], [names[1], [files[0]]], [names[2], [files[0]]]])
  const ranked = rankRecommendations(files, names, imports, [], new Set([names[2]]))
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), [names[0], names[2]])
})

test('the previous ranked strategy remains available without a time budget', () => {
  const files = ['a.test.ts', 'b.test.ts', 'c.test.ts']
  const plan = selectTests({ files, strategy: 'ranked', limit: 2 })
  assert.deepEqual(plan.selected.map(row => row.value), files.slice(0, 2))
  assert.deepEqual(plan.requiredGaps.map(row => row.value), files.slice(2))
  assert.equal(plan.timing, undefined)
})

test('joint history uses exact inputs across packages and ignores unrelated or broad changes', () => {
  const sources = new Set([...files, 'packages/lib/src/parser.ts'])
  const [integration, repeated, other, regression] = ['mini-e2e', 'compat', 'misc', 'watch'].map(testPath)
  const tracked = new Set([integration, repeated, other, regression])
  const patch = (id: string, type: string, inputs: string[], added: string[], modified: string[]) => '\0' + id.repeat(40) + ' ' + type + '(app): change\0\n' +
    [...inputs.map(path => 'M\0' + path), ...added.map(path => 'A\0' + path), ...modified.map(path => 'M\0' + path)].join('\0') + '\0'
  const feature = patch('b', 'feat', [...sources], [integration, other], [repeated])
  const refactor = patch('c', 'refactor', [...sources], [], [repeated])
  const fix = patch('d', 'fix', [...sources], [regression, testPath('removed')], [])
  const joint = jointTests(feature + refactor + fix, sources, tracked)
  assert.deepEqual([...joint], [[integration, 'joint-integration'], [repeated, 'joint-history'], [regression, 'joint-regression']])
  assert.ok(!jointTests(feature + feature, sources, tracked).has(repeated))
  assert.equal(jointTests(refactor, sources, tracked, [{ path: repeated, revisions: ['x', 'y'] }]).get(repeated), 'joint-history')
  const unrelated = patch('e', 'fix', [...files, 'packages/lib/src/other.ts'], [other], [])
  const bulk = patch('f', 'fix', [...sources], [other, ...Array.from({ length: 10 }, (_, i) => testPath(i))], [])
  assert.equal(jointTests(unrelated + bulk, sources, tracked).size, 0)
  const ranked = rankRecommendations([...sources], [], new Map(), [], new Set(), joint)
  assert.equal(firstPass([...sources], ranked).length, 3)

  const named = testPath('navigation-bar-shared')
  const imports = new Map([[named, new Set([files[0]])]])
  const added = patch('a', 'feat', [...sources], [named], [])
  const select = (log: string) => jointTests(log, sources, new Set([named]), [], imports)
  assert.deepEqual([...select(added)], [[named, 'joint-feature']])
  assert.equal(jointTests(added, sources, new Set([named])).size, 0)
  assert.equal(select(patch('b', 'feat', [...sources, 'packages/lib/src/other.ts'], [named], [])).size, 0)
  assert.equal(select(patch('b', 'feat', [...sources].slice(1), [named], [])).size, 0)
  assert.equal(select(patch('b', 'feat', [...sources], [], [named])).size, 0)
  assert.equal(select(patch('b', 'refactor', [...sources], [named], [])).size, 0)
})

test('a joint feature can recover a missing package without pushing out stronger direct checks', () => {
  const names = ['alpha', 'beta', 'delta', 'gamma', 'omega']
  const local = names.map(testPath)
  const inputs = [...names.map(name => 'packages/app/src/' + name + '.ts'), 'packages/lib/src/parser.ts']
  const feature = 'packages/lib/tests/parser-shared.spec.ts'
  const imports = new Map([...local, feature].map((path, i) => [path, new Set([inputs[i]])]))
  const evidence = new Map([[feature, 'joint-feature']])
  const rank = (symbols: Map<string, string[]>, history: HistoricalTest[] = [], links?: Map<string, WorkspaceLink>) =>
    rankRecommendations(inputs, [...imports.keys()], imports, history, symbols, evidence, new Map(), links).map(row => row.path)
  assert.deepEqual(rank(new Map()), [...local.slice(0, 4), feature, local[4]])
  const checks = new Map(local.map(path => [path, ['runCheck']]))
  assert.deepEqual(rank(checks), [...local, feature])
  const root = 'tests/workspace.spec.ts'
  const links = new Map([[root, { reason: 'workspace-import', via: [inputs[0]] }]])
  assert.deepEqual(rank(checks, [{ path: root, revisions: [sha] }], links), [...local.slice(0, 4), feature, root, local[4]])
  assert.deepEqual(rank(checks, [{ path: root, revisions: [sha, 'b'.repeat(40)] }], links), [root, ...local, feature])
  const represented = 'packages/lib/tests/parser.spec.ts'
  const parser = inputs.at(-1)
  assert.ok(parser)
  imports.set(represented, new Set([parser]))
  assert.deepEqual(rank(new Map(), [{ path: represented, revisions: [sha] }]), [represented, ...local, feature])
})

test('focused budget chooses the cheapest full importer in the window and records the blocked test', () => {
  const names = ['primary', 'partial', 'backup', 'cheaper', 'outside'].map(testPath)
  const rows = names.map((path, i) => ({ path, imports: i === 1 ? files.slice(0, 1) : files, reasons: ['direct-import'], fixes: 0 }))
  const checks = rows.map<SelectionCheck>(row => ({ kind: 'file', value: row.path, reasons: row.reasons }))
  const durations = Object.fromEntries(names.map((name, i) => [name, [12, 0.5, 2, 1, 0][i]]))
  const plan = (strategy: SelectionStrategy = 'focused') => scheduleChecks(checks, files, rows, strategy, 4, { seconds: 3, durations })
  const result = plan()
  assert.deepEqual(result.selected, [checks[3]])
  assert.deepEqual(result.deferred, [checks[0], checks[1], checks[2], checks[4]])
  assert.ok(result.timing)
  assert.deepEqual(result.timing.overflow, [checks[0]])
  assert.deepEqual(result.timing.alternatives, [{ original: names[0], alternative: names[3], sources: files, seconds: 1 }])
  assert.equal(result.timing.remaining, 2)
  assert.deepEqual(plan('ranked').timing?.alternatives, [])
  delete durations[names[0]]
  assert.deepEqual(plan().timing?.unknown, [checks[0]])
  assert.deepEqual(plan().selected, [checks[3]])
  checks[0].reasons.push('changed-test')
  assert.deepEqual(plan().requiredGaps, [checks[0]])
  assert.deepEqual(plan().selected, [])
})

test('a second blocked importer cannot spend the remaining budget twice on the same source', () => {
  const rows = ['a', 'b', 'c', 'd'].map((name, i) => ({
    path: testPath(name), imports: [files[0]], reasons: ['direct-import'], fixes: i < 2 ? 2 : 0
  }))
  const checks = rows.map<SelectionCheck>(row => ({ kind: 'file', value: row.path, reasons: row.reasons }))
  const budget = { seconds: 5, durations: { [rows[2].path]: 2, [rows[3].path]: 2 } }
  const result = scheduleChecks(checks, files, rows, 'focused', 4, budget)
  assert.deepEqual(result.selected, [checks[2]])
  assert.ok(result.timing)
  assert.deepEqual(result.timing.unknown, checks.slice(0, 2))
  assert.equal(result.timing.estimatedSeconds, 2)
})

test('indirect method evidence needs distinct public calls with the same test name token', () => {
  const declarations = ['public readCache ()', 'public async flushCache ()', 'private clearCache ()', 'public writeLog ()']
    .map(method => files[0] + '\0  ' + method).join('\n')
  const cache = testPath('cache')
  const local = [cache, testPath('other'), testPath('log')]
  const line = sha + ':' + cache + '\0'
  const repeated = line + 'client.readCache(); client.readCache(); client.clearCache(); client.writeLog()'
  assert.equal(methodTest(declarations, local, () => repeated), undefined)
  const path = methodTest(declarations, local, paths => {
    assert.deepEqual(paths, [cache])
    return repeated + '\n' + line + 'await client.flushCache ()'
  })
  assert.equal(path, cache)
  const ranked = rankRecommendations(files, [testPath('navigation-bar'), ...local], new Map(), [], new Set(), new Map([[path, 'method-calls']]))
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), [testPath('navigation-bar'), cache])
})

test('trace narrow test helpers and re-exports without treating them as direct imports', () => {
  const entry = testPath('entry')
  const bridge = 'packages/app/tests/bridge.ts'
  const barrel = 'packages/app/src/ui/index.ts'
  const lines = sha + ':' + entry + "\0import { run } from './bridge.js'"
  const content = new Map([
    [bridge, "export { run } from '../src/ui'"],
    [barrel, "export * from './navigationBar'"]
  ])
  const grep = (paths: string[]) => paths.map(path => sha + ':' + path + '\0' + content.get(path)).join('\n')
  const { paths } = dependencyEvidence(lines, files, new Set([...files, entry, bridge, barrel]), grep)
  assert.deepEqual(paths.get(entry), [[bridge, barrel, files[0]]])
  const [row] = rankRecommendations(files, [entry], new Map(), [], new Set(), new Map(), paths)
  assert.deepEqual(row.reasons, ['indirect-import'])
  assert.deepEqual(row.imports, [])
  assert.deepEqual(row.via, paths.get(entry))
})

test('unrelated importers through a shared entry point and cycles do not flood selection', () => {
  const barrel = 'packages/app/src/ui/index.ts'
  const cycle = 'packages/app/src/ui/cycle.ts'
  const lines = Array.from({ length: 12 }, (_, i) => testPath(i) + "\0import * as ui from '../src/ui'").join('\n')
  const content = [barrel + "\0export * from './navigationBar'", barrel + "\0import './cycle'", cycle + "\0import './index'"]
  const { paths } = dependencyEvidence(lines, files, new Set([...files, barrel, cycle]), () => content.join('\n'))
  assert.equal(paths.size, 0)
})

test('focused selection preserves distinct public surfaces without repeating a shared symbol', () => {
  const paths = ['a', 'b', 'c'].map(testPath)
  const symbols = new Map([[paths[0], ['fetchCache']], [paths[1], ['fetchCache']], [paths[2], ['clearCache']]])
  const ranked = rankRecommendations(files, paths, new Map(), [], symbols)
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), [paths[0], paths[2]])
})

test('repeated patches with the same outside companion give one historical vote', () => {
  const path = 'tests/cross.spec.ts'
  const related = 'packages/other/src/adapter.ts'
  const history = [{ path, revisions: ['a', 'b'] }]
  const patches = ['a', 'b'].map(id => '\0' + id + '\0\n' + files[0] + '\0' + related + '\0' + path + '\0').join('')
  const discounted = independentFixes(history, patches, files)
  assert.deepEqual(discounted[0].revisions, ['a'])
  assert.deepEqual(independentFixes(history, patches, [...files, related]), history)
  assert.deepEqual(history[0].revisions, ['a', 'b'])
  const local = [testPath('navigation-bar')]
  const ranked = rankRecommendations(files, local, new Map(), discounted)
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), local)
})

test('small fixes covering only the input keep their companion tests without promoting bulk patches', () => {
  const names = ['a', 'b', 'c', 'd'].map(testPath)
  const history = names.slice(0, 2).map(path => ({ path, revisions: ['a'] }))
  const pick = (paths: string[]) => {
    const patches = '\0a\0\n' + paths.join('\0') + '\0'
    return firstPass(files, rankRecommendations(files, names, new Map(), independentFixes(history, patches, files)))
      .map(row => row.path)
  }
  assert.deepEqual(pick([files[0], ...names.slice(0, 2)]), names.slice(0, 2))
  assert.deepEqual(pick([files[0], ...names]), [names[0]])
  assert.deepEqual(pick([files[0], 'packages/other/src/panel.ts', ...names.slice(0, 2)]), [names[0]])
})

test('indirect evidence ignores type-only links, high fan-out exports and cycles', () => {
  const entry = testPath('entry')
  const bridge = 'packages/app/src/bridge.ts'
  const cycle = 'packages/app/src/cycle.ts'
  const tracked = new Set([...files, entry, bridge, cycle])
  const start = entry + "\0import './nonexistent'; import '../src/bridge'"
  const link = bridge + "\0export * from './ui/navigationBar'"
  const cycles = [bridge + "\0import './cycle'", cycle + "\0import './bridge'"]
  const broad = Array.from({ length: 7 }, (_, i) => bridge + '\0export const value' + i + ' = 1')
  for (const content of [cycles, [...broad, link], [bridge + "\0import type { T } from './ui/navigationBar'"]]) {
    assert.equal(dependencyEvidence(start, files, tracked, () => content.join('\n')).paths.size, 0)
  }
  const { paths } = dependencyEvidence(start, files, tracked, () => link)
  assert.deepEqual(paths.get(entry), [[bridge, files[0]]])
  const direct = testPath('direct')
  const ranking = rankRecommendations(files, [entry, direct], new Map([[direct, [files[0]]]]), [], new Map(), new Map(), paths)
  const checks = ranking.map<SelectionCheck>(({ path, reasons }) => ({ kind: 'file', value: path, reasons }))
  const plan = scheduleChecks(checks, files, ranking, 'focused', 2, { seconds: 1, durations: { [direct]: 4, [entry]: 1 } })
  assert.deepEqual(plan.selected, [])
  assert.deepEqual(plan.timing?.alternatives, [])
})

test('an indirect hint cannot displace an export reference at the rank limit', () => {
  const [direct, api, helper] = ['direct', 'surface', 'helper'].map(testPath)
  const ranked = rankRecommendations(files, [direct, api, helper], new Map([[direct, files]]), [],
    new Map([[api, ['openMenu']]]), new Map(), new Map([[helper, [['bridge.ts', files[0]]]]]))
  assert.deepEqual(ranked.map(row => row.path), [direct, api, helper])
})

test('a history-only lead retains at most one alternative from a different patch', () => {
  const names = ['alpha', 'beta', 'gamma'].map(testPath)
  const history = names.map((path, i) => ({ path, revisions: [String(i)] }))
  const ranked = rankRecommendations(files, names, new Map(), history)
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), names.slice(0, 2))
  assert.deepEqual(firstPass(files, ranked.slice(0, 1)).map(row => row.path), names.slice(0, 1))
})

test('an explicit file minimum counts pinned tests, respects both limits and never pulls in suites', () => {
  const names = ['a', 'b', 'c'].map(testPath)
  const ranked = rankRecommendations(files, names, new Map(names.map(path => [path, files])), [])
  const pinned: SelectionCheck = { kind: 'file', value: 'changed.spec.ts', reasons: ['changed-test'] }
  const checks: SelectionCheck[] = [
    pinned, ...ranked.map<SelectionCheck>(row => ({ kind: 'file', value: row.path, reasons: row.reasons })),
    { kind: 'suite', value: 'owner', reasons: ['owner'] }
  ]
  const plan = (min: number, budget?: SelectionBudget) => scheduleChecks(checks, files, ranked, 'focused', 5, budget, min)
  assert.deepEqual(firstPass(files, ranked, 2).map(row => row.path), names.slice(0, 2))
  assert.deepEqual(plan(2).selected, checks.slice(0, 2))
  assert.deepEqual(plan(3).selected, checks.slice(0, 3))
  assert.deepEqual(plan(5).selected, checks.slice(0, 4))
  assert.deepEqual(plan(3, { seconds: 1, durations: { [pinned.value]: 1, [names[0]]: 2 } }).selected, [pinned])
  assert.throws(() => plan(6))
})

test('direct clients of the same class keep distinct calls but deduplicate duplicate usage', () => {
  const names = ['a', 'b', 'c'].map(testPath)
  const lines = names.map(path => sha + ':' + path + "\0import Store from '../src/storage'").join('\n')
  const imports = directImports(lines, files)
  const ranked = rankRecommendations(files, names, imports, [])
  const grep = () => names.map((path, i) => sha + ':' + path + '\0const store = new Store(); other.unrelated(); store.' +
    (i === 2 ? 'remove' : 'get') + '()').join('\n')
  annotateCalls(ranked, lines, grep)
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), [names[0], names[2]])
  assert.deepEqual(ranked[2].calls, [files[1] + '#remove'])
})

test('same-method clients distinguish empty construction from supplied options once', () => {
  const tests = ['configured', 'empty', 'plain', 'repeat', 'unknown'].map(testPath)
  const lines = tests.map(path => sha + ':' + path + "\0import Store from '../src/storage'").join('\n')
  const args = ['settings', '{}', '', '{ debug: true }', 'createConfig()']
  const ranked = rankRecommendations(files, tests, directImports(lines, files), [])
  const grep = () => tests.map((path, i) => sha + ':' + path + '\0const store = new Store(' + args[i] + '); store.read()').join('\n')
  annotateCalls(ranked, lines, grep)
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), tests.slice(0, 2))
  assert.deepEqual(ranked[0].calls, [files[1] + '#read', files[1] + '#read:argument'])
  assert.deepEqual(ranked[1].calls, [files[1] + '#read', files[1] + '#read:empty'])
  assert.deepEqual(ranked[4].calls, [files[1] + '#read'])
})

test('construction hints stay on the called method and follow reassignment in source order', () => {
  const tests = ['both', 'configured', 'empty'].map(testPath)
  const lines = tests.map(path => path + "\0import Store from '../src/storage'").join('\n')
  const ranked = rankRecommendations(files, tests, directImports(lines, files), [])
  const grep = () => [
    tests[0] + '\0let s = new Store(); s.read(); s = new Store(opts); s.read()',
    tests[1] + '\0const s = new Store(opts); s.read(); s.save()',
    tests[2] + '\0const s = new Store({}); s.read(); s.reset()'
  ].join('\n')
  annotateCalls(ranked, lines, grep)
  assert.deepEqual(ranked.map(row => row.calls?.map(call => call.split('#')[1])), [
    ['read', 'read:empty', 'read:argument'],
    ['read', 'save', 'read:argument'],
    ['read', 'reset', 'read:empty']
  ])
})

test('only the widest title-confirmed direct client breaks a cross-package tie', () => {
  const index = files[1]
  const deps = ['sass', 'less', 'postcss'].map(name => 'packages/app/src/storage/' + name + '.ts')
  const sibling = 'packages/alpha/src/index.ts'
  const other = 'packages/alpha/tests/other.spec.ts'
  const [small, wide] = ['basic', 'options'].map(testPath)
  const imports = new Map([[other, new Set([sibling])], [small, new Set([index])], [wide, new Set([index])]])
  const evidence = new Map([[small, 'case-title'], [wide, 'case-title']])
  const routes = deps.map(dep => [index, dep])
  const paths = new Map([[small, routes.slice(0, 2)], [wide, routes]])
  const rank = () => rankRecommendations([sibling, index, ...deps], [...imports.keys()], imports, [], new Map(), evidence, paths)
    .map(row => row.path)
  assert.deepEqual(rank(), [wide, other, small])
  paths.set(wide, [routes[0], routes[1], routes[1]])
  assert.deepEqual(rank(), [other, small, wide])
  paths.set(wide, [routes[0], routes[1], ['packages/app/src/other.ts', deps[2]]])
  assert.deepEqual(rank(), [other, small, wide])
})

test('a shared named binding can cross a busy module only with a second changed dependency', () => {
  const client = testPath('input')
  const other = testPath('other')
  const bridge = 'packages/app/src/adapter.ts'
  const lines = [client + "\0import { parse as run } from '../src/adapter'", other + "\0import { separate } from '../src/adapter'"].join('\n')
  const broad = Array.from({ length: 8 }, (_, i) => bridge + '\0export const item' + i + ' = 0')
  const grep = (paths: string[]) => paths.includes(bridge)
    ? [...broad, bridge + "\0import { read } from './storage'"].join('\n')
    : files[0] + "\0import { parse } from '../adapter'"
  const tracked = new Set([...files, bridge, client, other])
  const { paths, shared } = dependencyEvidence(lines, files, tracked, grep)
  assert.deepEqual([...paths], [[client, [[bridge, files[1]]]]])
  assert.deepEqual([...shared], [client])
  assert.equal(dependencyEvidence(lines, files.slice(1), tracked, grep).paths.size, 0)
})

test('a prior consumer pair is kept for a complete multi-source match only', () => {
  const paths = ['packages/lib/tests/main.spec.ts', 'packages/lib/tests/parser.spec.ts']
  const patches = '\0a\0\n' + [...files, 'packages/lib/src/index.ts', ...paths].join('\0') + '\0'
  const history = paths.map(path => ({ path, revisions: ['a'] }))
  const pick = (inputs: string[]) => firstPass(inputs, rankRecommendations(inputs, [], new Map(), independentFixes(history, patches, inputs)))
  assert.equal(pick(files).length, 2)
  assert.equal(pick([files[0]]).length, 1)
  assert.equal(pick([...files, 'packages/app/src/unrelated.ts']).length, 1)
})

test('a template import is a last resort only for a unique test of the same directory', () => {
  const file = 'packages/app/src/api/storage/cache.ts'
  const line = testPath('services') + `\0const api = require(\`../src/api/storage/\${service.name}\`)`
  assert.equal(templateTest(line, file), testPath('services'))
  assert.equal(templateTest(line + '\n' + line.replace('services', 'data'), file), undefined)
  assert.equal(templateTest(line.replace('storage/', 'other/'), file), undefined)
  assert.equal(templateTest(line.replace('service.name', 'run()'), file), undefined)
  assert.equal(templateTest(line.replace('storage/', ''), file), undefined)
  assert.equal(templateTest(line.replace('require', '// require'), file), undefined)
})

function relatedPatch (type: string, paths: string[], id = sha) {
  return '\0' + id + ' ' + type + '(app): change\0\n' + paths.map(path => 'M\0' + path).join('\0') + '\0'
}

test('a narrow non-fix can identify a missing consumer without changing fix counts', () => {
  const consumer = 'packages/client/tests/render.spec.ts'
  const tracked = new Set([consumer, testPath('local')])
  const sources = new Set(files)
  const ranked = rankRecommendations(files, [], new Map(), [{ path: testPath('local'), revisions: [sha] }])
  const patch = relatedPatch('test', [files[0], consumer])
  retainCompanions(patch, sources, tracked, ranked)
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), [testPath('local'), consumer])
  assert.deepEqual(ranked[1].reasons, ['companion-test'])
  assert.deepEqual(ranked[1].revisions, [])
  assert.equal(ranked[1].fixes, 0)
  const ignored = [
    relatedPatch('fix', [files[0], consumer]),
    relatedPatch('feat', [files[0], consumer]),
    relatedPatch('test', ['packages/app/src/unrelated.ts', consumer]),
    relatedPatch('refactor', [files[0], consumer, ...Array(7).fill('README.md')]),
    relatedPatch('test', [files[0], testPath('local')]),
    relatedPatch('test', [files[0], 'packages/client/tests/deleted.spec.ts'])
  ]
  const empty: RankedCheck[] = []
  retainCompanions(ignored.join(''), sources, tracked, empty)
  assert.deepEqual(empty, [])
})

test('a companion only exchanges deferred callers and respects smaller windows', () => {
  const tests = ['first', 'copy', 'unique', 'other', 'recent'].map(testPath)
  const ranked = tests.map((path, i) => ({
    path,
    reasons: ['entry-call', 'indirect-import'],
    fixes: 0,
    imports: [],
    via: [[files[0]]],
    calls: [i === 2 ? 'entry#{other}' : 'entry#{common}']
  }))
  const history = relatedPatch('refactor', [files[0], tests[4]])
  retainCompanions(history, new Set(files), new Set(tests), ranked)
  assert.deepEqual(ranked.map(row => row.path), [tests[0], tests[4], tests[2], tests[3], tests[1]])
  assert.deepEqual(firstPass(files, ranked.slice(0, 1)).map(row => row.path), [tests[0]])
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), [tests[0], tests[4], tests[2]])
})

test('direct importers can specialize in different dependencies of a shared module', () => {
  const file = 'packages/app/src/parser.ts'
  const modules = ['events', 'template', 'utils', 'types', 'helper'].map(name => 'packages/app/src/' + name + '.ts')
  const tests = ['event', 'template', 'utils', 'types', 'helper', 'unrelated'].map(testPath)
  const lines = tests.map(path => path + "\0import parse from '../src/parser'").join('\n')
  const declarations = ['events', 'template', 'utils'].map(name => file + "\0import value from './" + name + "'")
  declarations.push(file + "\0import type { Type } from './types'", file + "\0// import helper from './helper'")
  const tracked = new Set([file, ...modules])
  const { named } = dependencyEvidence(lines, [file], tracked, () => declarations.join('\n'))
  assert.deepEqual([...named], tests.slice(0, 2))
  const rows = tests.map(path => ({ path, reasons: named.has(path) ? ['dependency-name'] : [], imports: [file], fixes: 0 }))
  assert.deepEqual(firstPass([file], rows).map(row => row.path), tests.slice(0, 2))
  const many = lines + [1, 2, 3].map(n => '\n' + testPath('more' + n) + "\0require('../src/parser')").join('')
  assert.equal(dependencyEvidence(many, [file], tracked, () => declarations.join('\n')).named.size, 0)
})

test('a shared helper requires matching named calls on both sides', () => {
  const source = 'packages/app/src/parser.ts'
  const helper = 'packages/app/src/codec.ts'
  const other = 'packages/app/src/sub/codec.ts'
  const tests = ['alias', 'other', 'unused', 'types', 'different'].map(testPath)
  const lines = [
    tests[0] + "\0import { decode as parse } from '../src/codec'",
    tests[1] + "\0import { decode } from '../src/sub/codec'",
    tests[2] + "\0import { encode } from '../src/codec'",
    tests[3] + "\0import type { decode } from '../src/codec'",
    tests[4] + "\0import { compress } from '../src/codec'"
  ]
  const declarations = [source + "\0import { decode as read, encode } from './codec'"]
  const calls = [source + '\0read(data)', source + '\0encode(data)', tests[0] + '\0expect(parse(data))',
    tests[1] + '\0decode(data)', tests[2] + '\0// encode(data)', tests[2] + '\0obj.encode(data)',
    tests[3] + '\0decode(data)', tests[4] + '\0compress(data)']
  function find (direct = new Set<string>()) {
    const grep = (paths: string[], flag: string) => (flag === '-E' ? declarations : calls).filter(line => paths.includes(line.split('\0')[0])).join('\n')
    return dependencyEvidence(lines.join('\n'), [source], new Set([source, helper, other]), grep).helperTests(direct)
  }
  assert.deepEqual([...find()], [tests[0]])
  assert.equal(find(new Set([source])).size, 0)
  lines[0] = lines[0].replace('decode as parse', 'decode as parse, resetCodec')
  calls.push(tests[0] + '\0resetCodec()')
  assert.deepEqual([...find(new Set([source]))], [tests[0]])
  calls.shift()
  assert.equal(find().size, 0)
  calls.push(source + '\0read(data)')
  lines.push(testPath('duplicate') + "\0import { decode } from '../src/codec'")
  calls.push(testPath('duplicate') + '\0decode(data)')
  assert.equal(find().size, 0)
})

test('a compiled client complements an indirect wrapper for the same export', () => {
  const lead = { path: testPath('wrapper'), imports: [], fixes: 0, via: [[files[1], files[0]]], references: ['compile'], reasons: ['indirect-import', 'export-reference'] }
  const built = { ...lead, path: testPath('built'), via: [[files[0]]], reasons: ['compiled-import', 'indirect-import', 'export-reference'] }
  assert.deepEqual(firstPass(files, [lead, built]), [lead, built])
  assert.deepEqual(firstPass(files, [lead, { ...built, references: [] }]), [lead])
})

test('relative workspace evidence supplements a direct importer even with a prior fix', () => {
  const local = testPath('compile')
  const remote = 'packages/consumer/tests/adapter.spec.ts'
  const imports = new Map([[local, [files[0]]]])
  const links = new Map([[remote, { reason: 'workspace-relative', via: [files[0]] }]])
  const ranked = rankRecommendations(files, [local], imports, [{ path: remote, revisions: [sha] }], new Map(), new Map(), new Map(), links)
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), [local, remote])
  assert.deepEqual(ranked[1].imports, [])
})

test('a named direct importer referencing an export breaks cross-package ties only', () => {
  const sources = ['packages/app/src/alpha.ts', 'packages/lib/src/beta.ts']
  const tests = [testPath('alpha'), 'packages/lib/tests/beta.spec.ts']
  const imports = new Map(tests.map((path, i) => [path, [sources[i]]]))
  const symbols = new Map([[tests[1], new Set(['parseInput'])]])
  const ranked = rankRecommendations(sources, tests, imports, [], symbols)
  assert.deepEqual(ranked.map(row => row.path), [...tests].reverse())
  const prior = rankRecommendations(sources, tests, imports, [{ path: tests[0], revisions: [sha] }], symbols)
  assert.equal(prior[0].path, tests[0])
  const local = [testPath('alpha'), testPath('beta')]
  const files = [sources[0], 'packages/app/src/beta.ts']
  const same = rankRecommendations(files, local, new Map(local.map((path, i) => [path, [files[i]]])),
    [], new Map([[local[1], new Set(['parseInput'])]]))
  assert.deepEqual(same.map(row => row.path), local)
})

test('a named class suite must construct it and exercise a method of the changed source', () => {
  const source = 'packages/app/src/node.ts'
  const observer = 'packages/app/src/observer.ts'
  const suite = testPath('events')
  const lines = suite + "\0import * as runtime from '../src/index'"
  const tracked = new Set([source, observer, suite, 'packages/app/src/index.ts'])
  const files: Record<string, string> = {
    [source]: "import { NodeObserver as Watch } from './observer'\n  public appendChild (child) {\n    Watch.record(event)\n  }",
    [suite]: "describe('NodeObserver', () => {\n const observer = new NodeObserver()\n node.appendChild(child)\n})"
  }
  function scan () {
    const grep = (paths: string[]) => paths.flatMap(path => (files[path] ?? '').split('\n').map(code => path + '\0' + code)).join('\n')
    return dependencyEvidence(lines, [source], tracked, grep).constructors
  }
  assert.deepEqual([...scan()], [suite])
  const original = files[suite]
  files[suite] = original.replace('node.appendChild(child)', 'node.otherMethod(child)')
  assert.equal(scan().length, 0)
  files[suite] = original.replace('const observer', '// const observer')
  assert.equal(scan().length, 0)
  files[suite] = original
  const implementation = files[source]
  files[source] = implementation.replace('Watch.record', 'other.Watch.record')
  assert.equal(scan().length, 0)
  files[source] = implementation.replace('import {', 'import type {')
  assert.equal(scan().length, 0)
})

test('a suite can name the directory and common prefix of a wrapper and its input', () => {
  const schema = 'packages/app/src/doctor/configSchema.ts'
  const wrapper = 'packages/app/src/doctor/configValidator.ts'
  const match = testPath('doctor-config')
  const near = testPath('doctor-conf')
  const other = testPath('build-config')
  const paths = new Map([[match, [[wrapper, schema]]], [near, [[wrapper, schema]]], [other, [[wrapper, schema]]]])
  const rank = () => rankRecommendations([schema], [near, other, match, testPath('doctor')], new Map(), [], new Map(), new Map(), paths)
  const ranked = rank()
  assert.deepEqual(ranked[0].reasons, ['named-wrapper', 'indirect-import'])
  assert.deepEqual(firstPass([schema], ranked).map(row => row.path), [match, testPath('doctor')])
  for (const via of ['src/build/configValidator', 'src/doctor/configure', 'src/doctor/other']) {
    paths.set(match, [['packages/app/' + via + '.ts', schema]])
    assert.ok(rank().every(row => !row.reasons.includes('named-wrapper')))
  }
})

test('supplemental API and conversion checks preserve the owning package representative', () => {
  const remote = 'crates/other/src/tests/example.rs'
  const local = testPath('legacy')
  const caller = testPath('scaleSize')
  const plugin = 'packages/postcss-pxtransform/__tests__/index.test.js'
  const history = [remote, local].map(path => ({ path, revisions: [sha] }))
  const ranked = rankRecommendations(files, [local], new Map(), history)
  appendHint(ranked, caller, 'api-call')
  appendHint(ranked, plugin, 'px-transform')
  assert.deepEqual(firstPass(files, ranked).map(row => row.path), [remote, local, caller, plugin])
})

test('a direct client can specialize in a named constant from a shared dependency', () => {
  const source = 'packages/app/src/index.ts'
  const constants = 'packages/app/src/constants.ts'
  const tests = ['loop', 'event', 'state', 'other'].map(testPath)
  const imports = tests.map(test => test + "\0import compile from '../src'")
  imports.push(tests[0] + "\0import { LOOP_STATE as key } from '../src/constants'",
    tests[1] + "\0import { EVENTS_KEY } from '../src/constants'",
    tests[2] + "\0import type { STATE_KEY } from '../src/constants'",
    tests[3] + "\0import { OTHER_KEY } from '../src/unrelated'")
  const grep = () => source + "\0import { VALUE } from './constants'"
  const tracked = new Set([source, constants, 'packages/app/src/unrelated.ts'])
  const { named } = dependencyEvidence(imports.join('\n'), [source], tracked, grep)
  assert.deepEqual([...named], [tests[0]])
})

test('a shared option needs a matching suite, title and assertion on the imported helper', () => {
  const source = 'packages/app/src/build.ts'
  const helper = 'packages/app/src/options.ts'
  const suite = testPath('isShared')
  const inputs = [source + "\0import { defaults } from './options'", source + '\0const extraPackages: string[] = config.extra || []']
  const title = suite + "\0it('extraPackages accepts subpaths', () => {"
  const check = suite + '\0expect(accepts(pkg, list)).toBe(true)'
  const find = (...lines: string[]) => {
    const grep = (paths: string[]) => [...inputs, ...lines].filter(line => paths.includes(line.split('\0')[0])).join('\n')
    const imports = suite + "\0import { isShared as accepts } from '../src/options'"
    return dependencyEvidence(imports, [source], new Set([source, helper]), grep).optionTest()
  }
  assert.equal(find(title, check), suite)
  assert.equal(find(title, check.replace('accepts', 'isShared')), undefined)
  assert.equal(find(title, suite + "\0it('another case', () => {", check), undefined)
  assert.equal(find(title.replace('extraPackages', 'extraPackagesOther'), check), undefined)
  assert.equal(find(title, suite + '\0// expect(accepts(pkg)).toBe(true)'), undefined)
})

test('export references distinguish exact cases and local bundle calls from presence checks', () => {
  const paths = ['case', 'call', 'assert', 'foreign', 'comment'].map(testPath)
  const ranked = paths.map(path => ({ path, reasons: ['export-reference'], references: ['createApp'] }))
  const load = "const api = require('../dist/runtime.esm')"
  const lines = [
    ["it('createApp', () => {"],
    [load, 'api.createApp(root)'],
    [load, 'expect(api.createApp).toBeDefined()', 'other.createApp(root)'],
    [load.replace('../dist', '../../client/dist'), 'api.createApp(root)'],
    [load, '// api.createApp(root)', "it('createAppOther', () => {"]
  ]
  annotateExportChecks(ranked, () => lines.flatMap((list, i) => list.map(code => sha + ':' + paths[i] + '\0' + code)).join('\n'))
  assert.deepEqual(ranked.map(row => row.reasons[1]), ['export-case', 'bundle-call', undefined, undefined, undefined])
})

test('only runtime imports compete for the first focused slot', () => {
  const noise = testPath('aaa')
  const actual = testPath('zzz')
  const lines = [
    "// import { read } from '../src/storage'",
    "/* require('../src/storage') */",
    "const text = \"import { read } from '../src/storage'\"",
    "const fixture = `require('../src/storage')`",
    "const a = 1 // require('../src/storage')",
    "import type { Read } from '../src/storage'",
    "import { /* docs */ type Read, type Key } from '../src/storage'",
    "import { type Read, type Key as K } from '../src/storage'",
    "export { type Read } from '../src/storage'"
  ].map(code => noise + '\0' + code)
  lines.push(actual + "\0import { type Read, read } from '../src/storage'")
  const imports = directImports(lines.join('\n'), files)
  assert.deepEqual([...imports.keys()], [actual])
  const ranked = rankRecommendations(files, [noise, actual], imports, [])
  assert.equal(firstPass(files, ranked)[0].path, actual)
})

test('a helper must import a value before it contributes indirect evidence', () => {
  const via = 'packages/app/tests/wrapper.ts'
  const client = testPath('consumer')
  const lines = client + "\0import { read } from './wrapper'"
  const trace = (bindings: string) => {
    const route = via + '\0import { ' + bindings + " } from '../src/storage'"
    const grep = (paths: string[]) => paths.includes(via) ? route : ''
    return dependencyEvidence(lines, [files[1]], new Set([via, files[1], client]), grep).paths
  }
  assert.equal(trace('type Read').size, 0)
  assert.equal(trace('/* docs */ type Read').size, 0)
  assert.deepEqual(trace('/* docs */ type Read, read').get(client), [[via, files[1]]])
  assert.deepEqual(trace('type Read, read').get(client), [[via, files[1]]])
})

test('a multiline import tail keeps its direct first-pass test with or without a semicolon', () => {
  const source = ['packages/app/src/storage.ts']
  const file = 'packages/app/tests/other.test.ts'
  for (const suffix of ['', ';', '; // use storage']) {
    const lines = sha + ':' + file + "\0} from '../src/storage'" + suffix
    const imports = directImports(lines, source)
    assert.deepEqual([...imports.get(file) ?? []], source)
    const ranked = rankRecommendations(source, [file], imports, [])
    assert.deepEqual(firstPass(source, ranked).map(row => row.path), [file])
  }
})

test('resolve split declarations from their original tree and exclude erased or embedded imports', () => {
  const source = ['packages/app/src/storage.ts']
  const examples = [
    "import {\n  type Key,\n  read,\n} from '../src/storage';",
    "export {\n  write as save\n} from '../src/storage'",
    "import { read }\n  from '../src/storage';",
    "import { read,\n  write } from '../src/storage';",
    "import type {\n  Key\n} from '../src/storage'",
    "export type {\n  Key\n} from '../src/storage';",
    "export {\n  type Key, // no value\n  type Store\n} from '../src/storage';",
    "/* import {\n  read\n} from '../src/storage';\n*/",
    "const example = `import {\n  read\n} from '../src/storage'\n`"
  ]
  const paths = examples.map((_, i) => testPath(String(i)))
  const prefix = (i: number) => sha + ':' + paths[i] + '\0'
  const content = examples.flatMap((code, i) => code.split('\n').map(line => prefix(i) + line))
  const lines = content.filter(line => line.includes(' from ')).join('\n')
  let reads = 0
  const restored = completeImports(lines, requested => {
    assert.deepEqual(requested, paths)
    reads++
    return content.join('\n')
  })
  assert.deepEqual([...directImports(restored, source).keys()], paths.slice(0, 4))
  assert.equal(reads, 1)
  const unrelated = prefix(0) + 'read()'
  assert.equal(completeImports(unrelated, () => assert.fail('unexpected file read')), unrelated)
})

test('imports in multiline fixtures cannot displace the real caller in the focused pass', () => {
  const source = ['packages/app/src/storage.ts']
  const noise = testPath('aaa')
  const caller = testPath('zzz')
  const statement = "import { read } from '../src/storage'"
  const load = "const store = require('../src/storage')"
  for (const prefix of ['', sha + ':']) {
    const records = (file: string, lines: string[]) => lines.map(line => prefix + file + '\0' + line)
    const content = [
      ...records(noise, ['/*', statement, load, '*/', 'const fixture = `', statement, load, '`']),
      ...records(caller, [statement, 'read()'])
    ]
    const lines = content.filter(line => line.includes('../src/storage')).join('\n')
    const restored = completeImports(lines, () => content.join('\n'))
    const imports = directImports(restored, source)
    assert.deepEqual([...imports.keys()], [caller])
    const ranked = rankRecommendations(source, [noise, caller], imports, [])
    assert.deepEqual(firstPass(source, ranked).map(row => row.path), [caller])
  }
})

test('repeated searches reuse the same tree for bindings, paths and real module calls', () => {
  const file = testPath('consumer')
  const lines = [
    'import {', "  read as load } from '../src/storage'  ",
    "const bar = require('../src/ui/navigationBar')", "await import('../src/storage')"
  ].map(line => file + '\0' + line)
  const cache = new Map<string, Map<string, string[]>>()
  const bindings = completeImports(lines[0], () => lines.join('\n'), cache)
  assert.match(bindings, /read as load/)
  const search = (line: string) => completeImports(line, () => assert.fail('unexpected reread'), cache)
  assert.equal(search(lines[1].trimEnd()), bindings)
  assert.equal(search(lines.slice(0, 2).join('\n')), bindings)
  const targets = directImports(search(lines.slice(2).join('\n')), files).get(file)
  assert.ok(targets)
  assert.deepEqual([...targets], files)
})
