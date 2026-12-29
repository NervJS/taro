import { posix } from 'node:path'

import { getOrCreate, grepRecords, testFile } from './test-files.ts'
import { loadTypeScript } from './workspace-deps.ts'

import type { CallExpression, Node, Printer } from 'typescript'
import type { Grep } from './test-files.ts'

export type HistoricalTest = { path: string, revisions: string[] }
export type TestRecommendation = HistoricalTest & {
  reasons: string[]
  fixes: number
  imports: string[]
  references: string[]
  via: string[][]
  calls?: string[]
}
export type RankedCheck = Pick<TestRecommendation, 'path' | 'imports' | 'reasons' | 'fixes'> & Partial<TestRecommendation>
export type PriorTest = HistoricalTest & { paired?: boolean, correlated?: boolean }
type SymbolHints = { has (path: string): boolean, get? (path: string): Iterable<string> | undefined }
export type WorkspaceLink = { reason: string, via: string[], additional?: string[][] }
type Usage = { count?: number, calls?: Iterable<string>, usedTask?: boolean }
type ScoredTest = Pick<RankedCheck, 'path' | 'reasons' | 'fixes'> & { score: number, priority: number, namedExport: boolean }
type JointEvidence = { revisions: Set<string>, regression?: boolean, feature?: boolean, integration?: boolean }

export const defaultTestLimit = 5
export const owner = (path: string) => /^(packages|crates)\/[^/]+\//.exec(path)?.[0]
const modulePath = (path: string) => path.replace(/\.(?:[cm]?[jt]sx?|rs)$/, '')
const words = (stem: string) => stem.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('-')
const testName = (path: string) => words(posix.basename(modulePath(path)).replace(/(?:\.spec|[.-]test)$/, ''))
const generic = new Set(['', 'index', 'lib', 'main', 'mod', 'src', 'api', 'utils', 'types', 'helpers', 'components'])

export function packageTests (files: string[], tracked: ReadonlySet<string>) {
  const packages = new Set(files.map(owner).filter(Boolean))
  return [...tracked].filter(path => testFile.test(path) && packages.has(owner(path)))
}

let ts: ReturnType<typeof loadTypeScript>

function runtimeDeclaration (node: Node) {
  if (ts.isImportEqualsDeclaration(node)) return !node.isTypeOnly
  const clause = ts.isImportDeclaration(node) ? node.importClause : ts.isExportDeclaration(node) ? node : undefined
  if (!clause) return true
  if (clause.isTypeOnly) return false
  if (ts.isImportClause(clause) && clause.name) return true
  const bindings = ts.isImportClause(clause) ? clause.namedBindings : clause.exportClause
  if (!bindings || !('elements' in bindings)) return true
  return !bindings.elements.length || bindings.elements.some(item => !item.isTypeOnly)
}

