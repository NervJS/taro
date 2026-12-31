import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { loadFastGlob, loadGraphTypeScript } from './workspace-deps.ts'

import type { CompilerHost, Node, Symbol as TsSymbol, TypeChecker } from 'typescript'

type TypeScript = ReturnType<typeof loadGraphTypeScript>
type Declaration = { at: string, supported: string[] }
type BrowserExport = { kind: 'unresolved' | 'binding' | 'function' | 'stub' | 'factory', at?: string }
type Reason = typeof priority[number]
type Row = {
  name: string
  declarations: Declaration[]
  h5: BrowserExport & { capabilityKey: boolean | null }
  weapp: { promiseLists: string[], assignments: string[], condition?: string, exclusion?: string }
  review: Reason[]
}
type Example = { name: string, declaration?: string, h5?: string, declarations?: Declaration[] }
type AuditGroup = { reason: Reason, count: number, examples: Example[] }

const root = new URL('../../../', import.meta.url)
const h5Entry = 'packages/taro-platform-h5/src/runtime/apis/index.ts'
const definition = 'packages/taro-platform-h5/dist/definition.json'
const native = 'packages/shared/src/native-apis.ts'
const adapter = 'packages/taro-platform-weapp/src/apis.ts'
const patch = 'packages/taro-platform-weapp/src/apis-list.ts'

const identifier = /^[a-zA-Z_$][\w$]{0,99}$/

function nodeText (node?: Node) {
  return node && 'text' in node && typeof node.text === 'string' ? node.text : undefined
}

// Limit module resolution to reviewed workspace sources, including the H5 source
// corresponding to the platform barrel's dist imports. Never load target modules.
function sources (ts: TypeScript) {
  const files = loadFastGlob().sync([
    'packages/taro/types/{*,api/**/*}.d.ts',
    'packages/taro-h5/src/api/**/*.ts', 'packages/taro-platform-h5/src/runtime/apis/*.ts',
    native, adapter, patch
  ], { cwd: fileURLToPath(root), followSymbolicLinks: false })
  const inputs = new Set(files)
  const options = {
    noLib: true,
    types: [],
    baseUrl: '.',
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    paths: { '@tarojs/taro-h5/dist/api/*': ['packages/taro-h5/src/api/*'] }
  }
  const read = (file: string) => inputs.has(file) ? readFileSync(new URL(file, root), 'utf8') : undefined
  const host: CompilerHost = {
    ...ts.createCompilerHost(options, true),
    getCurrentDirectory: () => '',
    fileExists: file => inputs.has(file),
    readFile: read,
    getSourceFile: file => {
      const contents = read(file)
      return contents === undefined ? undefined : ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true)
    },
    directoryExists: () => true,
    realpath: file => file
  }
  return ts.createProgram(['packages/taro/types/index.d.ts', h5Entry, native, adapter, patch], options, host)
}

function location (node: Node) {
  const file = node.getSourceFile()
  return file.fileName + ':' + (file.getLineAndCharacterOfPosition(node.getStart()).line + 1)
}

function browserExport (ts: TypeScript, checker: TypeChecker, symbol?: TsSymbol): BrowserExport {
  if (!symbol) return { kind: 'unresolved' }
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  const node = target.valueDeclaration
  if (!node) return { kind: 'unresolved' }
  const init = ts.hasOnlyExpressionInitializer(node) ? node.initializer : undefined
  let kind: BrowserExport['kind'] = 'binding'
  if (ts.isFunctionDeclaration(node) && node.body) kind = 'function'
  if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) kind = 'function'
  if (init && ts.isCallExpression(init)) {
    const factory = init.expression.getText()
    kind = ['temporarilyNotSupport', 'permanentlyNotSupport'].includes(factory) ? 'stub' : 'factory'
  }
  return { kind, at: location(node) }
}

export function apiReport ({ apis }: { apis: unknown }) {
  assert.ok(Array.isArray(apis) && apis.length && apis.length <= 50 &&
    apis.every(name => typeof name === 'string' && identifier.test(name)), 'Expected 1-50 API identifiers')
  return inspect(apis)
}

