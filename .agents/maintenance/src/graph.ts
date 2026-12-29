import assert from 'node:assert/strict'

const text = value => typeof value === 'string' && value.trim().length > 0

function labeler (sourceRoot) {
  const clean = path => path.replaceAll('\\', '/').replace(/^\/private\/(var|tmp)\//, '/$1/')
  const root = clean(sourceRoot).replace(/\/$/, '')
  return id => {
    const path = clean(id)
    if (root && path.startsWith(root + '/')) return path.slice(root.length + 1)
    return /^(?:\/|[a-z]:\/)/i.test(path) ? '…/' + path.split('/').at(-1) : id
  }
}

// A snapshot is data. Never resolve paths or load modules from the supplied project.
export function graphReport ({ graph, route, component, limit = 10 }: any): any {
  assert.ok(graph?.schemaVersion === '2.0.0' && Array.isArray(graph.pages) &&
    Array.isArray(graph.components) && Array.isArray(graph.edges), 'Expected project graph schema 2.0.0')
  assert.ok((text(route) && component === undefined) || (text(component) && route === undefined),
    'Supply exactly one route or component')
  assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= 50, 'Expected limit between 1 and 50')
  const bounded = items => ({ total: items.length, items: items.slice(0, limit) })
  const pages = new Map(graph.pages.map(page => [page.id, page.routePath]))
  const components = new Map(graph.components.map(node => [node.id, node]))
  const labels = new Map(pages)
  const label = labeler(graph.analysisContext?.sourceRoot ?? '')
  const candidates = new Set()
  for (const node of graph.components) {
    assert.ok(text(node.id), 'Expected component id')
    labels.set(node.id, label(node.id))
    if (component && [node.id, labels.get(node.id), node.packageName].includes(component)) candidates.add(node.id)
  }
  const routePath = route && '/' + route.trim().split(/[?#]/)[0].replace(/^\/+/, '')
  for (const page of graph.pages) {
    assert.ok(text(page.id) && text(page.routePath), 'Expected page id and route')
    if (route && page.routePath === routePath) candidates.add(page.id)
  }

  const incoming = new Map()
  const outgoing = new Map()
  const unresolved = []
  function add (map, id, edge) {
    if (!map.has(id)) map.set(id, [])
    map.get(id).push(edge)
  }
  for (const edge of graph.edges) {
    assert.ok(text(edge.from) && ['navigation', 'usingComponent', 'componentUsage'].includes(edge.kind), 'Invalid graph edge')
    const navigation = edge.kind === 'navigation'
    assert.ok(navigation ? text(edge.to) : text(edge.rawSpecifier) &&
      ['unresolved', 'external', 'local', 'npm'].includes(edge.resolution), 'Invalid graph target')
    const missing = navigation ? edge.resolved === false || !pages.has(edge.to)
      : edge.resolution === 'unresolved' || !components.has(edge.to)
    const reference: Record<string, any> = {
      from: labels.get(edge.from) ?? label(edge.from),
      to: missing ? null : labels.get(edge.to),
      kind: edge.kind,
      resolution: missing ? 'unresolved' : navigation ? 'page' : edge.resolution
    }
    if (navigation) reference.via = edge.via
    if (text(edge.sourceSpan?.filePath)) {
      reference.file = label(edge.sourceSpan.filePath)
      const line = edge.sourceSpan.startLine
      if (Number.isSafeInteger(line) && line > 0) reference.line = line
    }
    if (text(edge.localName)) reference.localName = edge.localName
    if (missing) reference.request = label(navigation ? edge.to : edge.rawSpecifier)
    add(outgoing, edge.from, reference)
    if (!missing) add(incoming, edge.to, { id: edge.from, reference })
    const match = navigation ? route && '/' + edge.to === routePath
      : component && (component === edge.rawSpecifier || component === edge.localName)
    if (match && missing) unresolved.push(reference)
    if (match && !missing) candidates.add(edge.to)
  }

  const result = {
    snapshotId: graph.snapshotId,
    framework: graph.framework,
    platformsStatus: graph.platformsStatus,
    analyzers: Object.fromEntries(['configAnalyzer', 'jsxAnalyzer', 'templateAnalyzer'].map(key =>
      [key, graph.capabilities?.[key]?.status ?? 'unknown'])),
    unresolvedMatches: bounded(unresolved)
  }
  if (!candidates.size) return { ...result, status: unresolved.length ? 'unresolved' : 'missing' }
  if (candidates.size > 1) {
    return { ...result, status: 'ambiguous', candidates: bounded([...candidates].map(id => labels.get(id))) }
  }

  const [id] = candidates
  return {
    ...result,
    status: 'found',
    selected: labels.get(id),
    references: bounded((incoming.get(id) ?? []).map(parent => parent.reference)),
    dependencies: bounded(outgoing.get(id) ?? []),
    relatedPages: bounded(relatedPages(id, components, pages, labels, incoming))
  }
}

function relatedPages (id, components, pages, labels, incoming) {
  // Follow component references back to pages. Navigation does not imply component use.
  const related = []
  const seen = new Set([id])
  const queue = [{ id, depth: 0 }]
  for (const current of queue) {
    if (!components.has(current.id)) continue
    for (const parent of incoming.get(current.id) ?? []) {
      if (seen.has(parent.id)) continue
      seen.add(parent.id)
      const depth = current.depth + 1
      if (pages.has(parent.id)) related.push({ route: pages.get(parent.id), via: labels.get(current.id), depth })
      else if (components.has(parent.id)) queue.push({ id: parent.id, depth })
    }
  }
  return related
}
