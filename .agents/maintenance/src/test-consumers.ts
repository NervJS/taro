import { posix } from 'node:path'

import { getOrCreate, grepRecords, testFile } from './test-files.ts'
import { directImports, owner } from './test-ranking.ts'

import type { Grep } from './test-files.ts'
import type { TestRecommendation, WorkspaceLink } from './test-ranking.ts'

type Bindings = { namespaces: Set<string>, named: Map<string, string> }
type Consumer = { file: string, factory: boolean, handler?: boolean }

function * records (lines: string): Generator<[string, string]> {
  for (const [path, content] of grepRecords(lines)) {
    const code = content.trim()
    if (code && !/^(?:[/]|[*]|(?:import|export)\s+type\b)/.test(code)) yield [path, code]
  }
}

// Compiled paths are hints. Never require a built file on disk or use
// these in place of a direct source import when fitting a time budget.
export function outputImports (lines: string, sources: string[]) {
  const outputs = new Map<string, string>()
  for (const file of sources) {
    if (!/^packages\/[^/]+\/src\//.test(file) || file.endsWith('.d.ts')) continue
    outputs.set(file.replace('/src/', '/dist/'), file)
  }
  const paths = new Map<string, string[][]>()
  if (!outputs.size || !lines.includes('/dist')) return paths
  const runtime = [...records(lines)].map(([file, code]) => file + '\0' + code).join('\n')
  for (const [test, imports] of directImports(runtime, [...outputs.keys()])) {
    const local: string[][] = []
    for (const file of imports) {
      const source = outputs.get(file)
      if (source && owner(test) === owner(file)) local.push([source])
    }
    if (local.length) paths.set(test, local)
  }
  return paths
}

function publicImports (pkg: string, root: string, tests: string[], tracked: ReadonlySet<string>, grep: Grep) {
  const bindings = new Map<string, Bindings>()
  const imports = grep(tests, '-E', '-e', '^[[:space:]]*import[[:space:]]+[*{]')
  if (!imports) return bindings
  const manifest = grep([pkg + 'package.json'], '-E', '-e', '^[[:space:]]*"name"[[:space:]]*:')
  const name = /\0\s*"name"\s*:\s*"([^"]+)"/.exec(manifest)?.[1]
  const entries = [...tracked].filter(file => /\/index\.[cm]?[jt]sx?$/.test(file) &&
    [pkg + 'src', root].includes(posix.dirname(file)))
  for (const [test, code] of records(imports)) {
    const match = /^import\s+(?:\*\s+as\s+(\w+)|\{([^}]+)\})\s+from\s+['"]([^'"]+)['"]/.exec(code)
    if (!match || owner(test) !== pkg) continue
    const [, alias, members, ref] = match
    if (ref !== name && !directImports(test + '\0' + code, entries).has(test)) continue
    const { namespaces, named } = getOrCreate(bindings, test, (): Bindings => ({ namespaces: new Set(), named: new Map() }))
    if (alias) namespaces.add(alias)
    else {
      for (const member of members.split(',')) {
        const binding = /^(\w+)(?:\s+as\s+(\w+))?$/.exec(member.trim())
        if (binding) named.set(binding[2] ?? binding[1], binding[1])
      }
    }
  }
  return bindings
}

