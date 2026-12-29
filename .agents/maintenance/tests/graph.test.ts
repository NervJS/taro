import assert from 'node:assert/strict'
import { test } from 'node:test'

import { graphReport } from '../src/graph.ts'

const card = '/private/var/demo/src/card.tsx#default'
const title = '/private/var/demo/src/title.tsx#default'
const graph = {
  schemaVersion: '2.0.0',
  framework: 'react',
  snapshotId: 'fixture',
  analysisContext: { sourceRoot: '/var/demo/src' },
  capabilities: { jsxAnalyzer: { status: 'degraded' } },
  pages: [{ id: 'home', routePath: '/home' }, { id: 'other', routePath: '/other' }],
  components: [{ id: card }, { id: title }],
  edges: [
    { kind: 'navigation', from: 'other', to: 'home', via: 'navigateTo', resolved: true },
    {
      kind: 'usingComponent',
      from: 'home',
      to: card,
      localName: 'Card',
      resolution: 'local',
      rawSpecifier: './card',
      sourceSpan: { filePath: '/var/demo/src/home.config.ts', startLine: 5 }
    },
    { kind: 'componentUsage', from: card, to: title, localName: 'Title', resolution: 'local', rawSpecifier: './title' },
    { kind: 'componentUsage', from: title, to: card, resolution: 'local', rawSpecifier: './card' },
    { kind: 'componentUsage', from: 'home', resolution: 'unresolved', rawSpecifier: './missing' }
  ]
}

test('route queries preserve navigation, config and unresolved edges without reading files', () => {
  const result = graphReport({ graph, route: 'home?from=other#top' })
  assert.equal(result.status, 'found')
  assert.equal(result.selected, '/home')
  assert.equal(result.references.items[0].via, 'navigateTo')
  assert.equal(result.dependencies.items[0].kind, 'usingComponent')
  assert.equal(result.dependencies.items[0].file, 'home.config.ts')
  assert.equal(result.dependencies.items[0].line, 5)
  assert.equal(result.dependencies.items[1].resolution, 'unresolved')
  assert.equal(result.dependencies.items[1].to, null)
  assert.equal(result.analyzers.jsxAnalyzer, 'degraded')
  assert.ok(!JSON.stringify(result).includes('/var/demo'))
})

test('bounded reverse component lookup crosses cycles once and stops at pages', () => {
  const result = graphReport({ graph, component: 'Title' })
  assert.equal(result.status, 'found')
  assert.deepEqual(result.relatedPages.items, [{ route: '/home', depth: 2, via: 'card.tsx#default' }])
  assert.deepEqual(graphReport({ graph, component: 'title.tsx#default' }), result)
  const card = graphReport({ graph, component: './card', limit: 1 })
  assert.equal(card.status, 'found')
  assert.equal(card.references.items.length, 1)
  assert.equal(card.references.total, 2)
})

test('distinguish missing, ambiguous and unresolved selectors from a leaf with no dependencies', () => {
  assert.equal(graphReport({ graph, component: './missing' }).status, 'unresolved')
  assert.equal(graphReport({ graph, component: './absent' }).status, 'missing')
  const leaf = graphReport({ graph: { ...graph, edges: [] }, component: card })
  assert.equal(leaf.status, 'found')
  assert.equal(leaf.dependencies.total, 0)
  const edges = [...graph.edges, { ...graph.edges[2], localName: 'Card' }]
  const ambiguous = graphReport({ graph: { ...graph, edges }, component: 'Card' })
  assert.equal(ambiguous.status, 'ambiguous')
  assert.equal(ambiguous.candidates.total, 2)
  assert.throws(() => graphReport({ graph, component: card, route: '/home' }))
  assert.throws(() => graphReport({ graph, component: card, limit: 51 }))
  assert.throws(() => graphReport({ graph: { ...graph, schemaVersion: '1.0.0' }, route: '/home' }))
})
