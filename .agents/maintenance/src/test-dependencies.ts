import { posix } from 'node:path'

import { outputImports } from './test-consumers.ts'
import { getOrCreate, grepRecords, testFile } from './test-files.ts'
import { directImports, owner, runtimeLine, sourceGroup } from './test-ranking.ts'

import type { Grep } from './test-files.ts'
import type { HistoricalTest, PriorTest, TestRecommendation } from './test-ranking.ts'

type ImportGraph = Map<string, Set<string>>
type UserBindings = Map<string, Map<string, string>>
type NamedImports = Map<string, UserBindings>
type TitleCandidates = Map<string, Map<string, string[]>>
type TestPaths = Map<string, string[][]>
type Construction = 'empty' | 'argument'
type Instance = { file: string, mode: Construction | undefined }

export const importPattern = "(from|require|import)[[:space:](]*['\"`]\\."

// Never evaluate the template. A variable leaf inside one fixed directory
// can suggest a test, but cannot prove that the changed module is imported.
export function templateTest (lines: string, source: string) {
  const tests = new Set<string>()
  for (const [test, code] of grepRecords(lines)) {
    if (owner(test) !== owner(source)) continue
    const match = /^\s*(?:(?:const|let|var)\s+)?(?:\w+\s*=\s*)?(?:await\s+)?(?:require|import)\(\s*`(\.{1,2}\/[\w./-]*\/)\$\{\w+(?:\.\w+)*\}`\s*\)/.exec(code)
    if (!match) continue
    const directory = posix.join(posix.dirname(test), match[1].slice(0, -1))
    if (directory === posix.dirname(source) && directory.includes('/src/')) tests.add(test)
  }
  if (tests.size === 1) return [...tests][0]
}

// Classify only simple, complete argument lists. Never retain option values.
function construction (args: string): Construction | undefined {
  if (/^\s*(?:\{\s*\})?\s*\)/.test(args)) return 'empty'
  if (/^\s*(?:[a-zA-Z_$][\w$]*|\{\s*[\w$]+[^{}()]*\})\s*\)/.test(args)) return 'argument'
}

