import assert from 'node:assert/strict'

type Query = { graph: unknown, route?: string, component?: string, limit?: number }
type Reference = {
  from: string
  to: string | null
  kind: 'navigation' | 'usingComponent' | 'componentUsage'
  resolution: 'page' | 'unresolved' | 'external' | 'local' | 'npm'
  via?: string
  file?: string
  line?: number
  localName?: string
  request?: string
}
type Incoming = Map<string, { id: string, reference: Reference }[]>

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const records = (value: unknown): value is Record<string, unknown>[] => Array.isArray(value) && value.every(record)

function labeler (sourceRoot: string) {
  const clean = (path: string) => path.replaceAll('\\', '/').replace(/^\/private\/(var|tmp)\//, '/$1/')
  const root = clean(sourceRoot).replace(/\/$/, '')
  return (id: string) => {
    const path = clean(id)
    if (root && path.startsWith(root + '/')) return path.slice(root.length + 1)
    return /^(?:\/|[a-z]:\/)/i.test(path) ? '…/' + path.split('/').at(-1) : id
  }
}

function edgeTarget (edge: Record<string, unknown>) {
  const { from, to, kind, rawSpecifier, resolution } = edge
  assert.ok(text(from) && (kind === 'navigation' || kind === 'usingComponent' || kind === 'componentUsage'), 'Invalid graph edge')
  if (kind === 'navigation') {
    assert.ok(text(to), 'Invalid graph target')
    return { from, kind, request: to, resolution: 'page' } as const
  }
  assert.ok(text(rawSpecifier) && (resolution === 'unresolved' || resolution === 'external' ||
    resolution === 'local' || resolution === 'npm'), 'Invalid graph target')
  return { from, kind, request: rawSpecifier, resolution } as const
}

// A snapshot is data. Never resolve paths or load modules from the supplied project.
export function graphReport ({ graph, route, component, limit = 10 }: Query) {
  assert.ok(record(graph) && graph.schemaVersion === '2.0.0' && records(graph.pages) &&
    records(graph.components) && records(graph.edges), 'Expected project graph schema 2.0.0')
  assert.ok((text(route) && component === undefined) || (text(component) && route === undefined),
    'Supply exactly one route or component')
  assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= 50, 'Expected limit between 1 and 50')
  const bounded = <T> (items: T[]) => ({ total: items.length, items: items.slice(0, limit) })
  const pages = new Map<string, string>()
  const components = new Map<string, string>()
  const sourceRoot = record(graph.analysisContext) ? graph.analysisContext.sourceRoot ?? '' : ''
  assert.ok(typeof sourceRoot === 'string', 'Expected source root path')
  const label = labeler(sourceRoot)
  const display = (id: string) => components.get(id) ?? pages.get(id) ?? label(id)
  const candidates = new Set<string>()
  for (const node of graph.components) {
    assert.ok(text(node.id), 'Expected component id')
    const name = label(node.id)
    components.set(node.id, name)
    if (component && [node.id, name, node.packageName].includes(component)) candidates.add(node.id)
  }
  const routePath = route && '/' + route.trim().split(/[?#]/)[0].replace(/^\/+/, '')
  for (const page of graph.pages) {
    assert.ok(text(page.id) && text(page.routePath), 'Expected page id and route')
    pages.set(page.id, page.routePath)
    if (route && page.routePath === routePath) candidates.add(page.id)
  }

  const incoming: Incoming = new Map()
  const outgoing = new Map<string, Reference[]>()
  const unresolved: Reference[] = []
  function add<T> (map: Map<string, T[]>, id: string, edge: T) {
    const entries = map.get(id) ?? []
    entries.push(edge)
    map.set(id, entries)
  }
  for (const edge of graph.edges) {
    const { to, sourceSpan } = edge
    const { from, kind, request, resolution } = edgeTarget(edge)
    const navigation = kind === 'navigation'
    const resolved = text(to) && (navigation ? edge.resolved !== false && pages.has(to)
      : resolution !== 'unresolved' && components.has(to))
    const reference: Reference = {
      from: display(from),
      to: resolved ? display(to) : null,
      kind,
      resolution: resolved ? resolution : 'unresolved'
    }
    if (navigation && typeof edge.via === 'string') reference.via = edge.via
    if (record(sourceSpan) && text(sourceSpan.filePath)) {
      reference.file = label(sourceSpan.filePath)
      const line = sourceSpan.startLine
      if (typeof line === 'number' && Number.isSafeInteger(line) && line > 0) reference.line = line
    }
    if (text(edge.localName)) reference.localName = edge.localName
    add(outgoing, from, reference)
    const match = navigation ? route && '/' + request === routePath
      : component && (component === request || component === edge.localName)
    if (resolved) {
      add(incoming, to, { id: from, reference })
      if (match) candidates.add(to)
    } else {
      reference.request = label(request)
      if (match) unresolved.push(reference)
    }
  }

  const result = {
    snapshotId: graph.snapshotId,
    framework: graph.framework,
    platformsStatus: graph.platformsStatus,
    analyzers: Object.fromEntries(['configAnalyzer', 'jsxAnalyzer', 'templateAnalyzer'].map(key => {
      const analyzer = record(graph.capabilities) && graph.capabilities[key]
      return [key, record(analyzer) && text(analyzer.status) ? analyzer.status : 'unknown']
    })),
    unresolvedMatches: bounded(unresolved)
  }
  if (!candidates.size) return { ...result, status: unresolved.length ? 'unresolved' as const : 'missing' as const }
  if (candidates.size > 1) {
    return { ...result, status: 'ambiguous' as const, candidates: bounded([...candidates].map(display)) }
  }

  const [id] = candidates
  return {
    ...result,
    status: 'found' as const,
    selected: display(id),
    references: bounded((incoming.get(id) ?? []).map(parent => parent.reference)),
    dependencies: bounded(outgoing.get(id) ?? []),
    relatedPages: bounded(relatedPages(id, components, pages, incoming))
  }
}

function relatedPages (id: string, components: Map<string, string>, pages: Map<string, string>, incoming: Incoming) {
  // Follow component references back to pages. Navigation does not imply component use.
  const related = []
  const seen = new Set([id])
  const queue = [{ id, depth: 0 }]
  for (const current of queue) {
    const via = components.get(current.id)
    if (via === undefined) continue
    for (const parent of incoming.get(current.id) ?? []) {
      if (seen.has(parent.id)) continue
      seen.add(parent.id)
      const depth = current.depth + 1
      const route = pages.get(parent.id)
      if (route) related.push({ route, via, depth })
      else if (components.has(parent.id)) queue.push({ id: parent.id, depth })
    }
  }
  return related
}
