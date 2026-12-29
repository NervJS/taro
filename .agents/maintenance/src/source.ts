import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

import { impact } from './impact.ts'
import { inspectTestRun } from './results.ts'
import { loadTypeScript } from './workspace-deps.ts'

import type { CompilerHost, Identifier, Node, Symbol as TsSymbol } from 'typescript'
import type { TestRun } from './results.ts'

type Position = { file: string, line: number, column: number }
type SymbolQuery = { files: string[], symbol: string, limit?: number, at?: Position }
type FailureQuery = { failure: TestRun, files: string[], radius?: number, maxBytes?: number }

const root = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)))
const source = /^(?:packages|tests|crates|\.agents)\/.*\.(?:[cm]?[jt]sx?|rs)$/

// Only open regular, tracked source files. Neither stack frames nor module names are file requests.
export function trackedSources () {
  const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  return new Set(paths.split('\0').filter(path => source.test(path)))
}

export function sources (files: string[], tracked = trackedSources(), allowMissing = false) {
  const inputs = new Map<string, string>()
  let bytes = 0
  for (const path of new Set(files)) {
    assert.ok(tracked.has(path), 'Expected a tracked source path')
    const local = join(root, path)
    const stat = lstatSync(local, { throwIfNoEntry: !allowMissing })
    if (!stat) continue
    bytes += stat.size
    assert.ok(stat.isFile() && realpathSync(local) === local && bytes <= 4 * 1024 * 1024, 'Invalid source or source budget exceeded')
    inputs.set(path, readFileSync(local, 'utf8'))
  }
  return inputs
}

function position (node: Node): Position {
  const file = node.getSourceFile()
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart())
  return { file: file.fileName, line: line + 1, column: character + 1 }
}

