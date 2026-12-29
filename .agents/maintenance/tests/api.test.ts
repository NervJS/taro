import assert from 'node:assert/strict'
import { test } from 'node:test'

import { apiAudit, apiReport } from '../src/api.ts'

test('trace exact TaroStatic members, browser exports and dynamic Weapp hints separately', () => {
  const report = apiReport({
    apis: ['batchSetStorage', 'showShareMenu', 'getLocation', 'getRenderer', 'request',
      'getUserProfile', 'lanDebug', 'canIUse', 'getItem', '__proto__', 'canIUse']
  })
  const { rows } = report
  assert.equal(report.runtimeVerified, false)
  assert.equal(rows.length, 10)
  const [storage, share, location, renderer, request, profile, excluded, canIUse, privateHelper, unknown] = rows
  assert.deepEqual(storage.declarations[0].supported, ['weapp', 'h5'])
  assert.match(storage.declarations[0].at, /types\/api\/storage\/index\.d\.ts:\d+$/)
  assert.equal(storage.h5.kind, 'function')
  assert.ok(storage.h5.at)
  assert.match(storage.h5.at, /taro-h5\/src\/api\/storage\/index\.ts:\d+$/)
  assert.equal(share.h5.kind, 'stub')
  assert.equal(share.review.includes('capability-key-with-stub'), share.h5.capabilityKey === true)
  assert.ok(!share.declarations[0].supported.includes('h5'))
  assert.ok(share.weapp.condition)
  assert.match(share.weapp.condition, /weapp\/src\/apis\.ts:/)
  assert.match(share.weapp.promiseLists[0], /shared\/src\/native-apis\.ts:/)
  assert.ok(location.h5.at)
  assert.match(location.h5.at, /location\/getLocation\.ts:/)
  assert.ok(report.weappSources.dispatch)
  assert.match(report.weappSources.dispatch, /weapp\/src\/apis\.ts:/)
  assert.match(renderer.weapp.assignments[0], /weapp\/src\/apis\.ts:/)
  assert.match(request.weapp.assignments[0], /shared\/src\/native-apis\.ts:/)
  assert.match(profile.weapp.promiseLists[0], /weapp\/src\/apis-list\.ts:/)
  assert.ok(excluded.weapp.exclusion)
  assert.match(excluded.weapp.exclusion, /weapp\/src\/apis\.ts:/)
  assert.ok(canIUse.h5.at)
  assert.match(canIUse.h5.at, /taro-platform-h5\/src\/runtime\/apis\/index\.ts:/)
  for (const row of [privateHelper, unknown]) {
    assert.equal(row.h5.kind, 'unresolved')
    assert.deepEqual(row.declarations, [])
    assert.ok(row.review.includes('no-public-declaration-found'))
  }
})

test('reject malformed requests, paths and oversized batches before resolving modules', () => {
  for (const apis of [null, 'request', [], [1], ['../request'], ['$(whoami)'], ['a'.repeat(101)], Array(51).fill('getEnv')]) {
    assert.throws(() => apiReport({ apis }), /API identifiers/)
  }
})

test('audit distinct public names once and replay bounded samples with the focused API report', () => {
  const audit = apiAudit()
  assert.equal(audit.runtimeVerified, false)
  assert.ok(audit.declared > 50 && audit.declared <= audit.inspected)
  assert.equal(audit.inspected, Object.values(audit.h5Kinds).reduce((sum, count) => sum + count, 0))
  assert.ok(audit.flagged > 0 && audit.flagged <= audit.inspected)
  assert.ok(audit.groups.some(group => group.count > group.examples.length))
  const apis = audit.groups.flatMap(group => group.examples.map(example => example.name))
  const { rows } = apiReport({ apis })
  for (const { reason, count, examples } of audit.groups) {
    assert.equal(examples.length, Math.min(count, 5))
    assert.equal(new Set(examples.map(item => item.name)).size, examples.length)
    for (const sample of examples) {
      const row = rows.find(item => item.name === sample.name)
      assert.ok(row, sample.name)
      assert.ok(row.review.includes(reason))
      assert.equal(row.declarations[0]?.at, sample.declaration)
      assert.equal(row.h5.at, sample.h5)
    }
  }
})