function inspect (apis?: string[]) {
  const ts = loadGraphTypeScript()
  const program = sources(ts)
  const checker = program.getTypeChecker()
  const entry = program.getSourceFile(h5Entry)
  const module = entry && checker.getSymbolAtLocation(entry)
  assert.ok(module, 'Missing H5 API entry')
  const exports = new Map(checker.getExportsOfModule(module).map(symbol => [symbol.name, symbol]))
  const capabilityFile = new URL(definition, root)
  const capabilities: unknown = existsSync(capabilityFile) ? JSON.parse(readFileSync(capabilityFile, 'utf8')).apis : null
  const rows = new Map<string, Row>()
  function add (name: string) {
    if (rows.has(name)) return
    rows.set(name, {
      name,
      declarations: [],
      h5: { ...browserExport(ts, checker, exports.get(name)), capabilityKey: capabilities ? Object.hasOwn(capabilities, name) : null },
      weapp: { promiseLists: [], assignments: [] },
      review: []
    })
  }
  for (const name of apis ?? exports.keys()) {
    if (apis || (name !== 'default' && identifier.test(name))) add(name)
  }

  const weappSources: { adapter: string, native: string, patch: string, dispatch?: string } = { adapter, native, patch }
  function visit (node: Node) {
    if (ts.isInterfaceDeclaration(node) && node.name.text === 'TaroStatic') {
      for (const member of node.members) {
        const name = nodeText(member.name)
        if (!name) continue
        if (!apis && identifier.test(name)) add(name)
        const row = rows.get(name)
        if (!row) continue
        const tags = ts.getJSDocTags(member).filter(tag => tag.tagName.text === 'supported')
        const supported = tags.flatMap(tag => (ts.getTextOfJSDocComment(tag.comment) ?? '').split(/[\s,，]+/)).filter(Boolean)
        row.declarations.push({ at: location(member), supported })
      }
      return
    }
    if (ts.isVariableDeclaration(node) && node.name.getText() === 'needPromiseApis') {
      const init = node.initializer
      const array = init && (ts.isNewExpression(init) || ts.isCallExpression(init)) && init.arguments?.[0]
      if (array && ts.isArrayLiteralExpression(array)) {
        for (const item of array.elements) {
          const name = nodeText(item)
          if (name) rows.get(name)?.weapp.promiseLists.push(location(item))
        }
      }
    }
    if (ts.isCallExpression(node) && node.getSourceFile().fileName === adapter) {
      if (node.expression.getText() === 'processApis' && node.arguments[1]?.getText() === 'wx') {
        weappSources.dispatch = location(node)
      }
      const key = nodeText(node.arguments[0])
      const row = key && rows.get(key)
      if (node.expression.getText() === 'apis.delete' && row) row.weapp.exclusion = location(node)
    }
    if (ts.isBinaryExpression(node)) {
      const { left, right, operatorToken } = node
      const key = nodeText(right)
      const row = key && rows.get(key)
      if (operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && left.getText() === 'api' && row) {
        row.weapp.condition = location(node)
      }
      if (operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(left) &&
        left.expression.getText() === 'taro') {
        rows.get(left.name.text)?.weapp.assignments.push(location(node))
      }
    }
    ts.forEachChild(node, visit)
  }
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) visit(file)
  }
  for (const path of [native, adapter, patch]) {
    const file = program.getSourceFile(path)
    assert.ok(file, 'Missing Weapp API source: ' + path)
    visit(file)
  }
  for (const { declarations, h5, weapp, review } of rows.values()) {
    const claimsH5 = declarations.some(item => item.supported.includes('h5'))
    if (overloadConflict(declarations)) review.push('conflicting-overload-support')
    if (!declarations.length) review.push('no-public-declaration-found')
    if (declarations.some(item => item.at.startsWith('packages/taro/types/api/')) &&
      declarations.every(item => !item.supported.length)) review.push('check-support-tags')
    if (claimsH5 && h5.kind === 'unresolved') review.push('check-h5-export')
    if (claimsH5 && h5.kind === 'stub') review.push('h5-claim-with-stub')
    if (declarations.some(item => item.supported.length) && !claimsH5 && ['function', 'factory'].includes(h5.kind)) {
      review.push('check-h5-annotation')
    }
    if (weapp.exclusion && declarations.some(item => item.supported.includes('weapp'))) review.push('check-weapp-exclusion')
    if (h5.kind === 'stub' && h5.capabilityKey) review.push('capability-key-with-stub')
  }
  return { runtimeVerified: false, h5Entry, definition, weappSources, rows: [...rows.values()] }
}

// Put contradictory source evidence above incomplete or indirect signals.
const priority = [
  'h5-claim-with-stub', 'conflicting-overload-support', 'check-weapp-exclusion', 'check-h5-export', 'check-h5-annotation',
  'no-public-declaration-found', 'check-support-tags', 'capability-key-with-stub'
] as const

// Count each name once even if its overloads generate several locations.
export function apiAudit () {
  const { rows, runtimeVerified, weappSources } = inspect()
  const groups = new Map<Reason, AuditGroup>()
  const h5Kinds: Partial<Record<BrowserExport['kind'], number>> = {}
  let declared = 0
  let flagged = 0
  for (const { name, declarations, h5, review } of rows.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (declarations.length) declared++
    if (review.length) flagged++
    h5Kinds[h5.kind] = (h5Kinds[h5.kind] ?? 0) + 1
    for (const reason of review) {
      const group: AuditGroup = groups.get(reason) ?? { reason, count: 0, examples: [] }
      groups.set(reason, group)
      group.count++
      if (group.examples.length < 5) {
        group.examples.push({
          name,
          declaration: declarations[0]?.at,
          h5: h5.at,
          ...(reason === 'conflicting-overload-support' && { declarations })
        })
      }
    }
  }
  return {
    runtimeVerified,
    weappSources,
    capabilityData: rows.some(row => row.h5.capabilityKey !== null),
    inspected: rows.length,
    declared,
    flagged,
    h5Kinds,
    groups: priority.flatMap(reason => groups.get(reason) ?? [])
  }
}

export function overloadConflict (declarations: { at?: string, supported: string[] }[]) {
  const sets = declarations.filter(item => item.supported.length).map(item => [...new Set(item.supported)].sort().join(','))
  return new Set(sets).size > 1
}
