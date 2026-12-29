import assert from 'node:assert/strict'
import { test } from 'node:test'

import { prPlan } from '../src/pr-plan.ts'

const source = 'packages/taro-runtime/src/dom/class-list.ts'
const suite = 'packages/taro-runtime/tests/class.spec.ts'
const api = 'packages/taro/types/api/payment/index.d.ts'
const body = ['复现与预期', '验证范围', '验证命令', '验证结果', '未覆盖场景'].map(field => '- **' + field + '** private').join('\n')
const pr = { number: 42, title: 'fix: private detail', base: 'main', issues: [1], files: [source], body, author: '@author' }
const evidence = {
  case: 'private',
  command: 'private',
  environment: 'private',
  assertion: 'private',
  control: 'private',
  before: { revision: 'a', status: 'assertion-failed', observed: 'private', control: 'passed' },
  after: { revision: 'b', status: 'passed', observed: 'private', control: 'passed' }
}

test('public and shared paths need regression checks even when the PR description is filled in', () => {
  const result = prPlan({
    pr: { ...pr, files: [source, api] },
    related: [{ ...pr, number: 43 }]
  })
  assert.equal(result.advisory, true)
  assert.equal(result.risk.level, 'high')
  assert.ok(result.risk.reasons.includes('public-api'))
  assert.ok(result.risk.reasons.includes('shared-dependency'))
  assert.ok(result.risk.reasons.includes('no-test-change'))
  assert.ok(result.risk.reasons.includes('missing-evidence'))
  assert.deepEqual(result.overlaps, [43])
  assert.deepEqual(result.missing, [])
  assert.ok(result.tests.selected.length)
  assert.ok(result.checks.length)
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('both sides of a rename guide review, only the current test is suggested', () => {
  const from = 'packages/taro-h5/__tests__/base/index.test.ts'
  const result = prPlan({
    pr: { ...pr, body: '- **验证命令** TODO', evidence, renames: [{ from, to: suite }] },
    codeowners: '* @all\n/packages/taro-runtime/ @org/runtime @author\n/packages/taro-h5/ @org/h5',
    contributions: [
      { author: '@contributor', files: [from, source] },
      { author: '@contributor', files: [source] },
      { author: '@author', files: [suite] },
      { author: '@unrelated', files: ['README.md'] }
    ]
  }, null)
  assert.deepEqual(result.reviewers, [
    { handle: '@org/runtime', owned: 2, contributed: 0 },
    { handle: '@org/h5', owned: 1, contributed: 0 },
    { handle: '@contributor', owned: 0, contributed: 2 }
  ])
  assert.ok(result.missing.includes('验证命令'))
  assert.equal(result.evidence.complete, true)
  assert.ok(!result.risk.reasons.includes('missing-evidence'))
  assert.ok(result.tests.selected.some(row => row.value === suite))
  assert.ok(!JSON.stringify(result).includes(from))
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('documentation stays low risk and an ownerless rule clears earlier matches', () => {
  const report = prPlan({
    pr: { ...pr, title: 'docs: update', files: ['docs/topic.md'] },
    codeowners: '* @all\n/docs/'
  }, null)
  assert.equal(report.risk.level, 'low')
  assert.deepEqual(report.reviewers, [])
  assert.deepEqual(report.tests.selected, [])
  assert.equal(report.evidence, null)
})

test('local rules override supplied ownership and team aliases are deduplicated', () => {
  const report = prPlan({
    pr: { ...pr, files: ['topic.md', 'docs/topic.md'] },
    codeowners: '* @fallback'
  }, '*.md @docs\n/docs/*.md @local/team @Local/Team @AUTHOR')
  assert.deepEqual(report.reviewers, [
    { handle: '@docs', owned: 1, contributed: 0 },
    { handle: '@local/team', owned: 1, contributed: 0 }
  ])
})

test('tests from another package and partial evidence keep the gaps visible', () => {
  const report = prPlan({
    pr: { ...pr, files: [api, suite], evidence: { ...evidence, before: {} } }
  })
  assert.deepEqual(report.untested, ['packages/taro/'])
  assert.ok(report.risk.reasons.includes('no-test-change'))
  assert.ok(report.risk.reasons.includes('missing-evidence'))
  assert.ok(report.evidence.gaps.includes('before.revision'))
  assert.doesNotMatch(JSON.stringify(report), /private/)
})

test('large changes keep the complete risk assessment and request smaller test selections', () => {
  const files = Array.from({ length: 51 }, (_, index) => 'packages/taro-rspack-runner/src/' + index + '.ts')
  const report = prPlan({ pr: { ...pr, files } })
  assert.equal(report.tests.split, true)
  assert.deepEqual(report.tests.selected, [])
  assert.ok(report.risk.reasons.includes('incomplete-test-plan'))
  const expanded = prPlan({ pr: { ...pr, files: [...files, api] } })
  assert.ok(expanded.risk.reasons.includes('public-api'))
})

test('unsafe paths and reviewer data never surface in recommendations', () => {
  for (const path of ['../secrets', '/tmp/private', 'C:\\private', 'user@example.com']) {
    assert.throws(() => prPlan({ pr: { ...pr, renames: [{ from: path, to: source }] } }))
  }
  assert.throws(() => prPlan({ pr, contributions: [{ author: 'user@example.com', files: [source] }] }))
  const result = prPlan({ pr: { ...pr, files: ['README.md'] }, codeowners: '* owner@example.com @team # private' }, null)
  assert.deepEqual(result.reviewers, [{ handle: '@team', owned: 1, contributed: 0 }])
  assert.doesNotMatch(JSON.stringify(result), /private|example.com/)
})
