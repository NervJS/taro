import assert from 'node:assert/strict'

import { loadTypeScript } from './workspace-deps.ts'

import type { Node } from 'typescript'

type TestInput = { path: string, source: string }
type Finding = { signal: string, line?: number }
let ts: ReturnType<typeof loadTypeScript>

// Follow the callee only. Calls inside test data or assertion arguments do not name the test.
function chain (node: Node): string[] {
  if (ts.isIdentifier(node)) return [node.text]
  if (ts.isPropertyAccessExpression(node)) return [...chain(node.expression), node.name.text]
  if (ts.isCallExpression(node)) return chain(node.expression)
  if (ts.isTaggedTemplateExpression(node)) return chain(node.tag)
  return []
}

function parseTest (path: string, source: string) {
  ts ??= loadTypeScript()
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest)
  if ('parseDiagnostics' in tree && Array.isArray(tree.parseDiagnostics) && !tree.parseDiagnostics.length) return tree
}

// Blank lines can be part of an inline snapshot, tagged template or JSX child.
function literalData (path: string, source: string) {
  const tree = parseTest(path, source)
  if (!tree) return null
  const values: string[] = []
  function visit (node: Node) {
    if (ts.isJsxText(node)) values.push(node.getFullText(tree))
    else if (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) values.push(node.getText(tree))
    else ts.forEachChild(node, visit)
  }
  visit(tree)
  return JSON.stringify(values)
}

// Ignore only a numeric timeout on an inline test, never a delay or number in its body.
function withoutTimeouts (path: string, source: string) {
  if (!/,\s*\d[\d_]*\s*,?\s*\)/.test(source)) return source
  const tree = parseTest(path, source)
  if (!tree) return source
  const ranges: [number, number][] = []
  function visit (node: Node) {
    ts.forEachChild(node, visit)
    if (!ts.isCallExpression(node) || node.arguments.length !== 3 ||
      !ts.isIdentifier(node.expression) || !['test', 'it'].includes(node.expression.text)) return
    const [, callback, timeout] = node.arguments
    if ((ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) && ts.isNumericLiteral(timeout)) {
      ranges.push([callback.end, timeout.end])
    }
  }
  visit(tree)
  for (const [start, end] of ranges.reverse()) source = source.slice(0, start) + source.slice(end)
  return source
}

export function weakTestChange (path: string, before: string, after: string) {
  if (before === after || before.includes('\0') || after.includes('\0') || path.endsWith('.rs')) return null
  const nonempty = (text: string) => text.split(/\r?\n/).filter(line => line.trim()).join('\n')
  if (nonempty(before) === nonempty(after)) {
    const data = literalData(path, before)
    return data !== null && data === literalData(path, after) ? 'blank-lines-only' : null
  }
  if (withoutTimeouts(path, before) === withoutTimeouts(path, after)) return 'timeout-only'
  return null
}

function inspect (body: Node) {
  const assertions: ('snapshot' | 'spy' | 'constant' | 'other')[] = []
  let mocks = 0
  function visit (node: Node) {
    if (ts.isCallExpression(node)) {
      const names = chain(node.expression)
      const last = names.at(-1) ?? ''
      if (['vi', 'jest'].includes(names[0]) && ['mock', 'doMock', 'fn', 'spyOn'].includes(last)) mocks++
      if (names[0] === 'assert' || (names[0] === 'expect' && /^to[A-Z]/.test(last))) {
        if (/Snapshot$/.test(last)) assertions.push('snapshot')
        else if (/^to(HaveBeen|Be)(Called|Returned)|^toHaveReturned/.test(last)) assertions.push('spy')
        else if (names[0] === 'expect' && ts.isPropertyAccessExpression(node.expression) &&
          ts.isCallExpression(node.expression.expression) &&
          /^(true|false|null|undefined|\d+)$/.test(node.expression.expression.arguments[0]?.getText() ?? '')) assertions.push('constant')
        else assertions.push('other')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(body)
  const signals = []
  if (!assertions.length) signals.push('no-direct-assertion')
  else if (assertions.every(kind => kind === 'snapshot')) signals.push('snapshots-only')
  else if (assertions.every(kind => kind === 'spy')) signals.push('spy-calls-only')
  else if (assertions.every(kind => kind === 'constant')) signals.push('constant-subject')
  if (mocks && !assertions.includes('other')) signals.push('review-mocks')
  return signals
}

export function testQuality ({ files }: { files: TestInput[] }): { path: string, cases: number, findings: Finding[] }[] {
  ts ??= loadTypeScript()
  assert.ok(Array.isArray(files) && files.length, 'Supply test files')
  return files.map(({ path, source }) => {
    assert.ok(typeof path === 'string' && path && typeof source === 'string', 'Expected path and source')
    if (path.endsWith('.snap')) return { path, cases: 0, findings: [{ signal: 'snapshot-file' }] }
    const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
    const findings: Finding[] = []
    let cases = 0
    function visit (node: Node) {
      if (ts.isCallExpression(node)) {
        const names = chain(node.expression)
        const [name] = names
        const callback = node.arguments[1]
        const inline = callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
        if (['it', 'test', 'describe'].includes(name) && (inline || names.includes('todo'))) {
          const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1
          if (name !== 'describe') cases++
          const signals = []
          if (names.includes('only')) signals.push('focused')
          if (names.includes('skip') || names.includes('todo')) signals.push('disabled')
          else if (inline && name !== 'describe') signals.push(...inspect(callback.body))
          for (const signal of signals) findings.push({ line, signal })
        }
      }
      ts.forEachChild(node, visit)
    }
    // parseDiagnostics is present at runtime but absent from the public SourceFile type.
    assert.ok('parseDiagnostics' in tree && Array.isArray(tree.parseDiagnostics), 'Expected TypeScript parse diagnostics')
    if (tree.parseDiagnostics.length) findings.push({ signal: 'parse-error' })
    else {
      visit(tree)
      if (!cases) findings.push({ signal: 'no-inline-cases' })
    }
    return { path, cases, findings }
  })
}
