import { posix } from 'node:path'

import { entryRoute } from './test-entrypoints.ts'
import { getOrCreate, grepRecords, testFile } from './test-files.ts'
import { directImports, owner, runtimeLine } from './test-ranking.ts'
import { loadTypeScript } from './workspace-deps.ts'

import type { CompilerHost, ImportClause, ImportSpecifier, NamespaceImport, Node } from 'typescript'
import type { Grep } from './test-files.ts'
import type { TestRecommendation, WorkspaceLink } from './test-ranking.ts'

type Links = Map<string, WorkspaceLink>
type Lines = Map<string, string[]>
type Helper = { source: string, helper: string, bindings: string[] }
type Target = { source: string } | Helper
type HelperRoute = Helper & { path: string }

// All searches use the caller's index or historical tree. Do not load
// manifests, package exports, test code or the current workspace graph.
function * records (lines: string): Generator<[string, string]> {
  for (const [path, code] of grepRecords(lines)) yield [path, code.trim()]
}

const stem = (path: string) => path.replace(/\.[cm]?[jt]sx?$/, '')
const literals = (values: string[]) => values.flatMap(value => ['-e', value])

function subpaths (sources: string[], tracked: Set<string>, grep: Grep) {
  const names = new Map<string, string>()
  const modules = new Map<string, Target>()
  if (!sources.length) return { modules, names }
  const packages = new Set(sources.map(owner))
  const manifests = [...packages].map(pkg => pkg + 'package.json').filter(path => tracked.has(path))
  for (const [path, code] of records(grep(manifests, '-E', '-e', '^[[:space:]]*"name"[[:space:]]*:'))) {
    const match = /^"name"\s*:\s*"((?:@[\w.-]+\/)?[\w.-]+)"/.exec(code)
    const pkg = owner(path)
    if (match && pkg && !names.has(pkg)) names.set(pkg, match[1])
  }
  function register (file: string, target: Target) {
    const prefix = owner(file)
    if (!prefix) return
    const name = names.get(prefix)
    const path = stem(file.slice((prefix + 'src/').length))
    if (!name || !path || path === 'index') return
    for (const root of ['', 'dist/', 'src/']) {
      const key = name + '/' + root + path
      modules.set(key, target)
      if (key.endsWith('/index')) modules.set(key.slice(0, -6), target)
    }
  }
  // A helper is weaker evidence. Require named imports of two operations
  // from one concrete module, then verify the consumer calls them below.
  const local = [...tracked].filter(path => packages.has(owner(path)) && path.includes('/src/') &&
    /\.[cm]?[jt]sx?$/.test(path) && !path.endsWith('.d.ts') && !testFile.test(path))
  const imports = grep(sources, '-E', '-e', '^[[:space:]]*import[[:space:]]*[{].*from')
  for (const [source, code] of records(imports)) {
    const match = /^import\s*\{([^}]+)\}\s*from\s*['"]\./.exec(code)
    if (!match) continue
    const bindings = [...aliases(match[1]).keys()].filter(name => /^[a-zA-Z_]\w{4,79}$/.test(name))
    if (bindings.length < 2) continue
    const [helper] = directImports(source + '\0' + code, local).get(source) ?? []
    if (!helper || owner(helper) !== owner(source)) continue
    register(helper, { source, helper, bindings })
  }
  for (const source of sources) register(source, { source })
  return { modules, names }
}

// A second route to the same module is redundant. A test that combines
// different changed modules adds coverage beyond either one in isolation.
function recordLink (links: Links, test: string, reason: string, via: string[]) {
  const link = links.get(test)
  if (!link) {
    links.set(test, { reason, via })
    return
  }
  if (link.via.at(-1) === via.at(-1) || link.additional?.some(path => path.at(-1) === via.at(-1))) return
  link.additional ??= []
  link.additional.push(via)
}

