import assert from 'node:assert/strict'
import { posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

type Build = {
  root: string
  entries: string[]
  components: Record<string, string>
  subpackages: { root: string, independent: boolean, entries: string[], dependencies: string[] }[]
}
type Asset = { source: string, emitted: string | null }
type Route = { mode: string, pathname: string, query: string, anchor: string, observed: string }

const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0
const paths = (value: unknown) => Array.isArray(value) && value.every(text)

export function normalizePath (value: string, root: string) {
  assert.ok(text(value) && text(root))
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value
  const clean = (path: string) => posix.normalize(path.replaceAll('\\', '/')).replace(/\/$/, '')
  const path = clean(value)
  const prefix = clean(root) + '/'
  const windows = /^[a-z]:\//i.test(prefix)
  return (windows ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix)) ? path.slice(prefix.length) : path
}

function snapshot ({ root, entries, components, subpackages }: Build) {
  assert.ok(text(root) && paths(entries) && components && typeof components === 'object' && !Array.isArray(components) && Array.isArray(subpackages))
  const normalize = (value: string) => normalizePath(value, root)
  const packages = subpackages.map(group => {
    assert.ok(paths(group.entries) && paths(group.dependencies) && typeof group.independent === 'boolean')
    return {
      root: normalize(group.root),
      independent: group.independent,
      entries: group.entries.map(normalize),
      dependencies: group.dependencies.map(normalize)
    }
  })
  assert.equal(new Set(packages.map(item => item.root)).size, packages.length)
  return {
    entries: entries.map(normalize),
    components: Object.fromEntries(Object.entries(components).map(([name, path]) => [name, normalize(path)])),
    subpackages: packages
  }
}

export function buildDiff ({ baseline, candidate }: { baseline: Build, candidate: Build }) {
  const before = snapshot(baseline)
  assert.ok(before.entries.length, 'Expected a baseline entry')
  const after = snapshot(candidate)
  const fields = ['entries', 'components', 'subpackages'] as const
  const changed = fields.filter(key => !isDeepStrictEqual(before[key], after[key]))
  const missing = before.entries.filter(entry => !after.entries.includes(entry))
  const references = [...new Set([...Object.keys(before.components), ...Object.keys(after.components)])]
    .filter(key => before.components[key] !== after.components[key])
  const leaks = after.subpackages.filter(group => group.independent).flatMap(group =>
    group.dependencies.filter(path => !path.startsWith(group.root + '/') && !path.startsWith('plugin://'))
      .map(path => ({ root: group.root, path })))
  return { before, after, changed, missing, references, leaks, matched: !changed.length && !leaks.length }
}

// The caller supplies observations in chronological order, including the initial copy.
export function watchAssets ({ theme, icon }: { theme: Asset[], icon: Asset[] }) {
  const rows: (Asset & { asset: string, index: number, status: 'unchanged-input' | 'missing' | 'matched' | 'stale' })[] = []
  for (const [asset, rounds] of Object.entries({ theme, icon })) {
    assert.ok(Array.isArray(rounds) && rounds.length >= 3, 'Supply initial state and two edits per asset')
    rounds.forEach(({ source, emitted }, index) => {
      assert.ok(text(source) && (emitted === null || text(emitted)))
      const status = index && source === rounds[index - 1].source ? 'unchanged-input'
        : emitted === null ? 'missing' : emitted === source ? 'matched' : 'stale'
      rows.push({ asset, index, source, emitted, status })
    })
  }
  return { rows, matched: rows.every(row => row.status === 'matched') }
}

export function routes ({ runs }: { runs: Route[] }) {
  const modes = ['multi', 'hash', 'browser']
  const rows = runs.map(({ mode, pathname, query, anchor, observed }) => {
    assert.ok(modes.includes(mode) && text(pathname) && pathname.startsWith('/') && text(observed))
    assert.ok(text(query) && query.startsWith('?') && text(anchor) && anchor.startsWith('#'))
    // Supply the expected page pathname including the configured .html suffix for MPA.
    const expected = (mode === 'hash' ? '/#' : '') + pathname + query + anchor
    return { mode, expected, matched: observed === expected }
  })
  return { rows, missing: modes.filter(mode => !rows.some(row => row.mode === mode)) }
}

export function lifecycle ({ react, vue3 }: { react: string[], vue3: string[] }) {
  const expected = ['mount', 'unmount', 'mount', 'hot-update']
  return Object.entries({ react, vue3 }).map(([framework, events]) => {
    assert.ok(paths(events))
    const first = expected.findIndex((event, i) => event !== events[i])
    const mismatch = first >= 0 ? first : events.length > expected.length ? expected.length : null
    return { framework, events, expected, mismatch }
  })
}