// Resolve imports only within the supplied slice. Alias references share their declaration's identity.
export function symbols ({ files, symbol, limit = 20, at }: SymbolQuery) {
  assert.ok(Array.isArray(files) && files.length && files.length <= 50 && files.every(file => typeof file === 'string' && !file.endsWith('.rs')), 'Supply JS or TS files')
  assert.ok(typeof symbol === 'string' && /^[a-zA-Z_$][\w$]{0,99}$/.test(symbol), 'Expected an identifier')
  assert.ok(Number.isInteger(limit) && limit > 0 && limit <= 100, 'Invalid location limit')
  const ts = loadTypeScript()
  const inputs = sources(files)
  const options = { noLib: true, types: [], allowJs: true, moduleResolution: ts.ModuleResolutionKind.NodeJs }
  const host: CompilerHost = {
    ...ts.createCompilerHost(options, true),
    getCurrentDirectory: () => '',
    fileExists: file => inputs.has(file),
    readFile: file => inputs.get(file),
    getSourceFile: file => {
      const contents = inputs.get(file)
      return contents === undefined ? undefined : ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true)
    },
    directoryExists: () => true,
    realpath: file => file
  }
  const program = ts.createProgram([...inputs.keys()], options, host)
  const checker = program.getTypeChecker()
  const resolve = (node: Identifier) => {
    const local = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node)
    return local && local.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(local) : local
  }
  let focus: TsSymbol | undefined
  let excerpt: (Position & { text: string }) | undefined
  if (at !== undefined) {
    assert.ok(inputs.has(at.file) && [at.line, at.column].every(value => Number.isSafeInteger(value) && value > 0), 'Invalid reference')
    const find = (node: Node): TsSymbol | undefined => {
      if (ts.isIdentifier(node) && node.text === symbol) {
        const { line, column } = position(node)
        if (line === at.line && column === at.column) return resolve(node)
      }
      return ts.forEachChild(node, find)
    }
    const file = program.getSourceFile(at.file)
    assert.ok(file, 'Invalid reference')
    focus = find(file)
    const declaration = focus?.valueDeclaration ?? focus?.declarations?.[0]
    assert.ok(declaration && inputs.has(declaration.getSourceFile().fileName), 'No local declaration at this reference')
    const text = declaration.getText()
    assert.ok(Buffer.byteLength(text) <= 32768, 'Declaration exceeds the source window limit')
    excerpt = { ...position(declaration), text }
  }
  const references: (Position & { definition: Position | null })[] = []
  let total = 0
  function visit (node: Node) {
    if (ts.isIdentifier(node)) {
      const target = resolve(node)
      const declaration = target?.valueDeclaration ?? target?.declarations?.[0]
      if (focus ? target === focus : node.text === symbol || target?.name === symbol) {
        total++
        if (references.length < limit) {
          const name = ts.getNameOfDeclaration(declaration)
          const definition = name ? position(name) : null
          references.push({ ...position(node), definition })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  for (const file of program.getSourceFiles()) visit(file)
  const { changed, consumers } = impact(files)
  const direct = consumers.filter(item => item.depth === 1)
  return {
    symbol,
    ...(excerpt && { excerpt }),
    total,
    references,
    truncated: total > references.length,
    packages: changed,
    directConsumers: direct.slice(0, limit).map(item => item.name),
    totalDirect: direct.length
  }
}

function locate (text: string, tracked: Set<string>) {
  const clean = stripVTControlCharacters(text).replaceAll('\\', '/')
  const frames = clean.matchAll(/(?:^|[\s(/])((?:packages|tests|crates|\.agents)\/[^\r\n():]+?):(\d+)(?::(\d+))?/gm)
  for (const [, file, line, column] of frames) {
    if (tracked.has(file) && Number.isSafeInteger(+line) && +line > 0) {
      return { file, line: +line, ...(Number.isSafeInteger(+column) && +column > 0 && { column: +column }) }
    }
  }
  return null
}

export function failures (input: TestRun) {
  const { summary, lines, suites } = inspectTestRun(input)
  const tracked = trackedSources()
  const suiteFile = (suite: typeof suites[number]) => typeof suite.name === 'string' ? locate(suite.name + ':1', tracked)?.file : undefined
  // Keep mandatory reruns independent of the bounded, redacted stack details.
  const failedFiles = suites
    .filter(suite => suite.status === 'failed' || suite.assertionResults.some(item => item.status === 'failed'))
    .map(suiteFile).filter((file): file is string => file !== undefined)
  let previous = 0
  type LocatedFailure = typeof summary.failures[number] & { location: ReturnType<typeof locate>, testFile?: string }
  const locations: LocatedFailure[] = summary.failures.map(failure => {
    if ('line' in failure) {
      const log = lines.slice(previous, failure.line - 1)
      previous = failure.line
      const start = log.findLastIndex(line => line.startsWith('test result:'))
      return { ...failure, location: locate(log.slice(start + 1).join('\n'), tracked) }
    }
    const suite = suites[failure.suite]
    const test = failure.index === undefined ? undefined : suite.assertionResults[failure.index]
    const stack = test ? test.failureMessages?.join('\n') : suite.message
    const location = locate(stack ?? '', tracked)
    const file = suiteFile(suite)
    return { ...failure, location, ...(file && { testFile: file }) }
  })
  return { ...summary, failures: locations, failedFiles: [...new Set<string>(failedFiles)] }
}

// Only caller-approved paths may disclose source. Preserve the order of first failures.
export function failureContext ({ failure, files, radius = 2, maxBytes = 4096 }: FailureQuery) {
  assert.ok(Array.isArray(files) && files.length && files.length <= 50 && files.every(file => typeof file === 'string'), 'Supply source paths')
  assert.ok(Number.isInteger(radius) && radius >= 0 && radius <= 20 && Number.isInteger(maxBytes) && maxBytes > 0 && maxBytes <= 65536)
  const report = failures(failure)
  const tracked = trackedSources()
  assert.ok(files.every(path => tracked.has(path)), 'Expected tracked source paths')
  const matched = new Set(report.failures.map(row => row.location?.file))
  const inputs = sources(files.filter(path => matched.has(path)), tracked, true)
  const lines = new Map([...inputs].map(([file, text]) => [file, text.split(/\r?\n/)]))
  const selected = new Map<string, Set<number>>()
  function sourceLines (file: string) {
    const rows = lines.get(file)
    assert.ok(rows, 'Missing source for failure location')
    return rows
  }
  let bytes = 0
  const unresolved = []
  const frames = []
  for (const [index, { location }] of report.failures.entries()) {
    if (!location || !lines.has(location.file)) {
      unresolved.push(index)
      continue
    }
    const { file, line } = location
    if (line > sourceLines(file).length) unresolved.push(index)
    else frames.push({ index, ...location })
  }
  const deferred = []
  const first = frames.at(0) ?? null
  if (first) {
    const text = sourceLines(first.file)[first.line - 1]
    if (Buffer.byteLength(text) > maxBytes) {
      // Clip around the first column, preserving whole characters even for multibyte source.
      let offset = Math.max(0, Math.min(text.length - 1, (first.column ?? 1) - 1))
      if (offset && /[\uDC00-\uDFFF]/.test(text[offset])) offset--
      let fragment = ''
      for (const ch of text.slice(offset)) {
        const length = Buffer.byteLength(ch)
        if (bytes + length > maxBytes) break
        bytes += length
        fragment += ch
      }
      const window = { file: first.file, start: first.line, end: first.line, column: offset + 1, text: fragment }
      return { first, bytes, windows: [window], unresolved, deferred: frames.slice(1).map(row => row.index), truncated: true }
    }
  }
  let truncated = false
  // Allocate centers first, then grow outward. Charge a newline between adjacent lines.
  for (let distance = 0; distance <= radius; distance++) {
    for (const { file, line, index } of frames) {
      const included = selected.get(file) ?? new Set<number>()
      selected.set(file, included)
      const rows = sourceLines(file)
      if (distance && !included.has(line)) continue
      for (const n of distance ? [line - distance, line + distance] : [line]) {
        if (included.has(n) || n < 1 || n > rows.length) continue
        const size = Buffer.byteLength(rows[n - 1]) + Number(included.has(n - 1)) + Number(included.has(n + 1))
        if (bytes + size > maxBytes) {
          if (!distance) deferred.push(index)
          truncated = true
          continue
        }
        bytes += size
        included.add(n)
      }
    }
  }
  const windows: { file: string, start: number, end: number, text: string }[] = []
  for (const [file, included] of selected) {
    for (const n of [...included].sort((a, b) => a - b)) {
      const prev = windows.at(-1)
      const text = sourceLines(file)[n - 1]
      if (prev?.file === file && prev.end + 1 === n) {
        prev.end = n
        prev.text += '\n' + text
      } else windows.push({ file, start: n, end: n, text })
    }
  }
  return { first, bytes, windows, unresolved, deferred, truncated }
}