// Some runner fixtures load a sibling's built entry directly. Resolve the
// literal path from the test, then follow imports in the source tree only.
function relativeLinks (sources: string[], tests: string[], tracked: Set<string>, grep: Grep, links: Links) {
  const packages = new Set(sources.map(owner))
  const entries = [...tracked].filter(file => packages.has(owner(file)) &&
    /^packages\/[^/]+\/src\/index\.[cm]?[jt]s$/.test(file))
  const platforms = entries.filter(file => /^packages\/taro-platform-[\w-]+\//.test(file))
  const modules = new Map<string, string>()
  for (const path of [...sources, ...platforms]) {
    modules.set(path, path)
    modules.set(path.replace('/src/', '/dist/'), path)
  }
  const prefixes = [...packages].flatMap(pkg => pkg ? ['/src', '/dist'].map(dir => '/' + pkg.split('/')[1] + dir) : [])
  const lines = grep(tests, '-F', ...literals(prefixes))
  const runtime = [...records(lines)].filter(([, code]) => runtimeLine(code) &&
    /^(?:import\b|(?:const|let|var)\b.*=\s*require\s*\(|require\s*\()/.test(code))
  subclassLinks(runtime, entries, sources, tracked, grep, links)
  const imports = directImports(runtime.map(([file, code]) => file + '\0' + code).join('\n'), [...modules.keys()])
  const routes = new Map<string, string[] | undefined>(sources.map(path => [path, [path]]))
  for (const [test, paths] of imports) {
    for (const path of paths) {
      const source = modules.get(path)
      if (!source || owner(test) === owner(source)) continue
      if (!routes.has(source)) routes.set(source, entryRoute(source, sources, tracked, grep))
      const via = routes.get(source)
      if (via) recordLink(links, test, via.length === 1 ? 'workspace-relative' : 'workspace-entry', via)
    }
  }
}

// Resolve a named class through the package index and optionally one
// directory index. Only follow exports that preserve the original name.
function forwardsClass (file: string, target: string, name: string, lines: Lines) {
  let imported = false
  let exported = false
  for (const code of lines.get(file) ?? []) {
    const match = /^(import|export)\s*(\*|\{([^}]+)\})\s*(from\s*['"]\.[^'"]+['"])?\s*;?$/.exec(code)
    if (!match || (match[2] !== '*' && aliases(match[3]).get(name) !== name)) continue
    if (!match[4]) {
      if (match[1] === 'export' && match[3]) exported = true
    } else if (directImports(file + '\0' + code, [target]).has(file)) {
      if (match[1] === 'export') return true
      if (match[3]) imported = true
    }
  }
  return imported && exported
}

function subclassLinks (runtime: [string, string][], entries: string[], sources: string[], tracked: Set<string>, grep: Grep, links: Links) {
  const clients = []
  for (const [test, code] of runtime) {
    const match = /^import\s*\{([^}]+)\}\s*from\s*['"]\.\.?\//.exec(code)
    if (!match) continue
    const [entry] = directImports(test + '\0' + code, entries).get(test) ?? []
    if (entry && owner(entry) !== owner(test)) clients.push({ test, entry, names: aliases(match[1]) })
  }
  if (!clients.length) return
  const packages = new Set(clients.map(client => owner(client.entry)))
  const targets = sources.filter(path => packages.has(owner(path)))
  const dirs = new Set(targets.map(posix.dirname))
  const indexes = [...tracked].filter(path => /\/index\.[cm]?[jt]s$/.test(path) && dirs.has(posix.dirname(path)))
  const lines: Lines = new Map()
  const files = [...new Set([...clients.flatMap(({ test, entry }) => [test, entry]), ...targets, ...indexes])]
  for (const [file, code] of records(grep(files, '-E', '-e', '^(import|export)|class[[:space:]]'))) {
    getOrCreate(lines, file, () => []).push(code)
  }
  for (const source of targets) {
    for (const code of lines.get(source) ?? []) {
      const name = /^export\s+(?:abstract\s+)?class\s+(\w+)/.exec(code)?.[1]
      if (!name) continue
      for (const { test, entry, names } of clients) {
        if (owner(entry) !== owner(source) || source === entry || !names.has(name)) continue
        if (!lines.get(test)?.some(line => /^class\s+\w+\s+extends\s+(\w+)\b/.exec(line)?.[1] === names.get(name))) continue
        if (forwardsClass(entry, source, name, lines)) {
          recordLink(links, test, 'workspace-subclass', [entry, source])
          continue
        }
        const barrel = indexes.find(file => file !== entry && file !== source && posix.dirname(file) === posix.dirname(source) &&
          forwardsClass(entry, file, name, lines) && forwardsClass(file, source, name, lines))
        if (barrel) recordLink(links, test, 'workspace-subclass', [entry, barrel, source])
      }
    }
  }
}

// A platform may have a different suite name (e.g. tt and bytedance).
// Only consider runner tests with a build call and a literal adapter.
function adapterLinks (sources: string[], tests: string[], grep: Grep, links: Links) {
  const targets = new Map<string, string>()
  for (const path of sources) {
    const match = /^packages\/taro-cli\/src\/presets\/platforms\/([\w-]+)$/.exec(stem(path)) ??
      /^packages\/taro-platform-([\w-]+)\/src\/(?:index|program|template)$/.exec(stem(path))
    if (match && !targets.has(match[1])) targets.set(match[1], path)
  }
  if (!targets.size) return
  const runners = tests.filter(path => /^packages\/taro-[\w-]+-runner\//.test(path))
  if (!runners.length) return
  const content = grep(runners, '-E', '-e', 'buildAdapter|compile[[:alnum:]_]*[[:space:]]*[(]|withBuildEnvironment[[:space:]]*[(]')
  const builds = new Set<string>()
  const matches = new Map<string, Set<string>>()
  for (const [test, code] of records(content)) {
    if (!runtimeLine(code)) continue
    if (!/^(?:async\s+)?function\b/.test(code) && /\b(?:compile\w*|withBuildEnvironment)\s*\(/.test(code)) builds.add(test)
    const adapter = /\bbuildAdapter\s*:\s*['"]([\w-]+)['"]/.exec(code)?.[1]
    if (adapter && targets.has(adapter)) getOrCreate(matches, adapter, () => new Set<string>()).add(test)
  }
  for (const [adapter, paths] of matches) {
    const candidates = [...paths].filter(path => builds.has(path))
    const named = candidates.filter(path => stem(path).replace(/(?:\.spec|[.-]test)$/, '').endsWith('/' + adapter))
    const best = named.length ? named : candidates
    const target = targets.get(adapter)
    if (target && best.length === 1) recordLink(links, best[0], 'workspace-adapter', [target])
  }
}

function aliases (list: string) {
  const names = new Map<string, string>()
  for (const part of list.split(',')) {
    const match = /^(\w+)(?:\s+as\s+(\w+))?$/.exec(part.trim())
    if (match) names.set(match[1], match[2] ?? match[1])
  }
  return names
}

// Bind only this file from the selected Git tree, including local shadowing.
function callBindings (file: string, code: string, entry?: { member?: string }) {
  const ts = loadTypeScript()
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  const options = { noLib: true, noResolve: true, types: [], allowJs: true }
  const host: CompilerHost = {
    ...ts.createCompilerHost(options),
    getCurrentDirectory: () => '',
    fileExists: path => path === file,
    readFile: () => undefined,
    getSourceFile: path => path === file ? tree : undefined,
    directoryExists: () => true,
    realpath: path => path
  }
  const checker = ts.createProgram([file], options, host).getTypeChecker()
  const bindings: (ImportSpecifier | ImportClause | NamespaceImport)[] = []
  function visit (node: Node) {
    // Inline callbacks are part of the exported call path. Skip standalone
    // nested functions, whose bodies may never run.
    if (entry && ts.isFunctionLike(node) &&
      !(node.parent && ts.isCallExpression(node.parent) &&
        (node.parent.expression === node || node.parent.arguments.some(arg => arg === node)))) return
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && ts.isIdentifier(node.expression)) {
      const binding = checker.getSymbolAtLocation(node.expression)?.declarations?.[0]
      if (binding && (ts.isImportSpecifier(binding) || ts.isImportClause(binding) || ts.isNamespaceImport(binding))) {
        bindings.push(binding)
      }
    }
    ts.forEachChild(node, visit)
  }
  if (entry) {
    for (const node of tree.statements) {
      if (!ts.isFunctionDeclaration(node) || !node.body) continue
      const flags = ts.getCombinedModifierFlags(node)
      if (!(flags & ts.ModifierFlags.Export)) continue
      if (flags & ts.ModifierFlags.Default || node.name?.text === entry.member) visit(node.body)
    }
  } else visit(tree)
  return bindings
}

function importedCalls (file: string, code: string, targets: string[], entry?: { member?: string }) {
  const ts = loadTypeScript()
  const calls = new Map<string, Set<string>>()
  for (const binding of callBindings(file, code, entry)) {
    if (!ts.isImportSpecifier(binding) || binding.isTypeOnly || binding.parent.parent.isTypeOnly) continue
    const ref = binding.parent.parent.parent.moduleSpecifier
    if (!ts.isStringLiteral(ref)) continue
    const [path] = directImports(file + '\0from ' + ref.getText(), targets).get(file) ?? []
    if (!path) continue
    getOrCreate(calls, path, () => new Set<string>()).add((binding.propertyName ?? binding.name).text)
  }
  return calls
}

// Follow one explicit re-export, or a callable entry using a named import.
// Older packages sometimes expose a named function via a CommonJS shim.
function publicNames (entry: string, source: string, tracked: Set<string>, grep: Grep) {
  const shim = owner(entry) + 'index.js'
  const files = tracked.has(shim) ? [entry, shim] : [entry]
  const lines = [...grepRecords(grep(files, '-E', '-e', '^'))]
  const names = new Set<string>()
  let importsSource = false
  const body = lines.filter(([path]) => path === entry).map(([, code]) => code)
  const code = body.join('\n')
  for (const match of code.matchAll(/^(export|import)\s*\{([\w,\s]+)\}\s*from\s*['"](\.[^'"]+)['"]/gm)) {
    if (!directImports(entry + "\0from '" + match[3] + "'", [source]).has(entry)) continue
    if (match[1] === 'import') importsSource = true
    else for (const alias of aliases(match[2]).values()) names.add(alias)
  }
  if (!importsSource) return names
  const wrapper = lines.find(([file, line]) => file === shim && line.startsWith('module.exports'))
  const member = /^module\.exports\s*=\s*require\(['"]\.\/(?:lib|dist)\/(?:src\/)?index(?:\.js)?['"]\)\.(\w+)\s*;?$/.exec(wrapper?.[1] ?? '')?.[1]
  if (importedCalls(entry, code, [source], { member }).has(source)) names.add('default')
  return names
}

function rootCalls (source: string, name: string, lines: string, tracked: Set<string>, grep: Grep, links: Links) {
  const pkg = owner(source)
  const entries = [...tracked].filter(file => owner(file) === pkg && /^packages\/[^/]+\/src\/index\.[cm]?[jt]sx?$/.test(file))
  if (entries.length !== 1 || entries[0] === source) return
  const bindings = new Map<string, Map<string, string>>()
  for (const [test, code] of records(lines)) {
    if (!testFile.test(test) || owner(test) === pkg) continue
    const match = /^import\s+(?:(?:\*\s+as\s+)?(\w+)|\{([^}]+)\})\s+from\s+['"]([^'"]+)['"]/.exec(code)
    if (!match || match[3] !== name) continue
    const imports = getOrCreate(bindings, test, () => new Map<string, string>())
    const locals = match[1] ? [['default', match[1]]] : aliases(match[2])
    for (const [id, local] of locals) imports.set(id, local)
  }
  if (!bindings.size || bindings.size > 32) return
  const names = publicNames(entries[0], source, tracked, grep)
  const clients = new Map<string, Set<string>>()
  for (const [test, imports] of bindings) {
    const locals = [...imports].filter(([id]) => names.has(id)).map(([, alias]) => alias)
    if (locals.length) clients.set(test, new Set(locals))
  }
  if (!clients.size || clients.size > 8) return
  const bodies = new Map<string, string[]>()
  for (const [test, line] of records(grep([...clients.keys()], '-E', '-e', '^'))) {
    getOrCreate(bodies, test, () => []).push(line)
  }
  // Prefer the busiest caller in each consumer, counting only calls to the
  // relevant import from this package.
  const ts = loadTypeScript()
  const counts = new Map<string, number>()
  for (const [test, body] of bodies) {
    const locals = clients.get(test)
    if (!locals) continue
    for (const binding of callBindings(test, body.join('\n'))) {
      const clause = ts.isImportSpecifier(binding) ? binding.parent.parent
        : ts.isNamespaceImport(binding) ? binding.parent : binding
      const ref = clause.parent.moduleSpecifier
      if (clause.isTypeOnly || !ts.isStringLiteral(ref) || ref.text !== name ||
        !binding.name || !locals.has(binding.name.text)) continue
      if (ts.isImportSpecifier(binding) && (binding.isTypeOnly || !names.has((binding.propertyName ?? binding.name).text))) continue
      if (!ts.isImportSpecifier(binding) && !names.has('default')) continue
      counts.set(test, (counts.get(test) ?? 0) + 1)
    }
  }
  const seen = new Set<string | undefined>()
  for (const [test] of [...counts].sort((a, b) => b[1] - a[1])) {
    if (seen.has(owner(test))) continue
    seen.add(owner(test))
    recordLink(links, test, 'workspace-call', [entries[0], source])
  }
}

// Runtime and generated styles must agree on the conversion ratio even
// though the runtime never imports the build-time PostCSS plugin.
export function pxTransformTest (files: string[], tracked: Set<string>, grep: Grep, count: number) {
  const suite = 'packages/postcss-pxtransform/__tests__/index.test.js'
  if (!tracked.has(suite)) return
  const sources = files.filter(path => /^packages\/taro-[\w-]+\/src\//.test(path) && !path.endsWith('.d.ts'))
  if (!sources.length) return
  const lines = grep(sources, '-F', '-e', 'deviceRatio', '-e', 'postcss-pxtransform')
  for (const [, code] of records(lines)) {
    if (!runtimeLine(code)) continue
    const statement = code.split('//', 1)[0]
    if (/\bdeviceRatio\s*\[\s*designWidth\b/.test(statement)) return suite
    if (count <= 2 && /(?:^import\s+.*\bfrom\s*|\brequire\s*\(\s*)['"]postcss-pxtransform['"]/.test(statement)) return suite
  }
}

// Match the import and the exported rule table, not just a rule directory.
function * registeredRules (registry: string, lines: string[], tracked: Set<string>): Generator<[string, string]> {
  const bindings = new Map<string, string>()
  for (const code of lines) {
    const pair = /^['"]([\w-]+)['"]\s*:\s*(\w+)\s*,?$/.exec(code)
    if (pair) bindings.set(pair[1], pair[2])
  }
  for (const code of lines) {
    const match = /^import\s+(\w+)\s+from\s+['"]\.\/([\w-]+)(?:\/index(?:\.[jt]s)?)?['"]/.exec(code)
    if (!match || bindings.get(match[2]) !== match[1]) continue
    const rule = posix.join(posix.dirname(registry), match[2], posix.basename(registry))
    if (tracked.has(rule)) yield [match[2], rule]
  }
}

function stylelintConfigs (tests: string[], lines: Lines) {
  const configs = []
  for (const test of tests) {
    const config = owner(test) + 'index.js'
    const body = lines.get(test) ?? []
    const settings = lines.get(config)
    if (!settings || !body.some(line => /^extends:\s*['"]\.\/index(?:\.js)?['"]/.test(line)) ||
      !/\bstylelint\s*\.lint\s*\(/.test(body.join(' '))) continue
    const options = settings.join('\n')
    const plugin = /^plugins:\s*\[\s*['"]([^'"]+)['"]\s*\]/m.exec(options)?.[1]
    const enabled = new Set<string>()
    for (const [, key] of options.matchAll(/^['"]([^'"\n]+)['"]:\s*(?:\[\s*)?true\b/gm)) enabled.add(key)
    configs.push({ test, config, plugin, enabled })
  }
  return configs
}

// Stylelint loads the plugin by name and dispatches through its rule
// registry. Neither the config tests nor testRule import that registry.
function stylelintLinks (files: string[], tracked: Set<string>, grep: Grep, names: Map<string, string>, links: Links) {
  const changed = new Set(files.filter(file => /^packages\/stylelint-[\w-]+\/(?:src\/(?:rules\/(?:[\w-]+\/)?)?)?index\.[jt]s$/.test(file)))
  if (!changed.size) return
  const packages = new Set([...changed].map(owner))
  const inputs = [...tracked].filter(file => (packages.has(owner(file)) || file.startsWith('packages/stylelint-config-')) &&
    (testFile.test(file) || /^packages\/[^/]+\/(?:src\/(?:rules\/)?)?index\.[jt]s$/.test(file)))
  const lines: Lines = new Map()
  const pattern = "import|stylelint|testRule|createPlugin|extends:|[.]lint|plugins:|['\"].*:|^[[:space:]]*true"
  for (const [file, code] of records(grep(inputs, '-E', '-e', pattern))) {
    if (!runtimeLine(code)) continue
    getOrCreate(lines, file, () => []).push(code)
  }
  const tests = inputs.filter(file => testFile.test(file))
  const configs = stylelintConfigs(tests, lines)
  for (const { test, config } of configs) {
    if (changed.has(config)) recordLink(links, test, 'workspace-stylelint', [config])
  }
  for (const pkg of packages) {
    if (!pkg) continue
    const entry = inputs.find(file => stem(file) === pkg + 'src/index')
    const registry = inputs.find(file => stem(file) === pkg + 'src/rules/index')
    if (!entry || !registry) continue
    const body = lines.get(entry) ?? []
    if (!body.some(line => /\bcreatePlugin\(/.test(line)) ||
      !body.some(line => /^import /.test(line) && directImports(entry + '\0' + line, [registry]).has(entry))) continue

    const rules = new Map(registeredRules(registry, lines.get(registry) ?? [], tracked))
    if (changed.has(registry) || changed.has(entry)) {
      for (const test of tests) {
        if (owner(test) !== pkg) continue
        const client = lines.get(test) ?? []
        if (!client.some(code => /^testRule\s*\(/.test(code))) continue
        const binding = client.find(code => aliases(/^import\s*\{([^}]+)\}/.exec(code)?.[1] ?? '').has('ruleName'))
        if (!binding) continue
        const [rule] = directImports(test + '\0' + binding, [...rules.values()]).get(test) ?? []
        if (rule) recordLink(links, test, 'workspace-rule', changed.has(registry) ? [rule, registry] : [rule, registry, entry])
      }
    }
    for (const { test, config, plugin, enabled } of configs) {
      if (!plugin || plugin !== names.get(pkg) || changed.has(config)) continue
      for (const [name, rule] of rules) {
        if (!enabled.has(plugin.replace(/^stylelint-/, '') + '/' + name)) continue
        const route = [config, entry, registry, rule]
        const target = route.findIndex(file => changed.has(file))
        if (target !== -1) recordLink(links, test, 'workspace-stylelint', route.slice(0, target + 1))
      }
    }
  }
}

export function workspaceLinks (files: string[], tracked: Set<string>, grep: Grep) {
  const links: Links = new Map()
  const sources = files.filter(path => /^packages\/[^/]+\/src\/[\w./-]+\.[cm]?[jt]sx?$/.test(path) && !path.endsWith('.d.ts'))
  const { modules, names } = subpaths(sources, tracked, grep)
  stylelintLinks(files, tracked, grep, names, links)
  if (!sources.length) return links
  const candidates = [...tracked].filter(path => testFile.test(path) && !path.endsWith('.rs'))
  relativeLinks(sources, candidates, tracked, grep, links)
  adapterLinks(sources, candidates, grep, links)
  if (!modules.size) return links
  const wrappers = new Map<string, Set<Target>>()
  const manifests = [...tracked].filter(path => /^packages\/[^/]+\/package\.json$/.test(path))
  const packages = new Set(names.values())
  const dependencies = grep(manifests, '-F', ...literals([...packages].map(name => '"' + name + '"')))
  const consumers = new Set<string>()
  for (const [path, code] of records(dependencies)) {
    const dependency = /^"([^"]+)"\s*:/.exec(code)
    if (dependency && packages.has(dependency[1])) consumers.add(owner(path) + 'src')
  }
  // Only tests can supply a root call. Avoid parsing every consumer of the
  // package when looking for an import of one specific subpath.
  const pkg = sources.length === 1 && owner(sources[0])
  const root = pkg && names.get(pkg)
  if (root) {
    const tests = candidates.filter(path => owner(path) !== owner(sources[0]))
    const imports = grep(tests, '-F', '-e', "from '" + root + "'", '-e', 'from "' + root + '"')
    rootCalls(sources[0], root, imports, tracked, grep, links)
  }
  const refs = [...modules.keys()].flatMap(name => ["'" + name, '"' + name])
  const lines = grep([...candidates, ...consumers], '-F', ...literals(refs))
  for (const [path, code] of records(lines)) {
    if (!runtimeLine(code)) continue
    const match = /\b(?:from|require|import)\s*\(?\s*['"]([^'"]+)['"]/.exec(code)
    // A test can embed imports in quoted compiler fixtures. Do not
    // promote it to a multi-module consumer on that evidence.
    if (!match || /['"`]\s*(?:import|export)\b/.test(code.slice(0, match.index))) continue
    const target = modules.get(stem(match[1]))
    if (!target || owner(path) === owner(target.source)) continue
    if (testFile.test(path) && !('helper' in target)) {
      recordLink(links, path, 'workspace-import', [target.source])
    } else if (/^export\s*(?:\*|\{)/.test(code) && path.includes('/src/') && !testFile.test(path)) {
      getOrCreate(wrappers, path, () => new Set<Target>()).add(target)
    }
  }
  if (!wrappers.size) return links
  const owners = new Set([...wrappers.keys()].map(owner))
  const tests = candidates.filter(path => owners.has(owner(path)))
  const relative = grep(tests, '-E', '-e', "(from|require|import)[[:space:](]*['\"]\\.")
  const runtime = [...records(relative)].filter(([, code]) => runtimeLine(code)).map(([file, code]) => file + '\0' + code)
  const routes = directImports(runtime.join('\n'), [...wrappers.keys()])
  const helpers = new Map<string, HelperRoute[]>()
  for (const [test, paths] of routes) {
    for (const path of paths) {
      for (const target of wrappers.get(path) ?? []) {
        if ('helper' in target) {
          getOrCreate(helpers, test, () => []).push({ path, ...target })
        } else recordLink(links, test, 'workspace-reexport', [path, target.source])
      }
    }
  }
  const clients = [...helpers.keys()].filter(test => !links.has(test))
  for (let i = 0; i < clients.length; i += 16) {
    const bodies: Lines = new Map()
    for (const [test, line] of grepRecords(grep(clients.slice(i, i + 16), '-E', '-e', '^'))) {
      getOrCreate(bodies, test, () => []).push(line)
    }
    for (const [test, body] of bodies) {
      const paths = routes.get(test)
      const targets = helpers.get(test)
      if (!paths || !targets) continue
      const calls = importedCalls(test, body.join('\n'), [...paths])
      for (const { path, bindings, helper, source } of targets) {
        const names = calls.get(path)
        if (!names || bindings.filter(name => names.has(name)).length < 2) continue
        recordLink(links, test, 'workspace-helper', [path, helper, source])
      }
    }
  }
  return links
}

// Distinguish a direct negative assertion from ordinary uses of the same
// public export. Only use a method key when the source is unambiguous.
export function annotateFailures (ranked: TestRecommendation[], grep: Grep) {
  const callers = ranked.filter(row => row.imports.length === 1 && row.references.length)
    .filter((row, _, rows) => rows.some(other => other !== row && row.imports[0] === other.imports[0] &&
      row.references.some(name => other.references.includes(name))))
  const clients = new Map(callers.map(row => [row.path, row]))
  if (clients.size < 2) return
  const lines = grep([...clients.keys()], '-E', '-e', 'expect[[:space:]]*[(].*[.](rejects|toThrow)')
  for (const [path, code] of records(lines)) {
    const row = clients.get(path)
    if (!row || !runtimeLine(code)) continue
    const match = /\bexpect\s*\(\s*(?:\(\s*\)\s*=>\s*)?(\w+)\s*\(.*\)\s*\)\.(?:rejects\b|toThrow\b)/.exec(code)
    if (!match || !row.references.includes(match[1])) continue
    const key = row.imports[0] + '#' + match[1] + ':throws'
    row.calls ??= []
    if (!row.calls.includes(key)) row.calls.push(key)
    if (!row.reasons.includes('error-assertion')) row.reasons.push('error-assertion')
  }
}

function suiteName (file: string) {
  return stem(file.split('/').at(-1) ?? '').replace(/(?:\.spec|[.-]test)$/, '')
}

function localMock (code: string) {
  return /\b(?:jest|vi)\.requireActual\(['"]\.\.?\/[^'"]*\/mock([A-Z]\w*)['"]\)/.exec(code)?.[1].toLowerCase()
}

// In a mixed patch, a test in another package can hide an uncovered setup.
// Require a unique local importer per external dependency. A legacy mock
// name also needs a matching test stem and imported package leaf.
export function setupImports (sources: string[], tests: string[], grep: Grep, ranked: { path: string }[]) {
  const covered = new Set(ranked.map(row => owner(row.path)))
  const setups = sources.filter(file => !covered.has(owner(file)) && /\/(?:(?:jest|vitest)\.)?setup\.[cm]?[jt]s$/.test(file))
  if (!setups.length) return []
  const packages = new Set(setups.map(owner))
  const local = tests.filter(test => packages.has(owner(test)))
  if (!local.length) return []
  const mocks = new Set<string>()
  const legacy = new Set<string>()
  const lines = grep(setups, '-E', '-e', '(jest|vi)[.](doMock|mock|requireActual)')
  for (const [file, code] of records(lines)) {
    if (!runtimeLine(code)) continue
    const ref = /^(?:jest|vi)\.(?:doMock|mock)\(\s*['"]([@\w][\w./-]*)['"]/.exec(code)?.[1]
    if (ref) mocks.add(owner(file) + ref)
    const name = localMock(code)
    if (name) legacy.add(owner(file) + name)
  }
  if (!mocks.size && !legacy.size) return []
  const users = new Map<string, string | null>()
  const imports = grep(local, '-E', '-e', '^[[:space:]]*import[[:space:]]')
  for (const [file, code] of records(imports)) {
    const match = /^import\s+(?!type\b)(?:([^'"]+?)\s+from\s+)?['"]([@\w][\w./-]*)['"]/.exec(code)
    if (!match) continue
    if (!runtimeLine(code)) continue
    const ref = match[2]
    const key = owner(file) + ref
    const name = suiteName(file).toLowerCase()
    if (!mocks.has(key) && !(legacy.has(owner(file) + name) && ref.split('/').at(-1) === name)) continue
    if (!users.has(key)) users.set(key, file)
    else if (users.get(key) !== file) users.set(key, null)
  }
  const hits = new Map<string, number>()
  for (const test of users.values()) {
    if (test) hits.set(test, (hits.get(test) ?? 0) + 1)
  }
  const result = []
  for (const pkg of packages) {
    const candidates = [...hits].filter(([test]) => owner(test) === pkg)
    const best = Math.max(...candidates.map(([, count]) => count))
    const matches = candidates.filter(([, count]) => count === best).map(([test]) => test)
    if (matches.length <= 2) result.push(...matches)
  }
  return result
}

// Only used with no candidates or one same-name test. Ambiguous names
// and repeated suite titles cannot identify a specific test file.
export function coldEvidence (sources: string[], tests: string[], grep: Grep, covered?: string) {
  const result = new Map<string, string>()
  const names = new Set<string>()
  const setups = new Set<string>()
  const unique = new Map<string, { file: string, reason: string } | null>()
  function record (key: string, file: string, reason: string) {
    if (!unique.has(key)) unique.set(key, { file, reason })
    else if (unique.get(key)?.file !== file) unique.set(key, null)
  }
  for (const path of sources) {
    const name = stem(path.split('/').at(-1) ?? '').toLowerCase()
    if (name === 'setup') setups.add(path)
    else if (/^[a-z][\w-]{3,}$/.test(name) && !['index', 'main', 'utils', 'types'].includes(name)) {
      names.add(owner(path) + name)
    }
  }
  const suites = new Set(names.size ? tests : [])
  if (covered !== undefined) suites.delete(covered)
  const paths = [...setups, ...suites]
  if (!paths.length) return result
  const lines = grep(paths, '-E', '-e', 'describe[[:space:]]*[(]|requireActual[[:space:]]*[(]')
  const mocks = new Set<string>()
  for (const [file, code] of records(lines)) {
    if (setups.has(file)) {
      const mock = localMock(code)
      if (mock && runtimeLine(code)) mocks.add(owner(file) + mock)
    } else if (suites.has(file)) {
      const title = /^describe\s*\(\s*['"]([\w-]+)['"]\s*,/.exec(code)
      const key = title && owner(file) + title[1].toLowerCase()
      if (key && names.has(key)) record(key, file, 'suite-title')
    }
  }
  for (const path of tests) {
    const key = owner(path) + suiteName(path).toLowerCase()
    if (mocks.has(key)) record(key, path, 'setup-mock')
  }
  for (const match of unique.values()) {
    if (match) result.set(match.file, match.reason)
  }
  return result
}

// A public method may be constructed by getFooBar in one implementation
// and defined as fooBar in another. Require a named suite and a call in it.
export function apiTests (sources: string[], tests: string[], grep: Grep, ranked: { reasons: string[] }[] = []) {
  // A broad patch can fill the list with unrelated suites. Give an actual
  // caller a remaining slot when co-change is the only evidence.
  if (ranked.length > 1 && (ranked.length >= 5 ||
    !ranked.every(row => row.reasons.length === 1 && row.reasons[0] === 'prior-fix'))) return []
  const suites = new Map<string, string | null>()
  for (const path of tests) {
    const name = suiteName(path)
    if (!/^[a-z][a-z0-9]+[A-Z]\w{2,59}$/.test(name)) continue
    const key = owner(path) + name
    suites.set(key, suites.has(key) ? null : path)
  }
  if (!suites.size) return []
  const candidates = new Map<string, string>()
  const lines = grep(sources, '-E', '-e', '^(export[[:space:]]+)?(async[[:space:]]+)?(function|const)[[:space:]]')
  for (const [path, code] of records(lines)) {
    const match = /^(?:export\s+)?(?:(?:async\s+)?function\s+(\w+)\s*\(|const\s+(\w+)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>))/.exec(code)
    if (!match) continue
    const id = match[1] ?? match[2]
    const names = [id]
    if (/^get[A-Z]/.test(id)) names.push(id[3].toLowerCase() + id.slice(4))
    for (const name of names) {
      const test = suites.get(owner(path) + name)
      if (test) candidates.set(test, name)
    }
  }
  if (!candidates.size || candidates.size > 4) return []
  const matches = new Set<string>()
  const calls = grep([...candidates.keys()], '-F', ...literals([...candidates.values()].map(name => '.' + name)))
  for (const [path, code] of records(calls)) {
    const name = candidates.get(path)
    if (!name || !runtimeLine(code)) continue
    for (const [, call] of code.matchAll(/\.(\w+)\s*\(/g)) {
      if (call === name) matches.add(path)
    }
  }
  return [...matches]
}
