import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { loadSemver } from './workspace-deps.ts'

const nodeRange: string = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).engines.node
type Migration = {
  node: string
  target: string
  config: Record<string, unknown> & {
    compiler?: string | { type?: unknown, runner?: unknown }
    mini?: { prerender?: unknown }
  }
  sharedRuntime?: boolean
  sharedRuntimeMode?: string
  plugin?: boolean
}
type Finding = { field: string, action: string }

// Inspect the resolved configuration as data. Never import a project's config file.
export function migrationReport ({ node, config, target, sharedRuntime = false, sharedRuntimeMode, plugin = false }: Migration) {
  const semver = loadSemver()
  assert.ok(typeof node === 'string' && semver.valid(node), 'Supply an exact Node version')
  assert.ok(config && typeof config === 'object' && !Array.isArray(config), 'Supply the resolved project configuration')
  assert.ok(typeof target === 'string' && target.trim() && typeof sharedRuntime === 'boolean' &&
    typeof plugin === 'boolean', 'Expected target and boolean build flags')
  const findings: Finding[] = []
  const add = (field: string, action: string) => findings.push({ field, action })
  if (!semver.satisfies(node, nodeRange)) add('node', 'Upgrade to a Node version in the workspace engines range.')
  if (Object.hasOwn(config, 'env')) add('env', 'Move public build variables to the root .env file and verify substitution.')
  const compiler = config.compiler ?? 'webpack5'
  const type = typeof compiler === 'string' ? compiler : compiler.type
  if (typeof type !== 'string' || !['webpack5', 'vite', 'rspack'].includes(type)) add('compiler', 'Set an explicit supported compiler type before migrating.')
  if (typeof compiler !== 'string' && compiler.runner !== undefined) {
    const runner = compiler.runner
    if (typeof runner !== 'string' || !runner || runner.trim() !== runner) {
      add('compiler.runner', 'Remove the override or supply a nonempty module name without surrounding whitespace.')
    } else {
      add('compiler.runner', 'Verify the override from the app root. Type-based guards do not test this module.')
    }
  }
  if (sharedRuntimeMode != null && (!sharedRuntime || sharedRuntimeMode !== 'split')) {
    add('sharedRuntimeMode', 'Use split with shared runtime enabled or omit the mode.')
  }
  if (sharedRuntime) {
    const prerender = config.mini?.prerender
    if (plugin || target !== 'weapp' || (config.framework || 'react') !== 'react' || type !== 'webpack5') {
      add('sharedRuntime', 'Disable shared runtime outside React Weapp Webpack 5 application builds.')
    }
    if (prerender && (typeof prerender !== 'object' || Object.keys(prerender).length)) {
      add('mini.prerender', 'Disable prerendering or omit shared runtime.')
    }
  }
  return { nodeRange, findings }
}