export function runtimeLine (line: string) {
  const code = line.trimStart()
  if (/^[/*]/.test(code)) return false
  if (!/^(?:import|export)\b.*\btype\b/.test(code)) return true
  ts ??= loadTypeScript()
  const [node] = ts.createSourceFile('line.ts', code, ts.ScriptTarget.Latest).statements
  return !node || (!ts.isTypeAliasDeclaration(node) && runtimeDeclaration(node))
}

function moduleCall (node: Node): node is CallExpression {
  return ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === 'require')) && node.arguments.length > 0
}

// Key by the original grep record. Either end of a multiline declaration
// can match a search for bindings or a search for the module path.
function importRecords (file: string, body: string[], printer: Printer) {
  const text = body.join('\n')
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
  const records = new Map<string, string[]>()
  const record = (node: Node) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
    return file + '\0' + body[line].trimEnd()
  }
  for (const node of source.statements) {
    if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier || !runtimeDeclaration(node)) continue
    const raw = node.getText(source)
    const code = /[\r\n]|\/\*/.test(raw)
      ? printer.printNode(ts.EmitHint.Unspecified, node, source).replace(/\s*\r?\n\s*/g, ' ')
      : raw
    for (const key of new Set([record(node), record(node.moduleSpecifier)])) {
      getOrCreate(records, key, () => []).push(file + '\0' + code)
    }
  }
  // Preserve the receiver for bundle-call checks, but only for real calls.
  function visit (node: Node) {
    if (moduleCall(node)) {
      const key = record(node)
      records.set(key, [key])
    }
    ts.forEachChild(node, visit)
  }
  if (/\b(?:import|require)\s*\(/.test(text)) visit(source)
  return records
}

// Even a complete import line can be inside a block comment or a template.
// Resolve hits against the same index or historical tree, never the working tree.
export function completeImports (lines: string, read: (files: string[]) => string, cache = new Map<string, Map<string, string[]>>()) {
  const candidate = /\0(?:\s*import\s*[*{'"]|.*\b(?:from\s*['"]|(?:import|require)\s*\(\s*['"`]))/
  if (!candidate.test(lines)) return lines
  const matches = lines.split('\n')
  const hits = new Map(matches.filter(line => candidate.test(line)).map(line => [line, line.split('\0')[0]]))
  const paths = [...new Set(hits.values())].filter(file => !cache.has(file)).map(file => file.replace(/^[a-f0-9]{40,64}:/, ''))
  ts ??= loadTypeScript()
  const printer = ts.createPrinter({ removeComments: true })
  // Full lines repeat each path, so keep batches small within the Git buffer.
  for (let i = 0; i < paths.length; i += 16) {
    for (const [file, body] of fileLines(read(paths.slice(i, i + 16)))) {
      cache.set(file, importRecords(file, body, printer))
    }
  }
  const emitted = new Set<string>()
  return matches.flatMap(line => {
    const file = hits.get(line)
    if (file === undefined) return line
    const records = cache.get(file)?.get(line.trimEnd()) ?? []
    return records.filter(record => !emitted.has(record) && emitted.add(record))
  }).join('\n')
}

function fileLines (lines: string) {
  const sources = new Map<string, string[]>()
  for (const line of lines.split('\n')) {
    const [file, code] = line.split('\0')
    if (code === undefined) continue
    getOrCreate(sources, file, () => []).push(code)
  }
  return sources
}

// Grep returns individual lines, including the end of a multiline declaration.
// Parse call expressions separately so quoted code and trailing comments are inert.
function moduleRefs (code: string) {
  if (!runtimeLine(code)) return []
  const declaration = /^\s*(?:(?:import|export)\b[^'"`]*?\bfrom\s*|import\s*|\}?\s*from\s*)['"]([^'"]+)['"]/.exec(code)
  if (declaration && /^\s*;?\s*(?:\/\/.*)?$/.test(code.slice(declaration[0].length))) return [declaration[1]]
  if (!declaration && !/\b(?:require|import)\s*\(/.test(code)) return []
  ts ??= loadTypeScript()
  const refs: string[] = []
  function visit (node: Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) && runtimeDeclaration(node)) refs.push(node.moduleSpecifier.text)
    if (moduleCall(node) && ts.isStringLiteral(node.arguments[0])) refs.push(node.arguments[0].text)
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('line.ts', code, ts.ScriptTarget.Latest, true))
  return refs
}

// Resolve literal relative imports against the test's location. Never import test code.
export function directImports (lines: string, files: string[]) {
  const targets = new Map(files.map(file => [modulePath(file), file]))
  const result = new Map<string, Set<string>>()
  for (const line of lines.split('\n')) {
    const end = line.indexOf('\0')
    if (end < 0) continue
    const test = line.slice(0, end).replace(/^[a-f0-9]{40,64}:/, '')
    for (const ref of moduleRefs(line.slice(end + 1))) {
      if (!/^\.{1,2}(?:\/|$)/.test(ref)) continue
      const path = posix.join(posix.dirname(test), ref).replace(/\/$/, '')
      const directory = ref.endsWith('/') || ref === '.' || ref === '..'
      const target = directory ? targets.get(path + '/index') : targets.get(modulePath(path)) ?? targets.get(path + '/index')
      if (!target) continue
      getOrCreate(result, test, () => new Set<string>()).add(target)
    }
  }
  return result
}

// Public APIs are often exercised through a barrel or a compiled bundle.
// Search a bounded set of literal identifiers in the owning package only.
export function exportedNames (lines: string) {
  const names = new Map<string, string[]>()
  for (const [file, declaration] of grepRecords(lines)) {
    const prefix = owner(file)
    const match = /^export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const)\s+([a-zA-Z_]\w{4,79})\b/.exec(declaration)
    if (!prefix || !match) continue
    const list = getOrCreate(names, prefix, () => [])
    if (list.length < 32 && !list.includes(match[1])) list.push(match[1])
  }
  return names
}

