import { getOrCreate, grepRecords } from './test-files.ts'
import { directImports, owner } from './test-ranking.ts'

import type { Grep } from './test-files.ts'

type Installer = { name: string, argument: string, assigned: Set<string> }
type Receiver = { alias: string, file: string, installer: Installer, tasks: Set<string> }
type InstalledClient = { calls: Set<string>, reason: 'installed-call' | 'assigned-call', usedTask?: boolean }
type EntryClient = { count: number, via: string[], calls: Set<string>, reason: 'entry-call' }

function * records (lines: string): Generator<[string, string]> {
  for (const [path, code] of grepRecords(lines)) {
    if (!/^\s*[/*]/.test(code)) yield [path, code.trim()]
  }
}

// An installer such as api.install(api) can be common to an entire suite.
// Distinguish the methods subsequently exercised on that same receiver.
export function installedCalls (declarations: string, symbols: ReadonlyMap<string, ReadonlySet<string>>, grep: Grep) {
  const clients = new Map<string, InstalledClient>()
  const installers = new Map<string, Installer>()
  for (const [file, code] of records(declarations)) {
    const match = /^export\s+(?:default\s+)?function\s+(\w+)\s*\(\s*(\w+)\s*\)/.exec(code)
    if (match) installers.set(file, { name: match[1], argument: match[2], assigned: new Set() })
  }
  if (!installers.size || symbols.size < 2) return clients
  const tests = [...symbols].filter(([test, names]) => [...installers].some(([file, { name }]) =>
    owner(test) === owner(file) && names.has(name))).map(([test]) => test)
  if (tests.length < 2) return clients
  const assignments = grep([...installers.keys()], '-E', '-e', '[.][a-zA-Z_][a-zA-Z0-9_]*[[:space:]]*=')
  for (const [file, code] of records(assignments)) {
    const match = /^(\w+)\.(\w+)\s*=(?!=)/.exec(code)
    const installer = installers.get(file)
    if (match && installer && match[1] === installer.argument) installer.assigned.add(match[2])
  }
  const calls = grep(tests, '-E', '-e', '[.][a-zA-Z_][a-zA-Z0-9_]*[[:space:]]*[(]')
  const receivers = new Map<string, Receiver>()
  for (const [test, code] of records(calls)) {
    const init = /^(\w+)\.(\w+)\(\s*\1\s*\)/.exec(code)
    if (init) {
      const installer = [...installers].find(([file, item]) => owner(file) === owner(test) && item.name === init[2])
      if (installer) receivers.set(test, { alias: init[1], file: installer[0], installer: installer[1], tasks: new Set() })
      continue
    }
    const receiver = receivers.get(test)
    if (!receiver) continue
    const { alias, file, tasks, installer: { name, assigned } } = receiver
    const task = /^const\s+(\w+)\s*=\s*(?:await\s+)?(\w+)\.(\w+)\s*\(/.exec(code)
    if (task && task[2] === alias && task[3] !== name && tasks.size < 16) tasks.add(task[1])
    for (const [, object, method] of code.matchAll(/(?<![.\w])(\w+)\.(\w+)\s*\(/g)) {
      const existing = clients.get(test)
      if (tasks.has(object) && existing) existing.usedTask = true
      if (object !== alias || method === name) continue
      const client = getOrCreate(clients, test, (): InstalledClient => ({ calls: new Set(), reason: 'installed-call' }))
      if (assigned.has(method)) client.reason = 'assigned-call'
      if (client.calls.size < 16) client.calls.add(file + '#' + method)
    }
  }
  return clients
}

// A default function called through src/index can exercise an internal
// dependency even when a busy barrel is too broad for the ordinary scan.
export function entryRoute (entry: string, sources: string[], tracked: ReadonlySet<string>, grep: Grep): string[] | undefined {
  if (sources.includes(entry)) return []
  const root = owner(entry) + 'src/'
  const modules = [...tracked].filter(path => path.startsWith(root) && /\.[cm]?[jt]sx?$/.test(path) && !path.endsWith('.d.ts'))
  const imports = (files: string[]) => {
    const lines = grep(files, '-E', '-e', "from[[:space:]]*['\"]\\.")
    const runtime = [...records(lines)].filter(([, code]) => /^(?:(?:import|export)\b|\}\s*from\b)/.test(code))
    return directImports(runtime.map(([file, code]) => file + '\0' + code).join('\n'), modules)
  }
  const deps = imports([entry]).get(entry)
  const direct = sources.find(file => deps?.has(file))
  if (direct) return [entry, direct]
  if (!deps?.size || deps.size > 12) return
  for (const [file, targets] of imports([...deps])) {
    const source = sources.find(path => targets.has(path))
    if (source) return [entry, file, source]
  }
}

export function entryCalls (lines: string, sources: string[], tracked: ReadonlySet<string>, grep: Grep) {
  const packages = new Set(sources.map(owner))
  if (packages.size === 1) return packageCalls(lines, sources, tracked, grep)
  // In a mixed patch, keep only an unambiguous, repeated caller of each
  // entry. Never follow an import chain into another changed package.
  const result = new Map<string, EntryClient>()
  if (packages.size > 4) return result
  for (const pkg of packages) {
    const clients = packageCalls(lines, sources.filter(file => owner(file) === pkg), tracked, grep)
    if (clients.size !== 1) continue
    for (const [test, client] of clients) {
      if (client.count > 1 && client.via.length) result.set(test, client)
    }
  }
  return result
}

function packageCalls (lines: string, sources: string[], tracked: ReadonlySet<string>, grep: Grep) {
  const [source] = sources
  const clients = new Map<string, EntryClient>()
  const entries = [...tracked].filter(file => owner(file) === owner(source) && /^packages\/[^/]+\/src\/index\.[cm]?[jt]sx?$/.test(file))
  if (entries.length !== 1) return clients
  const [entry] = entries
  const aliases = new Map<string, string>()
  for (const [test, code] of records(lines)) {
    const match = /^import\s+([a-z_]\w*)\s+from\s+['"]/.exec(code)
    if (!match || owner(test) !== owner(source)) continue
    if (directImports(test + '\0' + code, entries).has(test)) aliases.set(test, match[1])
  }
  if (!aliases.size || aliases.size > 32) return clients
  const via = entryRoute(entry, sources, tracked, grep)
  if (!via) return clients
  const calls = grep([...aliases.keys()], '-F', ...[...new Set(aliases.values())].flatMap(name => ['-e', name + '(']))
  for (const [test, code] of records(calls)) {
    const alias = aliases.get(test)
    if (!alias || ![...code.matchAll(/(?<![.\w])(\w+)\(/g)].some(m =>
      m[1] === alias && !/\b(?:new|function)\s+$/.test(code.slice(0, m.index)))) continue
    const client = getOrCreate(clients, test, (): EntryClient => ({ count: 0, via, calls: new Set(), reason: 'entry-call' }))
    client.count++
    const binding = /\b(?:const|let|var)\s+\{([\w, ]+)\}\s*=\s*(?:await\s+)?(\w+)\(/.exec(code)
    if (binding?.[2] !== alias || client.calls.size >= 8) continue
    const fields = binding[1].split(',').map(s => s.trim()).filter(Boolean).sort()
    if (fields.length) client.calls.add(entry + '#{' + fields.join(',') + '}')
  }
  return clients
}
