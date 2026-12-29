import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = new URL('../../../', import.meta.url)
const require = createRequire(new URL('packages/project-graph/package.json', root))
let workspace

function manifests () {
  if (workspace) return workspace
  const { packages } = require('js-yaml').load(readFileSync(new URL('pnpm-workspace.yaml', root), 'utf8'))
  const paths = require('fast-glob').sync(packages.map(pattern => pattern + '/package.json'), {
    cwd: fileURLToPath(root), followSymbolicLinks: false, ignore: ['**/node_modules/**']
  })
  workspace = paths.sort((a, b) => b.length - a.length).map(path => ({
    dir: dirname(path), pkg: JSON.parse(readFileSync(new URL(path, root), 'utf8'))
  }))
  return workspace
}

// Breadth-first traversal keeps one shortest reason per consumer, even with cycles.
export function impact (files, projects = manifests()) {
  const byName = new Map(projects.map(project => [project.pkg.name, project]))
  const reverse = new Map()
  for (const { pkg } of projects) {
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (!byName.has(name)) continue
        if (!reverse.has(name)) reverse.set(name, [])
        reverse.get(name).push({ name: pkg.name, field })
      }
    }
  }
  const changed = new Set()
  const unowned = []
  for (const file of files) {
    assert.ok(file && !file.startsWith('/') && !file.split('/').includes('..'), 'Expected repository-relative paths')
    const owner = projects.find(({ dir }) => file.startsWith(dir + '/'))
    if (owner) changed.add(owner.pkg.name)
    else unowned.push(file)
  }
  const queue = [...changed].sort().map(name => ({ name, depth: 0 }))
  const seen = new Set(changed)
  const development = new Map()
  for (const { name: via, depth } of queue) {
    for (const { name, field } of reverse.get(via) ?? []) {
      if (seen.has(name)) continue
      const consumer = { name, directory: (byName.get(name) as any).dir, via, field, depth: depth + 1 }
      if (field === 'devDependencies') {
        if (!development.has(name)) development.set(name, consumer)
      } else {
        development.delete(name)
        seen.add(name)
        queue.push(consumer)
      }
    }
  }
  const consumers = [...queue.slice(changed.size), ...development.values()]
  consumers.sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name))
  return { changed: [...changed].sort(), consumers, unowned }
}