// For indirect calls through a public entry point, require both a matching
// test name and distinct method calls. Repeated calls alone are weak evidence.
export function methodTest (declarations: string, local: string[], grep: Grep) {
  const names = new Set<string>()
  for (const line of declarations.split('\n')) {
    const match = /\0\s*public\s+(?:async\s+)?([a-zA-Z_]\w{4,79})\s*\(/.exec(line)
    if (match && match[1] !== 'constructor') names.add(match[1])
    if (names.size === 32) break
  }
  if (names.size < 2) return
  const candidates = new Map<string, Set<string>>()
  for (const path of local) {
    const stem = testName(path)
    if (generic.has(stem) || stem.length < 4) continue
    const methods = [...names].filter(name => words(name).split('-').includes(stem))
    if (methods.length >= 2) candidates.set(path, new Set(methods))
  }
  if (!candidates.size) return
  const calls = new Map<string, Set<string>>()
  const lines = grep([...candidates.keys()], '-F', ...[...names].flatMap(name => ['-e', '.' + name]))
  for (const [path, code] of grepRecords(lines)) {
    for (const [, name] of code.matchAll(/\.(\w+)\s*\(/g)) {
      if (!candidates.get(path)?.has(name)) continue
      getOrCreate(calls, path, () => new Set<string>()).add(name)
    }
  }
  return [...calls].filter(([, methods]) => methods.size >= 2)
    .sort((a, b) => b[1].size - a[1].size)[0]?.[0]
}

function nameSignal (source: string, test: string) {
  const parent = words(posix.basename(posix.dirname(source)))
  const stem = words(posix.basename(modulePath(source)))
  const name = testName(test)
  if (name === 'index' && !generic.has(parent) && parent === words(posix.basename(posix.dirname(test)))) {
    return 'directory-index'
  }
  if (generic.has(name)) return
  if (!generic.has(stem)) {
    if (name === stem) return 'same-name'
    if (name.startsWith(stem + '-') || stem.startsWith(name + '-')) return 'name-prefix'
  }
  if (name === parent) return 'source-directory'
}

// doctor-config can exercise doctor/configSchema through doctor/configValidator.
// Require a resolved edge and whole words on both sides of the import.
function namedWrapper (test: string, [wrapper, source, next]: string[]) {
  if (!source || next || posix.dirname(wrapper) !== posix.dirname(source)) return false
  const dir = words(posix.basename(posix.dirname(source)))
  const name = testName(test)
  if (generic.has(dir) || !name.startsWith(dir + '-')) return false
  const prefix = name.slice(dir.length + 1)
  return prefix.length >= 3 && !generic.has(prefix) &&
    [wrapper, source].every(file => words(posix.basename(modulePath(file))).startsWith(prefix + '-'))
}

// Repeated patches involving an identical group of production sources
// outside the query are not independent evidence for the inputs alone.
export function sourceGroup (paths: string[], inputs: ReadonlySet<string>) {
  const source = paths.filter(path =>
    /^(packages|crates)\/[^/]+\/src\/.*\.(?:[cm]?[jt]sx?|rs)$/.test(path) && !testFile.test(path))
  if (source.some(path => !inputs.has(path))) return JSON.stringify(source.sort())
}

function * testPatches (log: string, sources: ReadonlySet<string>) {
  for (const block of log.split('\0\0')) {
    const [header, ...changes] = block.replace(/^\0/, '').split('\0')
    const match = /^([a-f0-9]{40,64}) (fix|feat|refactor|test)(?:[( :!]|$)/i.exec(header)
    if (!match) continue
    const packages = new Set<string>()
    const tests = new Map<string, string>()
    const paths = []
    for (let i = 0; i + 1 < changes.length; i += 2) {
      const path = changes[i + 1]
      paths.push(path)
      const pkg = sources.has(path) && owner(path)
      if (pkg) packages.add(pkg)
      if (testFile.test(path)) tests.set(path, changes[i].trim())
    }
    if (packages.size && tests.size) yield { packages, tests, paths, type: match[2].toLowerCase(), revision: match[1] }
  }
}

// Select only changes touching inputs in at least two distinct packages.
// Feature/refactor history can establish a connection before the first fix.
export function jointTests (
  log: string, sources: ReadonlySet<string>, tracked: ReadonlySet<string>, history: HistoricalTest[] = [],
  imports: ReadonlyMap<string, ReadonlySet<string>> = new Map()
) {
  const repeated = new Set(history.filter(row => row.revisions.length >= 2).map(row => row.path))
  const evidence = new Map<string, JointEvidence>()
  for (const { packages, tests, paths, type, revision } of testPatches(log, sources)) {
    if (type === 'test') continue
    if (packages.size < 2 || tests.size > 10) continue
    const outside = sourceGroup(paths, sources)
    for (const [path, status] of tests) {
      if (!tracked.has(path)) continue
      const item = getOrCreate(evidence, path, () => ({ revisions: new Set<string>() }))
      item.revisions.add(outside ?? revision)
      if (status !== 'A') continue
      if (type === 'fix') item.regression = true
      // Only carry a new feature test forward if the whole production
      // change is present and the test still imports its named input.
      const pkg = owner(path)
      const direct = imports.get(path)
      if (type === 'feat' && !outside && direct) {
        item.feature ||= paths.some(file => sources.has(file) && owner(file) === pkg &&
          direct.has(file) && ['same-name', 'name-prefix'].includes(nameSignal(file, path) ?? ''))
      }
      if (pkg && packages.has(pkg) && /(?:^|[./_-])(?:e2e|integration)[./_-]/i.test(path)) item.integration = true
    }
  }
  const result = new Map<string, string>()
  for (const [path, item] of evidence) {
    if (item.regression) result.set(path, 'joint-regression')
    else if (item.revisions.size > 1 || repeated.has(path)) result.set(path, 'joint-history')
    else if (item.integration) result.set(path, 'joint-integration')
    else if (item.feature) result.set(path, 'joint-feature')
  }
  return result
}

export function appendHint (ranked: RankedCheck[], path: string, reason: string) {
  if (ranked.length < 10 && !ranked.some(row => row.path === path)) {
    ranked.push({ path, reasons: [reason], fixes: 0, imports: [], revisions: [], references: [], via: [] })
  }
}

// Small non-fix patches can distinguish otherwise interchangeable callers
// or reveal a test in another package. Never count them as prior fixes.
export function retainCompanions (log: string, sources: ReadonlySet<string>, tracked: ReadonlySet<string>, ranked: RankedCheck[]) {
  const callers = new Map(ranked.filter(row => row.reasons.includes('entry-call')).map(row => [row.path, row]))
  // A representative at a smaller limit may be redundant in the full top ten.
  const covered = new Set<RankedCheck>()
  for (let i = 1; callers.size && i <= ranked.length; i++) {
    for (const row of firstPass([...sources], ranked.slice(0, i))) covered.add(row)
  }
  const votes = new Map<RankedCheck, Set<string>>()
  for (const { packages, tests, paths, type, revision } of testPatches(log, sources)) {
    if (type === 'fix' || paths.length > 8 || tests.size > 2) continue
    const group = sourceGroup(paths, sources)
    if (type === 'feat' && (group || tests.size > 1)) continue
    const companions = [...tests.keys()].filter(path => tracked.has(path))
    const newConsumer = (path: string) => {
      const pkg = owner(path)
      return pkg && !packages.has(pkg) && !ranked.some(row => owner(row.path) === pkg)
    }
    if (!callers.size && type !== 'feat' && (!ranked.length || tests.size === 1) &&
      companions.length && companions.every(newConsumer)) {
      for (const path of companions) appendHint(ranked, path, 'companion-test')
      return
    }
    for (const path of companions) {
      const row = callers.get(path)
      if (!row || covered.has(row)) continue
      getOrCreate(votes, row, () => new Set<string>()).add(group ?? revision)
    }
  }
  // Only exchange deferred indirect callers. Preserve prior fixes, direct
  // importers and the representatives for distinct call shapes.
  const best = [...votes].sort((a, b) => b[1].size - a[1].size)[0]?.[0]
  if (!best) return
  const peer = (row: RankedCheck) => !covered.has(row) && row.reasons.includes('entry-call') &&
    row.reasons.every(reason => ['entry-call', 'indirect-import'].includes(reason))
  if (peer(best)) {
    const slot = ranked.findIndex(peer)
    ranked[ranked.indexOf(best)] = ranked[slot]
    ranked[slot] = best
  }
  best.reasons.push('companion-test')
}

const signalWeights: Record<string, number> = {
  'setup-import': 3,
  'named-wrapper': 3,
  'handler-call': 0.5,
  'shared-callback': 0.75,
  'callback-case': 2,
  'assigned-call': 4,
  'case-title': 3,
  'factory-call': 5,
  'consumer-call': 2,
  'compiled-import': 4,
  'method-calls': 2,
  'workspace-import': 8,
  'workspace-rule': 5,
  'workspace-stylelint': 5,
  'workspace-subclass': 8,
  'workspace-call': 5,
  'static-call': 4,
  'workspace-relative': 4,
  'workspace-entry': 3,
  'workspace-adapter': 3,
  'workspace-reexport': 6,
  'workspace-helper': 6.5
}

// Fill only the default window from otherwise interchangeable installer
// clients. Keep the remaining clients in their original relative order.
function prioritizeInstallerCalls (ranked: ScoredTest[], usage: ReadonlyMap<string, Usage>) {
  if (ranked.length <= defaultTestLimit || ranked.some(row => row.reasons.includes('assigned-call'))) return
  const positions = []
  for (const [index, row] of ranked.entries()) {
    if (row.reasons.length === 2 && row.reasons.includes('installed-call') &&
      row.reasons.includes('export-reference')) positions.push(index)
  }
  const slots = positions.filter(i => i < defaultTestLimit).length
  if (!slots || slots === positions.length) return
  const preferred = []
  const rest = []
  for (const i of positions) {
    const client = usage.get(ranked[i].path)
    const operations = new Set([...(client?.calls ?? [])].map(call => call.replace(/Sync$/, '')))
    if (preferred.length < slots && (client?.usedTask || operations.size > 1)) preferred.push(ranked[i])
    else rest.push(ranked[i])
  }
  const ordered = preferred.concat(rest)
  for (const [i, position] of positions.entries()) ranked[position] = ordered[i]
}

// Reserve at most one place for an unrepresented package's feature test.
// Keep stronger direct checks and repeated fixes in the default window.
function prioritizeJointFeature (ranked: ScoredTest[]) {
  if (ranked.length <= defaultTestLimit) return
  const head = ranked.slice(0, defaultTestLimit)
  const owners = new Set(head.map(row => owner(row.path)))
  const candidate = ranked.findIndex(row => row.reasons.includes('joint-feature') && !owners.has(owner(row.path)))
  if (candidate < 0) return
  const slot = head.findLastIndex(row =>
    row.reasons.every(reason => ['direct-import', 'same-name', 'name-prefix'].includes(reason)) ||
    (!owner(row.path) && row.fixes === 1 && row.reasons.includes('workspace-import') && row.reasons.length === 2))
  if (slot < 0) return
  const [feature] = ranked.splice(candidate, 1)
  const [displaced] = ranked.splice(slot, 1)
  ranked.splice(defaultTestLimit - 1, 0, feature, displaced)
}

// A test that names several changed dependencies behind a directly
// imported entry can break an alphabetical tie. Require a unique leader.
function broadestClient (
  imports: ReadonlyMap<string, Iterable<string>>, paths: ReadonlyMap<string, string[][]>, evidence: ReadonlyMap<string, string>
) {
  let best
  let max = 1
  for (const [test, routes] of paths) {
    if (evidence.get(test) !== 'case-title' || !imports.has(test)) continue
    const direct = new Set(imports.get(test))
    const targets = new Set<string>()
    for (const route of routes) {
      if (route.length === 2 && direct.has(route[0])) targets.add(route[1])
    }
    if (targets.size === max) best = undefined
    if (targets.size > max) {
      best = test
      max = targets.size
    }
  }
  return best
}

// Discount broad co-changes while preserving the signal of repeated fixes.
// Direct imports can corroborate the strongest naming clue.
export function rankRecommendations (
  files: string[], local: string[], imports: ReadonlyMap<string, Iterable<string>>, history: PriorTest[],
  symbols: SymbolHints = new Map(), evidence: ReadonlyMap<string, string> = new Map(),
  paths: ReadonlyMap<string, string[][]> = new Map(), links: ReadonlyMap<string, WorkspaceLink> = new Map(),
  usage: ReadonlyMap<string, Usage> = new Map()
): TestRecommendation[] {
  const breadth = new Map<string, number>()
  const prior = new Map<string, PriorTest>()
  for (const item of history) {
    const { path, revisions } = item
    prior.set(path, item)
    for (const id of revisions) breadth.set(id, (breadth.get(id) ?? 0) + 1)
  }
  const sources = files.filter(file => !testFile.test(file))
  const crossPackage = new Set(sources.map(owner).filter(Boolean)).size > 1
  const broadest = crossPackage && broadestClient(imports, paths, evidence)
  const weights: Record<string, number> = { 'same-name': 6, 'name-prefix': 4, 'source-directory': 2, 'directory-index': 3 }
  const ranked: ScoredTest[] = []
  for (const path of new Set([...local, ...prior.keys(), ...evidence.keys(), ...links.keys()])) {
    const reasons = new Set<string>()
    for (const file of sources) {
      if (!owner(file) || owner(file) !== owner(path)) continue
      const signal = nameSignal(file, path)
      if (signal) reasons.add(signal)
    }
    const revisions = prior.get(path)?.revisions ?? []
    const votes = revisions.reduce((sum, id) => sum + 1 / Math.sqrt(breadth.get(id) ?? 1), 0)
    const naming = Math.max(0, ...[...reasons].map(reason => weights[reason]))
    const link = links.get(path)
    const workspace = link?.reason
    if (workspace) reasons.add(workspace)
    if (link?.additional) reasons.add('workspace-combination')
    const signal = evidence.get(path) ?? (paths.get(path)?.some(route => namedWrapper(path, route)) ? 'named-wrapper' : undefined)
    if (signal) reasons.add(signal)
    if (imports.has(path)) reasons.add('direct-import')
    if (symbols.has(path)) reasons.add('export-reference')
    if (paths.has(path)) reasons.add('indirect-import')
    if (prior.get(path)?.paired) reasons.add('paired-tests')
    if (prior.get(path)?.correlated) reasons.add('correlated-history')
    // Count only the strongest structural signal. A symbol mention alone
    // is weaker than a directory match since it can be incidental.
    const extra = signal?.startsWith('joint-') ? 7 : signalWeights[signal ?? ''] ?? 0
    const external = prior.get(path)?.correlated ? 0 : signalWeights[workspace ?? ''] ?? 0
    const structural = Math.max(naming, extra, external, imports.has(path) ? 8 : 0, symbols.has(path) ? 1 : 0)
    // A new, indirect-only candidate must not displace an existing clue.
    const score = structural + revisions.length + 2 * votes || 0.5
    if (revisions.length) reasons.add('prior-fix')
    // Across packages the alphabetical fallback favors the package name.
    // Prefer a matching importer with an export reference on ties only.
    const namedExport = crossPackage && !revisions.length && reasons.has('same-name') && imports.has(path) && symbols.has(path)
    // A consumer of multiple changed modules breaks structural ties
    // ahead of prefix matches, while exact local names still lead.
    const combination = crossPackage && reasons.has('workspace-combination') &&
      (workspace === 'workspace-import' || workspace === 'workspace-subclass')
    const priority = combination ? Math.max(naming, 5) : naming
    if (reasons.size) ranked.push({ path, reasons: [...reasons], score, fixes: revisions.length, priority, namedExport })
  }
  ranked.sort((a, b) => b.score - a.score || b.fixes - a.fixes ||
    b.priority - a.priority || (!a.fixes && (usage.get(b.path)?.count ?? 0) - (usage.get(a.path)?.count ?? 0)) ||
    Number(b.namedExport) - Number(a.namedExport) ||
    Number(b.path === broadest) - Number(a.path === broadest) || a.path.localeCompare(b.path))
  prioritizeInstallerCalls(ranked, usage)
  if (crossPackage) prioritizeJointFeature(ranked)
  return ranked.slice(0, 10).map(({ path, reasons, fixes }) => {
    const link = links.get(path)
    const routes = paths.get(path) ?? []
    return {
      path,
      reasons,
      fixes,
      imports: [...(imports.get(path) ?? [])],
      revisions: prior.get(path)?.revisions ?? [],
      references: [...(symbols.get?.(path) ?? [])],
      via: link ? [link.via, ...(link.additional ?? []), ...routes] : routes
    }
  })
}

const keepReasons = new Set([
  'workspace-rule',
  'setup-import',
  'callback-case', 'shared-callback',
  'named-wrapper', 'static-call', 'module-init', 'method-calls', 'paired-tests', 'shared-binding', 'suite-title', 'setup-mock', 'factory-call', 'case-title', 'handler-call', 'index-member'
])

// Pick representatives only inside the original rank window.
export function firstPass<T extends RankedCheck> (files: string[], ranked: T[], minFiles = 1, pinned = new Set<string>()): T[] {
  if (!ranked.length) return []
  const keep = new Set([ranked[0]])
  const onlyConsumers = ranked.every(row => row.reasons.includes('consumer-call') && !row.imports.length && !row.fixes)
  if (onlyConsumers) {
    // With no stronger evidence, cover each distinct implementation once.
    const seen = new Set<string>()
    for (const row of ranked) {
      const implementation = row.via?.[0]?.[0]
      if (implementation === undefined) continue
      if (!seen.has(implementation)) keep.add(row)
      seen.add(implementation)
    }
  }
  for (const row of ranked) {
    if (row.fixes >= 2 || row.reasons.some(reason => keepReasons.has(reason) || reason.startsWith('joint-'))) keep.add(row)
  }
  // An exported identifier can disambiguate several importers or name
  // matches. Preserve the previous order for ties within each group.
  const prefer = (row: T, prior?: T) => !prior || (!prior.reasons.includes('export-reference') && row.reasons.includes('export-reference'))
  const packages = new Set<string | undefined>()
  for (const file of files) {
    const pkg = owner(file)
    if (testFile.test(file) || !pkg) continue
    packages.add(pkg)
    const named = new Map<string, T>()
    let direct: T | undefined
    for (const row of ranked) {
      if (owner(row.path) !== pkg) continue
      const signal = nameSignal(file, row.path)
      if (signal && prefer(row, named.get(signal))) named.set(signal, row)
      if (row.imports.includes(file) && prefer(row, direct)) direct = row
    }
    if (named.has('same-name') || named.has('name-prefix')) {
      named.delete('source-directory')
      named.delete('directory-index')
    }
    for (const row of named.values()) keep.add(row)
    if (direct) keep.add(direct)
  }
  // A package with only a symbol or history match still needs a first
  // check when another package dominates the ranking.
  for (const row of keep) packages.delete(owner(row.path))
  for (const row of ranked) {
    if (packages.delete(owner(row.path))) keep.add(row)
  }
  retainNamedConsumer(ranked, keep)
  const consumers = new Set<string>()
  for (const row of ranked) {
    const reason = row.reasons.find(reason => reason.startsWith('workspace-'))
    if (!reason || !row.via?.length || row.reasons.includes('correlated-history')) continue
    const pkg = owner(row.path)
    const targets = row.reasons.includes('workspace-combination')
      ? row.via.map(path => path.at(-1)).filter(target => target !== undefined && owner(target) !== pkg).sort()
      : [row.via[0].at(-1)]
    const key = JSON.stringify([pkg, reason === 'workspace-helper', targets])
    if (!consumers.has(key)) keep.add(row)
    consumers.add(key)
  }
  const lead = ranked[0]
  if (lead.reasons.includes('error-assertion')) {
    const ordinary = ranked.find(row => !row.reasons.includes('error-assertion') &&
      row.imports.includes(lead.imports[0]) && row.references?.some(name => lead.references?.includes(name)))
    if (ordinary) keep.add(ordinary)
  }
  retainUsage(files, ranked, keep)
  // When history alone leads, one representative cannot stand in for an
  // unrelated patch. Keep at most one independent second opinion.
  const historicalEntry = lead.fixes && lead.reasons.includes('entry-call') &&
    lead.reasons.every(reason => ['prior-fix', 'entry-call', 'indirect-import'].includes(reason))
  if (historicalEntry || (keep.size === 1 && lead.reasons.every(reason => reason === 'prior-fix'))) {
    const other = ranked.find(row => row !== lead && !row.reasons.includes('correlated-history') &&
      row.revisions?.some(id => !lead.revisions?.includes(id)))
    if (other) keep.add(other)
  }
  retainEntryChecks(ranked, keep)
  retainComplementaryChecks(ranked, keep)
  for (const row of ranked) {
    if (row.reasons.some(reason => ['companion-test', 'dependency-name', 'shared-call', 'api-call', 'px-transform',
      'bundle-call', 'export-case'].includes(reason))) keep.add(row)
  }
  if (minFiles > 1) {
    const selected = new Set([...pinned, ...[...keep].map(row => row.path)])
    for (const row of ranked) {
      if (selected.size >= minFiles) break
      if (selected.has(row.path)) continue
      selected.add(row.path)
      keep.add(row)
    }
  }
  return ranked.filter(row => keep.has(row))
}

// A named integration test exercises the intermediary as well as the
// changed module. Keep one per target, avoiding broad public API hints.
function retainNamedConsumer<T extends RankedCheck> (ranked: T[], keep: Set<T>) {
  const nearest = new Map<string, { row: T, distance: number }>()
  for (const row of ranked) {
    if (row.reasons.includes('consumer-call')) continue
    for (const route of row.via ?? []) {
      const target = route.at(-1)
      if (route.length < 2 || target === undefined || owner(target) !== owner(row.path)) continue
      if (nameSignal(route[0], row.path) !== 'same-name') continue
      const prior = nearest.get(target)
      if (!prior || prior.distance > route.length) nearest.set(target, { row, distance: route.length })
    }
  }
  for (const { row } of nearest.values()) keep.add(row)
}

// Preserve the previous representatives before adding entry checks. A
// heavily shared entry should not fill every remaining slot by default.
function retainEntryChecks<T extends RankedCheck> (ranked: T[], keep: Set<T>) {
  const lead = ranked[0]
  const sparse = keep.size < 3
  if (lead.fixes && lead.reasons.includes('entry-call')) {
    const caller = ranked.find(row => !row.fixes && row.reasons.includes('entry-call'))
    if (caller && (caller.imports.length || sparse)) keep.add(caller)
  }
  if (!sparse && lead.fixes < 2) return
  for (const row of ranked) {
    if (!row.reasons.includes('entry-call') || keep.has(row)) continue
    const name = testName(row.path)
    if (generic.has(name) || name.length < 4) continue
    const fields = (row.calls ?? []).flatMap(call => /#\{([\w,]+)\}$/.exec(call)?.[1].split(',') ?? [])
    if (fields.some(field => words(field) === name || words(field) === name + 's')) {
      keep.add(row)
      break
    }
  }
}

// Distinct return shapes are already covered. Preserve at most one higher
// ranked client exercising several combinations together in the same suite.
function retainComplementaryChecks<T extends RankedCheck> (ranked: T[], keep: Set<T>) {
  const entries = ranked.filter(row => row.reasons.includes('entry-call'))
  const last = entries.findLastIndex(row => keep.has(row))
  const combined = entries.find((row, i) => i < last && !keep.has(row) && row.calls && row.calls.length > 1 &&
    row.calls.every(call => /#\{\w+,/.test(call)))
  if (combined) keep.add(combined)
  if (!ranked[0].fixes) {
    const specialist = entries.find(row => {
      const name = testName(row.path)
      return !keep.has(row) && !generic.has(name) && row.calls?.some(call => call.endsWith('#{' + name + '}'))
    })
    if (specialist) keep.add(specialist)
  }

  // A wrapper that references an export can bypass the compiled module.
  const built = ranked.find(row => !keep.has(row) && row.reasons.includes('compiled-import') &&
    row.references?.length && [...keep].some(other =>
    other.via?.some(route => route.length > 1 && row.via?.some(path => path.at(-1) === route.at(-1))) &&
      other.references?.some(name => row.references?.includes(name))))
  if (built) keep.add(built)
}

function retainUsage<T extends RankedCheck> (files: string[], ranked: T[], keep: Set<T>) {
  // An existing representative need not exercise every public export.
  // Preserve distinct references, but do not promote a lone textual hint.
  const references = new Map<string | undefined, Set<string>>()
  for (const row of ranked) {
    const names = getOrCreate(references, owner(row.path), () => new Set<string>())
    for (const name of row.references ?? []) names.add(name)
  }
  const covered = new Set<string | undefined>()
  const represented = new Set<string>()
  for (const row of [...keep, ...ranked]) {
    const pkg = owner(row.path)
    const names = (row.references ?? []).map(name => pkg + name)
    if ((references.get(pkg)?.size ?? 0) > 1 && names.some(name => !represented.has(name))) keep.add(row)
    if (!keep.has(row)) continue
    for (const name of names) represented.add(name)
    for (const file of row.imports) covered.add(file)
    for (const path of row.via ?? []) covered.add(path.at(-1))
    // A matching filename alone cannot stand in for a dependency path.
    if (row.fixes || row.references?.length) {
      for (const file of files) {
        if (pkg === owner(file) && nameSignal(file, row.path)) covered.add(file)
      }
    }
  }
  // A shared constructor does not imply that tests exercise the same methods.
  const calls = new Set([...keep].flatMap(row => row.calls ?? []))
  const assigned = ranked.some(row => row.reasons.includes('assigned-call'))
  let fallback = [...keep].some(row => row.reasons.includes('installed-call'))
  let entries = 0
  for (const row of ranked) {
    if (!row.calls?.some(call => !calls.has(call))) continue
    // Bound the extra cost of a shared entry or an indirect registration.
    if (row.reasons.includes('entry-call')) {
      const maxExtra = files.length > 1 && !row.imports.length ? 1 : 2
      if (++entries > maxExtra) continue
    }
    if (row.reasons.includes('installed-call') && assigned) {
      if (fallback) continue
      fallback = true
    }
    keep.add(row)
    for (const call of row.calls) calls.add(call)
    for (const file of row.imports) covered.add(file)
    for (const path of row.via ?? []) covered.add(path.at(-1))
  }
  // Fall back to one indirect importer per source without a closer check.
  for (const row of ranked) {
    for (const path of row.via ?? []) {
      if (!covered.has(path.at(-1))) keep.add(row)
      covered.add(path.at(-1))
    }
  }
}
