import assert from 'node:assert/strict'
import { test } from 'node:test'

import { releaseDraft } from '../src/release-draft.ts'

const range = { branch: '4.x', previous: 'v4.1.0', candidate: 'v4.1.1' }
const change = { base: '4.x', merged: true, inRange: true, reverted: false, title: 'fix(h5): restore scrolling' }

test('release notes group explicit evidence, put migrations first and link only supplied PRs', () => {
  const prs = [
    { ...change, number: 4, title: 'perf: cache runtime imports' },
    { ...change, number: 3, labels: ['bug'] },
    { ...change, number: 2, title: '支持微信小程序新接口', labels: ['enhancement'] },
    { ...change, number: 1, title: 'feat(cli)!: replace the legacy flag', migration: 'Use the new flag' }
  ]
  const result = releaseDraft({ ...range, prs })
  assert.equal(result.completenessVerified, false)
  assert.deepEqual(result.review, [])
  assert.deepEqual(result.excluded, [])
  assert.deepEqual(result.included, [1, 2, 3, 4])
  assert.match(result.draft, /Breaking changes.*Use the new flag.*Features.*支持微信小程序新接口.*Fixes.*restore scrolling.*Performance.*cache runtime imports/s)
  for (const number of result.included) assert.ok(result.draft.includes(`[#${number}](https://github.com/NervJS/taro/pull/${number})`))
  assert.deepEqual(releaseDraft({ ...range, prs: [...prs].reverse() }), result)
})

test('only an effective revert in the same range can cancel a change', () => {
  const prs = [
    { ...change, number: 1 },
    { ...change, number: 2, reverts: 1, title: 'revert: restore scrolling' },
    { ...change, number: 3, reverted: true },
    { ...change, number: 4, merged: false, reverts: 7 },
    { ...change, number: 5, base: 'main', reverts: 7 },
    { ...change, number: 6, inRange: false, reverts: 7 },
    { ...change, number: 7 },
    { ...change, number: 8, title: 'ci: update check' }
  ]
  const result = releaseDraft({ ...range, prs })
  assert.deepEqual(result.included, [7])
  assert.deepEqual(result.excluded.map(row => row.number), [1, 2, 3, 4, 5, 6, 8])
  assert.deepEqual(result.review, [])
  assert.doesNotMatch(result.draft, /Features|Breaking changes|Performance/)
})

test('a revert of a previously released change remains visible for review', () => {
  const revert = { ...change, number: 2, title: 'revert: restore scrolling', reverts: 1 }
  for (const prs of [[revert], [{ ...change, number: 1, inRange: false }, revert]]) {
    const result = releaseDraft({ ...range, prs })
    assert.deepEqual(result.review, [{ number: 2, reason: 'unresolved-revert' }])
    assert.ok(!result.excluded.some(row => row.number === 2))
  }
})

test('backports appear once with all supporting PRs, even if the original is outside the range', () => {
  const prs = [
    { ...change, number: 1, base: 'main' },
    { ...change, number: 2, backportOf: 1 },
    { ...change, number: 3, backportOf: 1 }
  ]
  const { draft, included } = releaseDraft({ ...range, prs })
  assert.equal(draft.match(/restore scrolling/g)?.length, 1)
  assert.deepEqual(included, [2, 3])
  assert.match(draft, /#2.*#3/)
  assert.doesNotMatch(draft, /#1/)
})

test('a conflicting backport cannot silently change the original classification', () => {
  const prs = [
    { ...change, number: 1 },
    { ...change, number: 2, backportOf: 1 },
    { ...change, number: 3, backportOf: 1, title: 'feat(h5): restore scrolling' }
  ]
  const { draft, review } = releaseDraft({ ...range, prs })
  assert.equal(draft, '')
  assert.deepEqual(review, prs.map(({ number }) => ({ number, reason: 'check-backport' })))
})

test('uncertain inclusion, classification, migration and numerical performance claims stay out of the draft', () => {
  const prs = [
    { ...change, number: 1, merged: undefined },
    { ...change, number: 2, inRange: undefined },
    { ...change, number: 3, base: undefined },
    { ...change, number: 4, reverted: undefined },
    { ...change, number: 5, title: 'unknown' },
    { ...change, number: 6, labels: ['feature'] },
    { ...change, number: 7, labels: ['breaking change'] },
    { ...change, number: 8, title: 'perf: 20% faster' },
    { ...change, number: 9, title: 'revert: unknown target' },
    { ...change, number: 10, title: 'docs: describe a new feature', labels: ['feature'] }
  ]
  const { draft, review } = releaseDraft({ ...range, prs })
  assert.equal(draft, '')
  assert.deepEqual(review.map(row => row.number), prs.map(row => row.number))
})

test('untrusted titles, migration steps and arbitrary metadata cannot inject Markdown or mentions', () => {
  const prs = [
    ...['@private', '[private](https://invalid)', 'plain\n## private', 'www.private.test', '<private>', 'private\u202e', '#123'].map((text, i) => ({
      ...change, number: i + 1, title: 'fix: ' + text
    })),
    { ...change, number: 8, title: 'fix!: rename option', migration: '@private' },
    { ...change, number: 9, labels: ['@private'], body: 'private' }
  ]
  const result = releaseDraft({ ...range, prs })
  assert.deepEqual(result.included, [9])
  assert.doesNotMatch(JSON.stringify(result), /private|#123|invalid/)
})

test('reject ambiguous ranges, malformed fields and duplicate PR numbers', () => {
  const pr = { ...change, number: 1 }
  assert.throws(() => releaseDraft({ ...range, candidate: range.previous, prs: [pr] }))
  assert.throws(() => releaseDraft({ ...range, branch: '', prs: [pr] }))
  assert.throws(() => releaseDraft({ ...range, prs: [pr, pr] }))
  assert.throws(() => releaseDraft({ ...range, prs: [{ ...pr, number: -1 }] }))
  assert.throws(() => releaseDraft({ ...range, prs: [{ ...pr, backportOf: 1 }] }))
  assert.throws(() => releaseDraft({ ...range, prs: [{ ...pr, reverts: 0 }] }))
})
