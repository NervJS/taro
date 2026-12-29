import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildDiff, lifecycle, normalizePath, routes, watchAssets } from '../src/build-checks.ts'
import { runnerMatrix } from '../src/runners.ts'

test('two raw logs retain absent, skipped and failed cells and separate runner overrides', () => {
  const input = (revision: string, log: string) => ({ revision, log, environment: 'node24' })
  const baseline = input('a123456', 'LOADED weapp react vite custom\nPASS weapp react vite\nPASS weapp react rspack')
  const candidate = input('b123456', 'LOADED weapp react vite @tarojs/vite-runner\nPASS weapp react vite\nFAIL weapp react rspack\nSKIP weapp react webpack5')
  const { rows, regressions } = runnerMatrix({ baseline, candidate })
  assert.ok(rows[0].before && rows[0].after)
  assert.equal(rows[0].before.statuses.webpack5, 'Open')
  assert.equal(rows[0].after.statuses.webpack5, 'Blocked')
  assert.equal(rows[0].after.statuses.rspack, 'Failed')
  assert.equal(regressions, 1)
  const failure = { ...candidate, log: 'FAIL weapp react vite' }
  assert.equal(runnerMatrix({ baseline, candidate: failure }).regressions, 1)
  assert.ok(rows[0].changes.some(change => change.kind === 'different-module'))
})

test('normalize roots and drive letters while preserving protocol, package order and wrong references', () => {
  const plugin = 'plugin://demo/card'
  const baseline = {
    root: '/tmp/a',
    entries: ['/tmp/a/app.js', 'home.js'],
    components: { card: '/tmp/a/card', plugin },
    subpackages: [{ root: 'pkg', independent: true, entries: ['a', 'b'], dependencies: ['pkg/runtime.js'] }]
  }
  const candidate = {
    ...structuredClone(baseline),
    root: 'C:\\out',
    entries: ['c:\\out\\app.js', 'home.js'],
    components: { card: 'C:\\out\\card', plugin }
  }
  assert.ok(buildDiff({ baseline, candidate }).matched)
  assert.equal(normalizePath(plugin, '/app'), plugin)
  candidate.entries.pop()
  candidate.components.card = 'D:\\out\\card'
  candidate.subpackages[0].entries.reverse()
  candidate.subpackages[0].dependencies.push('runtime.js')
  const result = buildDiff({ baseline, candidate })
  assert.deepEqual(result.changed, ['entries', 'components', 'subpackages'])
  assert.deepEqual(result.missing, ['home.js'])
  assert.deepEqual(result.references, ['card'])
  assert.deepEqual(result.leaks, [{ root: 'pkg', path: 'runtime.js' }])
  assert.deepEqual(result.after.subpackages[0].entries, ['b', 'a'])
})

test('two edits of each asset expose stale second emissions', () => {
  const theme = ['start', 'one', 'two'].map(source => ({ source, emitted: source }))
  const icon = structuredClone(theme)
  assert.ok(watchAssets({ theme, icon }).matched)
  icon[2].emitted = 'one'
  assert.equal(watchAssets({ theme, icon }).rows.at(-1)?.status, 'stale')
  const missing = [...icon.slice(0, 2), { source: 'two', emitted: null }]
  assert.equal(watchAssets({ theme, icon: missing }).rows.at(-1)?.status, 'missing')
  assert.throws(() => watchAssets({ theme, icon: [] }))
})

test('keep the router query and inner anchor and compare remount and hot events', () => {
  const runs = ['multi', 'browser', 'hash'].map((mode, i) => ({
    mode,
    pathname: i ? '/page' : '/page.html',
    query: '?q=%23',
    anchor: '#part',
    observed: ['/page.html', '/page', '/#/page'][i] + '?q=%23#part'
  }))
  assert.ok(routes({ runs }).rows.every(row => row.matched))
  runs[2].observed = '/#/page?q=%23'
  assert.equal(routes({ runs }).rows[2].matched, false)
  const events = ['mount', 'unmount', 'mount', 'hot-update']
  assert.deepEqual(lifecycle({ react: events, vue3: events.slice(0, 3) }).map(row => row.mismatch), [null, 3])
})