// A factory comes from the changed module itself. Other calls only imply
// that the module defining the called function depends on the change.
function consumerExports (source: string, root: string, grep: Grep) {
  const exported = new Map<string, Consumer | null>()
  const stem = posix.parse(source).name
  const dir = stem === 'index' ? posix.basename(posix.dirname(source)) : stem
  const references = grep([root], '-F', '-e', '/' + dir + "'", '-e', '/' + dir + '"', '-e', '/' + dir + '/index')
  const runtime = [...records(references)].filter(([file, code]) =>
    file !== source && !testFile.test(file) && /\.[cm]?[jt]sx?$/.test(file) && /^import\s/.test(code))
  const clients = new Map<string, Set<string>>()
  for (const [file, code] of runtime) {
    if (!directImports(file + '\0' + code, [source]).has(file)) continue
    const names = getOrCreate(clients, file, () => new Set())
    const members = /^import\s*\{([^}]+)\}/.exec(code)?.[1]
    for (const member of members?.split(',') ?? []) names.add(member.trim())
  }
  if (!clients.size || clients.size > 128) return exported
  const declarations = grep([...clients.keys()], '-E', '-e', '^export[[:space:]]', '-e', 'new[[:space:]]+[a-zA-Z0-9_]+[(<]')
  const handlers = new Map<string, Set<string>>()
  for (const [file, code] of records(declarations)) {
    const imports = clients.get(file)
    if (!imports) continue
    const handler = /\bnew\s+(\w+)(?:<[\w.]+>)?\(\s*\{\s*name:\s*['"](\w+)['"]/.exec(code)
    if (handler && imports.has(handler[1])) {
      getOrCreate(handlers, file, () => new Set()).add(handler[2])
    }
    const declaration = /^export\s+(?:async\s+)?(?:const|function)\s+(\w+)/.exec(code)
    const list = /^export\s*\{([^}]+)\}\s*;?$/.exec(code)
    for (const id of declaration ? [declaration[1]] : list?.[1].split(',').map(s => s.trim()) ?? []) {
      if (!/^[a-zA-Z_]\w{4,79}$/.test(id)) continue
      const factory = /^export\s+const\s+\w+\s*=\s*(\w+)\s*\(/.exec(code)?.[1]
      if (!exported.has(id)) exported.set(id, { file, factory: factory !== undefined && imports.has(factory) })
      else if (exported.get(id)?.file !== file) exported.set(id, null)
    }
  }
  for (const [name, target] of exported) {
    if (target && handlers.get(target.file)?.has(name)) target.handler = true
  }
  return exported
}

// A sibling constructed at module scope runs even if the test calls a
// different export. Only accept a literal default import and an unindented
// initialization in a single adjacent index.
function initializedEntry (source: string, tracked: ReadonlySet<string>, grep: Grep) {
  const entries = [...tracked].filter(path => posix.dirname(path) === posix.dirname(source) &&
    /^index\.[cm]?[jt]sx?$/.test(posix.basename(path)))
  if (entries.length !== 1) return
  const lines = grep(entries, '-E', '-e', '^(import|const|let|var)[[:space:]]')
  const names = new Set<string>()
  const instances = new Set<string>()
  for (const line of lines.split('\n')) {
    const code = line.split('\0')[1] ?? ''
    const name = /^import\s+([A-Z]\w*)\s+from\s+['"]\./.exec(code)?.[1]
    if (name && directImports(line, [source]).has(entries[0])) names.add(name)
    const init = /^(?:const|let|var)\s+\w+\s*=\s*new\s+(\w+)\s*\(/.exec(code)
    if (init) instances.add(init[1])
  }
  if ([...names].some(name => instances.has(name))) return entries[0]
}

// A shared validation helper can affect several API implementations. A
// literal failure message identifies which call a callback suite checks.
function callbackChecks (calls: Map<string, Map<string, string>>, source: string, changed: Set<string>, grep: Grep) {
  const result = new Map<string, WorkspaceLink>()
  if (!calls.size || calls.size > 32) return result
  const lines = grep([...calls.keys()], '-E', '-e', ':fail|expect[[:space:]]*[(][[:space:]]*(fail|complete)')
  const assertions = new Map<string, Set<string>>()
  for (const [test, code] of records(lines)) {
    const method = /['"\x60](\w+):fail\b/.exec(code)?.[1]
    const file = method && calls.get(test)?.get(method)
    if (file && (!result.has(test) || changed.has(file))) {
      result.set(test, { via: [file, source], reason: changed.has(file) ? 'callback-case' : 'shared-callback' })
    }
    const callback = /^\s*expect\s*\(\s*(fail|complete)\b/.exec(code)?.[1]
    if (!callback) continue
    getOrCreate(assertions, test, () => new Set()).add(callback)
  }
  for (const test of result.keys()) {
    if (assertions.get(test)?.size !== 2) result.delete(test)
  }
  return result
}

// Tests often call a public API via a namespace or named import. For a shared index file,
// find sibling implementations that import it and export a called name.
// The relationship is at module level, without claiming a call graph.
export function consumerCalls (source: string, tests: string[], tracked: ReadonlySet<string>, grep: Grep, companions: string[] = []) {
  const matches = new Map<string, WorkspaceLink>()
  if (!/^packages\/[^/]+\/src\/.+\/[^/]+\.[cm]?[jt]sx?$/.test(source)) return matches
  const index = posix.parse(source).name === 'index'
  const init = !index && !companions.length && initializedEntry(source, tracked, grep)
  if (!index && !companions.length && !init) return matches
  const pkg = owner(source)
  if (!pkg) return matches
  const root = init ? posix.dirname(init) : posix.dirname(posix.dirname(source))
  const bindings = publicImports(pkg, root, tests, tracked, grep)
  if (!bindings.size) return matches
  const exported = consumerExports(source, init || root, grep)
  if (!exported.size) return matches
  const changed = new Set<string>()
  for (const target of exported.values()) {
    if (target && (index || target.handler) && companions.includes(target.file)) changed.add(target.file)
  }
  if (companions.length && !changed.size) return matches
  const callbacks = new Map<string, Map<string, string>>()
  const calls = grep([...bindings.keys()], '-E', '-e', '[a-zA-Z_][a-zA-Z0-9_]*[[:space:]]*[(]')
  for (const [test, code] of records(calls)) {
    const binding = bindings.get(test)
    if (!binding) continue
    const { namespaces, named } = binding
    for (const [, alias, local] of code.matchAll(/(?<![.\w])(?:(\w+)\.)?(\w+)\s*\(/g)) {
      const method = alias ? local : named.get(local)
      if (!method) continue
      const target = exported.get(method)
      if (!target || (alias && !namespaces.has(alias))) continue
      if (!index && !init && !target.handler) continue
      if (companions.length && (!index || changed.size > 1 || changed.has(target.file))) {
        getOrCreate(callbacks, test, () => new Map<string, string>()).set(method, target.file)
      }
      if (index && companions.length) continue
      if (matches.has(test) && !target.factory && !target.handler) continue
      const reason = init ? 'module-init' : target.handler ? 'handler-call' : target.factory ? 'factory-call' : 'consumer-call'
      matches.set(test, { via: [target.file, source], reason })
    }
  }
  for (const [test, match] of callbackChecks(callbacks, source, changed, grep)) matches.set(test, match)
  if (init && matches.size > 4) matches.clear()
  return matches
}

// Distinguish actual uses of a component in another suite from mentions
// of its class name. Bound the evidence to simple single-line JSX props.
export function annotateProps (ranked: Pick<TestRecommendation, 'path' | 'references' | 'calls' | 'reasons'>[], grep: Grep) {
  const candidates = new Map(ranked.filter(row => row.references.some(name => /^[A-Z]/.test(name)))
    .map(row => [row.path, row]))
  if (candidates.size < 2) return
  const lines = grep([...candidates.keys()], '-E', '-e', '<[A-Z][a-zA-Z0-9_]+[[:space:]]+[^>]*=')
  for (const [test, code] of records(lines)) {
    const row = candidates.get(test)
    if (!row) continue
    for (const [, name, attributes] of code.matchAll(/<([A-Z]\w+)\s+([^>]+)/g)) {
      if (!row.references.includes(name)) continue
      for (const [, prop] of attributes.matchAll(/(?:^|\s)(\w+)\s*=/g)) {
        if (['ref', 'key', 'className', 'style'].includes(prop)) continue
        const call = owner(test) + name + '#' + prop
        row.calls ??= []
        if (row.calls.includes(call) || row.calls.length >= 16) continue
        row.calls.push(call)
        if (!row.reasons.includes('jsx-prop')) row.reasons.push('jsx-prop')
      }
    }
  }
}