// Only compare tests that instantiate the same imported default class.
// Grep candidate files from the same index or historical tree as the ranker.
export function annotateCalls (ranked: TestRecommendation[], lines: string, grep: Grep) {
  const modules = new Map(ranked.map(row => [row.path, [...row.imports, ...row.via.map(path => path[0])]]))
  const constructors = new Map<string, Map<string, string>>()
  const users = new Map<string, Set<string>>()
  for (const line of lines.split('\n')) {
    const [test, code] = splitLine(line)
    const match = /^\s*import\s+([A-Z]\w*)\s*(?:,.*)?\s+from\s+['"]/.exec(code)
    const targets = modules.get(test)
    if (!match || !targets) continue
    const [file] = directImports(line, targets).get(test) ?? []
    if (!file) continue
    getOrCreate(constructors, test, () => new Map<string, string>()).set(match[1], file)
    getOrCreate(users, file, () => new Set<string>()).add(test)
  }
  const shared = (file: string) => (users.get(file)?.size ?? 0) > 1
  const clients = [...constructors].filter(([, names]) => [...names.values()].some(shared)).map(([test]) => test)
  if (!clients.length) return
  const content = grep(clients, '-E', '-e', '=[[:space:]]*new[[:space:]]|[.][a-zA-Z_][[:alnum:]_]*[[:space:]]*[(]')
  const instances = new Map<string, Map<string, Instance | null>>()
  const methods = new Map<string, Set<string>>()
  const modes = new Map<string, Record<Construction, Set<string>>>()
  for (const [test, code] of grepRecords(content)) {
    const names = constructors.get(test)
    if (!names || /^\s*(?:[/]|[*])/.test(code)) continue
    const bindings = getOrCreate(instances, test, () => new Map<string, Instance | null>())
    for (const match of code.matchAll(/\b(\w+)(?:\s*=\s*new\s+(\w+)|\.(\w+))\s*\(/g)) {
      const [, variable, name, method] = match
      if (name) {
        const file = names.get(name)
        const mode = construction(code.slice(match.index + match[0].length))
        bindings.set(variable, file && shared(file) ? { file, mode } : null)
        continue
      }
      const instance = bindings.get(variable)
      if (!instance) continue
      const call = instance.file + '#' + method
      getOrCreate(methods, test, () => new Set<string>()).add(call)
      if (!instance.mode) continue
      const callers = getOrCreate(modes, call, () => ({ empty: new Set<string>(), argument: new Set<string>() }))
      callers[instance.mode].add(test)
    }
  }
  // A different argument alone is weak evidence. Require both forms
  // on the very same method before distinguishing their callers.
  for (const [call, { empty, argument }] of modes) {
    if (!empty.size || !argument.size) continue
    for (const test of empty) methods.get(test)?.add(call + ':empty')
    for (const test of argument) methods.get(test)?.add(call + ':argument')
  }
  for (const row of ranked) {
    const calls = methods.get(row.path)
    if (!calls) continue
    row.calls = [...calls].slice(0, 16)
    row.reasons.push('instance-call')
  }
}

// A reference through a bundle may be a public-surface check only.
// Distinguish an invocation on that bundle or a case naming the export.
export function annotateExportChecks (ranked: Pick<TestRecommendation, 'path' | 'reasons' | 'references'>[], grep: Grep) {
  if (ranked.length > 5) return
  const clients = new Map(ranked.filter(row => row.reasons.length === 1 &&
    row.reasons[0] === 'export-reference').map(row => [row.path, row]))
  if (!clients.size) return
  const receivers = new Map<string, string>()
  const lines = grep([...clients.keys()], '-E', '-e', 'require[[:space:]]*[(]|(it|test)[[:space:]]*[(]|[.][[:alnum:]_]+[[:space:]]*[(]')
  for (const [test, code] of grepRecords(lines)) {
    const row = clients.get(test)
    if (!row || /^\s*[/*]/.test(code)) continue
    const bundle = /^\s*(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"]((?:\.\.\/)+dist\/[\w./-]+)['"]\s*\)/.exec(code)
    if (bundle && posix.join(posix.dirname(test), bundle[2]).startsWith(owner(test) + 'dist/')) receivers.set(test, bundle[1])
    const title = /^\s*(?:it|test)\s*\(\s*['"](\w+)['"]\s*,/.exec(code)?.[1]
    const called = [...code.matchAll(/(?<![.\w$])(\w+)\.(\w+)\s*\(/g)].some(([, object, name]) =>
      object === receivers.get(test) && row.references.includes(name))
    if (called || (title && row.references.includes(title))) {
      row.reasons.push(called ? 'bundle-call' : 'export-case')
      clients.delete(test)
    }
  }
}

function splitLine (line: string): [string, string] {
  const [file, code = ''] = line.split('\0')
  return [file.replace(/^[a-f0-9]{40,64}:/, ''), code]
}

// Record named imports by their exported name, including local aliases.
function namedImports (lines: string, edges: ImportGraph) {
  const bindings: NamedImports = new Map()
  for (const line of lines.split('\n')) {
    const [file, code] = splitLine(line)
    const match = /^\s*import\s*\{([^}]+)\}\s*from\s*['"]/.exec(code)
    const targets = edges.get(file)
    if (!match || !targets) continue
    const [dependency] = directImports(line, [...targets]).get(file) ?? []
    if (!dependency) continue
    const byUser = getOrCreate(bindings, dependency, () => new Map())
    const names = getOrCreate(byUser, file, () => new Map<string, string>())
    for (const item of match[1].split(',')) {
      const match = /^([a-zA-Z_]\w*)(?:\s+as\s+([a-zA-Z_]\w*))?$/.exec(item.trim())
      if (match) names.set(match[1], match[2] ?? match[1])
    }
  }
  return bindings
}

function sameBinding (bindings: UserBindings, test: string, target: string, sources: string[]) {
  const names = bindings.get(test)
  return names && sources.some(source => source !== target && owner(source) === owner(target) &&
    [...(bindings.get(source)?.keys() ?? [])].some(name => names.has(name)))
}

// A test can exercise the same helper without importing the changed module.
// Require an actual call on each side and a unique suite per exported name.
function sharedCalls (bindings: NamedImports, targets: Set<string>, direct: ReadonlySet<string>, grep: Grep) {
  const matches = new Set<string>()
  const pairs = []
  for (const [helper, users] of bindings) {
    if (targets.has(helper) || users.size > 8) continue
    for (const [source, names] of users) {
      if (!targets.has(source) || owner(source) !== owner(helper)) continue
      for (const [name, local] of names) {
        if (name.length < 5) continue
        const tests = [...users].filter(([path, imports]) =>
          testFile.test(path) && owner(path) === owner(helper) && imports.has(name))
        if (tests.length === 1) {
          const [[test, imports]] = tests
          if (direct.has(source) && imports.size < 2) continue
          const alias = imports.get(name)
          if (alias) pairs.push({ source, local, test, alias, imports })
        }
      }
    }
  }
  if (!pairs.length || pairs.length > 16) return matches
  const files = new Set(pairs.flatMap(row => [row.source, row.test]))
  const identifiers = new Set(pairs.flatMap(row => [row.local, ...row.imports.values()]))
  if (identifiers.size > 32) return matches
  const lines = grep([...files], '-F', ...[...identifiers].flatMap(name => ['-e', name]))
  const calls = new Set<string>()
  for (const [file, code] of grepRecords(lines)) {
    if (/^\s*[/*]/.test(code)) continue
    for (const match of code.matchAll(/(?<![.\w$])(\w+)\s*\(/g)) {
      if (!/\bfunction\s+$/.test(code.slice(0, match.index))) calls.add(file + '\0' + match[1])
    }
  }
  for (const { source, local, test, alias, imports } of pairs) {
    const called = (name: string) => calls.has(test + '\0' + name)
    if (!calls.has(source + '\0' + local) || !called(alias)) continue
    // A direct importer already covers the module. Add a helper suite
    // only when it exercises a second export of that same dependency.
    if (direct.has(source) && ![...imports.values()].some(name => name !== alias && called(name))) continue
    matches.add(test)
  }
  return matches.size <= 2 ? matches : new Set<string>()
}

// A producer and a policy test may import different members of the same
// helper. Require a suite named after the tested export and an explicit
// case for a camel-case option initialized by the producer.
function sharedOptionTest (source: string, bindings: NamedImports, grep: Grep) {
  const candidates = new Map<string, string>()
  for (const [helper, users] of bindings) {
    if (!users.has(source) || owner(helper) !== owner(source) || users.size > 8) continue
    for (const [test, imports] of users) {
      if (!testFile.test(test) || owner(test) !== owner(source)) continue
      const name = posix.parse(test).name.replace(/(?:\.spec|[.-]test)$/, '')
      const alias = imports.get(name)
      if (alias) candidates.set(test, alias)
    }
  }
  if (!candidates.size || candidates.size > 8) return
  const options = new Set<string>()
  const titles = new Map<string, string | undefined>()
  const checked = new Map<string, Set<string>>()
  const lines = grep([source, ...candidates.keys()], '-E', '-e', '^[[:space:]]*(const[[:space:]]|(it|test|expect)[[:space:]]*[(])')
  for (const [file, code] of grepRecords(lines)) {
    if (file === source) {
      const option = /^\s*const\s+([a-z]\w{3,79})\s*(?::[^=]+)?=\s*[\w.]+\./.exec(code)?.[1]
      if (option && /[A-Z]/.test(option)) options.add(option)
    } else if (candidates.has(file)) {
      const title = /^\s*(?:it|test)\s*\(\s*['"](\w+)\b/.exec(code)?.[1]
      if (/^\s*(?:it|test)\s*\(/.test(code)) titles.set(file, title)
      const call = /^\s*expect\s*\(\s*(\w+)\s*\(/.exec(code)?.[1]
      const current = titles.get(file)
      if (call !== candidates.get(file) || !current) continue
      getOrCreate(checked, file, () => new Set<string>()).add(current)
    }
  }
  const matches = [...checked].filter(([, names]) => [...options].some(option => names.has(option)))
  if (matches.length === 1) return matches[0][0]
}

// A module may notify a class through a static method while its tests
// construct instances through the public entry or an already built bundle.
function constructorTests (source: string, bindings: NamedImports, tracked: ReadonlySet<string>, grep: Grep) {
  const classes = new Map<string, string>()
  for (const [file, users] of bindings) {
    if (owner(file) !== owner(source)) continue
    for (const [name, local] of users.get(source) ?? []) {
      if (/^[A-Z]\w{4,79}$/.test(name)) classes.set(local, name)
    }
  }
  if (!classes.size || classes.size > 16) return []
  const used = new Set<string>()
  const methods = new Set<string>()
  const calls = grep([source], '-F', '-e', 'public ', ...[...classes.keys()].flatMap(alias => ['-e', alias + '.']))
  for (const [, code] of grepRecords(calls)) {
    if (/^\s*[/*]/.test(code)) continue
    const method = /^\s*public\s+(?:async\s+)?(\w{5,79})(?:<[^>]+>)?\s*\(/.exec(code)?.[1]
    if (method && method !== 'constructor') methods.add(method)
    for (const [, alias] of code.matchAll(/(?<![.\w$])(\w+)\.\w+\s*\(/g)) {
      const name = classes.get(alias)
      if (name) used.add(name)
    }
  }
  if (!used.size || !methods.size || methods.size > 32) return []
  const tests = [...tracked].filter(file => owner(file) === owner(source) && testFile.test(file))
  const titles = new Map<string, string>()
  const instances = new Set<string>()
  const clients = new Set<string>()
  const terms = [...used, ...[...methods].map(name => '.' + name)]
  const lines = grep(tests, '-F', ...terms.flatMap(name => ['-e', name]))
  for (const [file, code] of grepRecords(lines)) {
    if (/^\s*[/*]/.test(code)) continue
    const title = /^describe\s*\(\s*['"](\w+)['"]\s*,/.exec(code)?.[1]
    if (title && used.has(title)) titles.set(file, title)
    for (const [, method] of code.matchAll(/\.(\w+)\s*\(/g)) {
      if (methods.has(method)) clients.add(file)
    }
    for (const [, name] of code.matchAll(/\bnew\s+(\w+)\s*\(/g)) instances.add(file + '\0' + name)
  }
  const matches = [...titles].filter(([file, name]) => clients.has(file) && instances.has(file + '\0' + name))
  return matches.length === 1 ? [matches[0][0]] : []
}

// Follow relative paths through at most two small, same-package modules.
// Shared entry points connect large numbers of otherwise unrelated tests.
export function dependencyEvidence (lines: string, sources: string[], tracked: ReadonlySet<string>, grep: Grep) {
  const results: TestPaths = new Map()
  const shared = new Set<string>()
  const titled = new Set<string>()
  const members = new Set<string>()
  const named = new Set<string>()
  const busy: TitleCandidates = new Map()
  const targets = new Set(sources)
  const packages = new Set(sources.map(owner).filter(Boolean))
  if (!lines || !packages.size) return { paths: results, shared, titled, members, named, constructors: [], helperTests: () => new Set<string>(), optionTest: () => undefined }
  const modules = [...tracked].filter(path => packages.has(owner(path)) &&
    /\.[cm]?[jt]sx?$/.test(path) && !path.endsWith('.d.ts') && !testFile.test(path))
  const runtime = (lines: string) => lines.split('\n').filter(line => runtimeLine(splitLine(line)[1])).join('\n')
  const edges = directImports(runtime(lines), modules)
  const compiled = compiledEntries(lines, modules, edges)
  const { routes: initial, clients } = directClients(edges, targets)
  let routes = initial
  // Check whether a test and another input import the same name from a busy module.
  const sourceLines = runtime(grep(sources, '-E', '-e', importPattern))
  const dependencies = directImports(sourceLines, modules)
  const names: NamedImports = sourceLines ? namedImports(lines + '\n' + sourceLines, new Map([...edges, ...dependencies])) : new Map()
  const constructors = sources.length === 1 ? constructorTests(sources[0], names, tracked, grep) : []
  const helperTests = (direct: ReadonlySet<string>) => sharedCalls(names, targets, direct, grep)
  indexEvidence(dependencies, targets, edges, busy, members, results)
  matchDependencyNames(clients, dependencies, named, names)
  const loaded = new Set<string>()
  for (let depth = 1; depth <= 2 && routes.length; depth++) {
    const users = new Map<string, Set<string>>()
    for (const { test, path } of routes) {
      const file = path.at(-1)
      if (file) getOrCreate(users, file, () => new Set<string>()).add(test)
    }
    const pending = [...users].filter(([file, tests]) => !loaded.has(file) && tests.size <= 4)
      .slice(0, 128 - loaded.size).map(([file]) => file)
    if (pending.length) {
      const content = runtime(grep(pending, '-E', '-e', importPattern, '-e', '^export[[:space:]]'))
      const exports = new Map<string, number>()
      for (const [path, code] of grepRecords(content)) {
        if (!code.startsWith('export ')) continue
        exports.set(path, (exports.get(path) ?? 0) + 1)
      }
      const more = directImports(content, modules)
      for (const file of pending) {
        loaded.add(file)
        const imports = more.get(file)
        if (!imports) continue
        const narrow = imports.size <= 6 && (exports.get(file) ?? 0) <= 6
        if (narrow) edges.set(file, imports)
        if (depth === 1 && (!narrow || compiled.has(file))) {
          for (const dep of imports) {
            if (!targets.has(dep) || owner(dep) !== owner(file)) continue
            const bindings = names.get(file)
            for (const test of users.get(file) ?? []) {
              if (!bindings || !sameBinding(bindings, test, dep, sources)) {
                titleCandidate(busy, test, file, dep)
                continue
              }
              getOrCreate(results, test, () => []).push([file, dep])
              shared.add(test)
            }
          }
        }
      }
    }
    const next = []
    for (const { test, path } of routes) {
      const file = path.at(-1)
      if (!file || (users.get(file)?.size ?? 0) > 4 || compiled.get(file)?.has(test)) continue
      for (const dep of edges.get(file) ?? []) {
        if (path.includes(dep) || owner(dep) !== owner(test)) continue
        if (!targets.has(dep)) {
          if (depth < 2) next.push({ test, path: [...path, dep] })
          continue
        }
        if (edges.get(test)?.has(dep)) continue
        const paths = getOrCreate(results, test, () => [])
        if (!paths.some(route => route.at(-1) === dep)) paths.push([...path, dep])
      }
    }
    routes = next
  }
  matchCaseTitles(busy, grep, results, titled)
  const optionTest = () => sources.length === 1 ? sharedOptionTest(sources[0], names, grep) : undefined
  return { paths: results, shared, titled, members, named, constructors, helperTests, optionTest }
}

// A repeated combination involving another production file may only describe
// that other file. Keep the raw co-change baseline intact for comparison.
export function independentFixes (history: HistoricalTest[], patches: string, files: string[]) {
  const inputs = new Set(files)
  const queried = files.filter(path => !testFile.test(path))
  const groups = new Map<string, string>()
  const paired = new Set<string>()
  for (const block of patches.split('\0\0')) {
    const [id, ...paths] = block.replace(/^\0/, '').split('\0')
    const changed = paths.map(path => path.replace(/^\n/, ''))
    const group = sourceGroup(changed, inputs)
    if (group) groups.set(id, group)
    const tests = changed.filter(path => testFile.test(path))
    if (tests.length < 2 || tests.length > 3) continue
    if (!group && queried.some(path => changed.includes(path))) paired.add(id)
    // A small consumer suite may move together when a shared API changes.
    if (group && queried.length >= 2 && queried.every(path => changed.includes(path)) &&
      tests.every(test => owner(test) && owner(test) === owner(tests[0])) &&
      changed.some(path => !inputs.has(path) && owner(path) === owner(tests[0]) && path.includes('/src/') && !testFile.test(path))) paired.add(id)
  }
  return history.map(row => {
    const seen = new Set<string>()
    const revisions = row.revisions.filter(id => {
      const key = groups.get(id) ?? id
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    const result: PriorTest = { ...row, revisions }
    if (revisions.length < row.revisions.length) result.correlated = true
    if (revisions.some(id => paired.has(id))) result.paired = true
    return result
  })
}

function matchCaseTitles (busy: TitleCandidates, grep: Grep, results: TestPaths, titled: Set<string>) {
  // A literal case title can narrow an otherwise broad one-hop import.
  if (!busy.size) return
  const titles = grep([...busy.keys()], '-E', '-e', '^[[:space:]]*(it|test)[[:space:]]*[(]')
  for (const [test, code] of grepRecords(titles)) {
    const title = /^\s*(?:it|test)\s*\(\s*['"]([^'"]+)['"]\s*,/.exec(code)?.[1]
    const candidates = busy.get(test)
    if (!title || !candidates) continue
    for (const token of title.toLowerCase().split(/[^a-z0-9_]+/)) {
      const route = candidates.get(token)
      if (!route || results.get(test)?.includes(route)) continue
      getOrCreate(results, test, () => []).push(route)
      titled.add(test)
    }
  }
}

// Only use a mirrored dist path for a title-confirmed first hop.
function compiledEntries (lines: string, modules: string[], edges: ImportGraph) {
  const compiled = new Map<string, Set<string>>()
  if (lines.includes('/dist/')) {
    for (const [test, routes] of outputImports(lines, modules)) {
      for (const [file] of routes) {
        getOrCreate(compiled, file, () => new Set<string>()).add(test)
        getOrCreate(edges, test, () => new Set<string>()).add(file)
      }
    }
  }
  return compiled
}

function isIndex (file: string) {
  return posix.parse(file).name === 'index'
}

function titleCandidate (busy: TitleCandidates, test: string, file: string, dep: string) {
  const stem = posix.parse(dep).name.toLowerCase()
  if (!/^[a-z]{4,}$/.test(stem) || ['index', 'utils', 'main', 'types', 'helpers', 'components'].includes(stem)) return
  getOrCreate(busy, test, () => new Map<string, string[]>()).set(stem, [file, dep])
}

// A changed index may import both another input and separately tested
// members. For a member test, require the directory and member names as
// well as literal imports of the same module by both the test and index.
function indexEvidence (
  dependencies: ImportGraph, targets: Set<string>, edges: ImportGraph, busy: TitleCandidates, members: Set<string>, results: TestPaths
) {
  for (const [index, imports] of dependencies) {
    if (!isIndex(index) || imports.size > 32) continue
    const titleAllowed = [...edges.values()].filter(files => files.has(index)).length <= 4
    const dir = posix.dirname(index)
    const prefix = posix.basename(dir).toLowerCase() + '-'
    for (const [test, files] of edges) {
      if (owner(index) !== owner(test)) continue
      const name = posix.basename(test).replace(/(?:\.spec|[.-]test)\.[cm]?[jt]sx?$/, '').toLowerCase()
      for (const dep of imports) {
        if (titleAllowed && targets.has(dep) && files.has(index) && index !== dep) titleCandidate(busy, test, index, dep)
        if (!files.has(dep) || posix.dirname(dep) !== dir || !name.startsWith(prefix)) continue
        const member = name.slice(prefix.length)
        const stem = posix.parse(dep).name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()
        if (member.length < 3 || (stem !== member && !stem.startsWith(member + '-'))) continue
        members.add(test)
        getOrCreate(results, test, () => []).push([dep, index])
      }
    }
  }
}

function directClients (edges: ImportGraph, targets: Set<string>) {
  const routes = []
  const clients = new Map<string, string[]>()
  for (const [test, imports] of edges) {
    for (const file of imports) {
      if (owner(file) !== owner(test)) continue
      if (!targets.has(file)) {
        routes.push({ test, path: [file] })
        continue
      }
      getOrCreate(clients, file, () => []).push(test)
    }
  }
  return { routes, clients: [...clients].filter(([, tests]) => tests.length > 1 && tests.length <= 8) }
}

// Several direct importers may exercise different helpers of one module.
// Require a real, same-package dependency, not a word in the source.
function matchDependencyNames (clients: [string, string[]][], dependencies: ImportGraph, named: Set<string>, bindings: NamedImports) {
  for (const [file, tests] of clients) {
    for (const dep of dependencies.get(file) ?? []) {
      const stem = posix.parse(dep).name.toLowerCase()
      if (owner(dep) !== owner(file) || /^(?:index|main|utils|types|helpers)$/.test(stem)) continue
      for (const test of tests) {
        const name = posix.parse(test).name.replace(/(?:\.spec|[.-]test)$/, '').toLowerCase()
        if (name.length < 4) continue
        if (stem !== 'constants' && (name === stem || name + 's' === stem)) named.add(test)
        if (/^constants?$/.test(stem)) {
          const names = bindings.get(dep)?.get(test)
          if (names && [...names.keys()].some(key => key.startsWith(name.toUpperCase() + '_'))) named.add(test)
        }
      }
    }
  }
}
