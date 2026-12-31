import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadFastGlob, loadYaml } from './workspace-deps.ts'

const root = new URL('../../../', import.meta.url)
const dependencyFields = ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'] as const
type DependencyField = typeof dependencyFields[number]
type Project = {
  dir: string
  pkg: { name: string } & Partial<Record<DependencyField, Record<string, string>>>
}
type Edge = { name: string, field: DependencyField }
type Consumer = Edge & { directory: string, via: string, depth: number }

let workspace: Project[] | undefined

function manifests () {
  if (workspace) return workspace
  const { packages }: { packages: string[] } = loadYaml().load(readFileSync(new URL('pnpm-workspace.yaml', root), 'utf8'))
  const paths = loadFastGlob().sync(packages.map(pattern => pattern + '/package.json'), {
    cwd: fileURLToPath(root), followSymbolicLinks: false, ignore: ['**/node_modules/**']
  })
  workspace = paths.sort((a, b) => b.length - a.length).map(path => ({
    dir: dirname(path), pkg: JSON.parse(readFileSync(new URL(path, root), 'utf8'))
  }))
  return workspace
}

// Breadth-first traversal keeps one shortest reason per consumer, even with cycles.
export function impact (files: string[], projects = manifests()) {
  const byName = new Map(projects.map(project => [project.pkg.name, project]))
  const reverse = new Map<string, Edge[]>()
  for (const { pkg } of projects) {
    for (const field of dependencyFields) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (!byName.has(name)) continue
        const edges = reverse.get(name) ?? []
        edges.push({ name: pkg.name, field })
        reverse.set(name, edges)
      }
    }
  }
  const changed = new Set<string>()
  const unowned: string[] = []
  for (const file of files) {
    assert.ok(file && !file.startsWith('/') && !file.split('/').includes('..'), 'Expected repository-relative paths')
    const owner = projects.find(({ dir }) => file.startsWith(dir + '/'))
    if (owner) changed.add(owner.pkg.name)
    else unowned.push(file)
  }
  const queue = [...changed].sort().map(name => ({ name, depth: 0 }))
  const seen = new Set(changed)
  const development = new Map<string, Consumer>()
  const consumers: Consumer[] = []
  for (const { name: via, depth } of queue) {
    for (const { name, field } of reverse.get(via) ?? []) {
      if (seen.has(name)) continue
      const project = byName.get(name)
      assert.ok(project, 'Unknown workspace consumer')
      const consumer = { name, directory: project.dir, via, field, depth: depth + 1 }
      if (field === 'devDependencies') {
        if (!development.has(name)) development.set(name, consumer)
      } else {
        development.delete(name)
        seen.add(name)
        queue.push(consumer)
        consumers.push(consumer)
      }
    }
  }
  consumers.push(...development.values())
  consumers.sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name))
  return { changed: [...changed].sort(), consumers, unowned }
}
