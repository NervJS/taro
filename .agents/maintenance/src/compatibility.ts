import assert from 'node:assert/strict'
import { stripVTControlCharacters } from 'node:util'

import { templates } from '../../skills/taro-runner-compatibility/scripts/mini-targets.ts'

const columns = ['react webpack5', 'react vite', 'react rspack', 'vue3 webpack5', 'vue3 vite', 'vue3 rspack']
const states = new Map([['PASS', 'Verified'], ['SKIP', 'Blocked'], ['FAIL', 'Failed']])

export function comparisonCells (log: string, revision?: string) {
  assert.match(revision ?? '', /^[0-9a-f]{7,40}$/i, 'Supply the tested Git SHA')
  const results = new Map<string, string>()
  for (const line of stripVTControlCharacters(log).split(/\r?\n/)) {
    const [status, target, framework, runner, ...detail] = line.trim().split(/\s+/)
    const state = states.get(status)
    if (!state) continue
    const column = framework + ' ' + runner
    assert.ok(Object.hasOwn(templates, target) && columns.includes(column), 'Invalid comparison result')
    assert.ok(status !== 'PASS' || !detail.length, 'Unexpected PASS details')
    const key = target + ' ' + column
    assert.ok(!results.has(key), 'Repeated case ' + key)
    results.set(key, state)
  }
  assert.ok(results.size, 'No compare-mini results found')
  return results
}

export function compatibility (log: string, revision?: string) {
  const results = comparisonCells(log, revision)
  const rows = [
    'Mini program production builds at `' + revision + '`', '',
    '| Target | Template | React Webpack 5 | React Vite | React Rspack | Vue 3 Webpack 5 | Vue 3 Vite | Vue 3 Rspack |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |'
  ]
  for (const [target, extension] of Object.entries(templates)) {
    const cells = columns.map(column => results.get(target + ' ' + column) ?? 'Open')
    const name = ['qq', 'tt', 'jd'].includes(target) ? target.toUpperCase() : target[0].toUpperCase() + target.slice(1)
    rows.push('| ' + [name, '.' + extension, ...cells].join(' | ') + ' |')
  }
  return rows.join('\n')
}
