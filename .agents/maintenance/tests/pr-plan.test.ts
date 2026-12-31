import assert from 'node:assert/strict'
import { test } from 'node:test'

import { testFile } from '../src/benchmark.ts'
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

test('changed Stencil E2E suites are required, while helpers and unrelated files stay out', () => {
  const e2e = 'packages/taro-components/__tests__/image.e2e.ts'
  const component = 'packages/taro-components/src/components/image/image.tsx'
  for (const files of [[e2e], [component, e2e]]) {
    const result = prPlan({ pr: { ...pr, files } })
    assert.ok(result.tests.selected.some(row => row.value === e2e && row.reasons.includes('changed-test')))
    assert.ok(!result.risk.reasons.includes('no-test-change'))
    assert.deepEqual(result.untested, [])
  }
  for (const other of [
    'packages/taro-components/__tests__/utils.ts',
    'packages/taro-components/src/image.e2e.ts',
    'packages/taro-h5/__tests__/image.e2e.ts'
  ]) assert.ok(!testFile.test(other), other)
})

test('platform API risk follows routing rules and excludes neighboring files, tests and documentation', () => {
  for (const file of ['packages/taro-platform-harmony/src/apis/device/clipboard.ts', 'packages/taro-platform-alipay/src/apis.ts']) {
    const result = prPlan({ pr: { ...pr, files: [file] } })
    assert.equal(result.risk.level, 'high', file)
    assert.ok(result.risk.reasons.includes('public-api'), file)
    assert.equal(result.risk.reasons.includes('incomplete-test-plan'), !result.tests.selected.length, file)
  }
  const files = [
    'packages/taro-platform-alipay/src/components.ts',
    'packages/taro-platform-harmony/src/apis/device/clipboard.spec.ts',
    'packages/taro-platform-harmony/src/apis/README.md'
  ]
  const adjacent = prPlan({ pr: { ...pr, files } })
  assert.ok(!adjacent.risk.reasons.includes('public-api'))
  assert.ok(!adjacent.risk.reasons.includes('incomplete-test-plan'))
})

test('a production change with no selected tests requires manual validation', () => {
  const result = prPlan({ pr: { ...pr, files: ['packages/unmatched/src/no-selection.ts'] } })
  assert.deepEqual(result.tests.selected, [])
  assert.ok(result.risk.reasons.includes('incomplete-test-plan'))
  assert.ok(result.checks.some(check => check.includes('manual validation')))
})

test('fixtures and automation neither create production risk nor cover a real source change', () => {
  const files = [
    'packages/taro-rn-runner/__tests__/mock/src/app.tsx',
    'packages/project-graph/src/__tests__/__mocks__/app-basic/app.config.ts',
    'packages/taro-cli/src/__tests__/fixtures/default/types/index.d.ts',
    'packages/taro-h5/__mocks__/platform.ts',
    '.agents/maintenance/src/report.ts'
  ]
  const fixtures = prPlan({ pr: { ...pr, files } })
  assert.equal(fixtures.risk.level, 'low')
  assert.deepEqual(fixtures.untested, [])
  const mixed = prPlan({ pr: { ...pr, files: [...files, 'packages/taro-rn-runner/src/index.ts'] } })
  assert.deepEqual(mixed.untested, ['packages/taro-rn-runner/'])
  assert.ok(mixed.risk.reasons.includes('no-test-change'))
  assert.ok(mixed.risk.reasons.includes('missing-evidence'))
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
  assert.ok(result.evidence)
  assert.equal(result.evidence.complete, true)
  assert.ok(!result.risk.reasons.includes('missing-evidence'))
  assert.ok(result.tests.selected.some(row => row.value === suite))
  assert.ok(!JSON.stringify(result).includes(from))
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('a test that is both a rename source and destination remains required', () => {
  const from = 'packages/taro-runtime/tests/previous.spec.ts'
  const to = 'packages/taro-runtime/tests/dom.spec.ts'
  const renames = [{ from, to: suite }, { from: suite, to }]
  const { tests } = prPlan({ pr: { ...pr, files: [from, suite, to], renames } })
  const required = [...tests.selected, ...tests.requiredGaps].filter(row => row.reasons.includes('changed-test'))
  assert.deepEqual(required.map(row => row.value).sort(), [suite, to])
})

test('a deleted suite still counts for ownership but cannot cover the package', () => {
  const deleted = ['packages/taro-runtime/tests/deleted.spec.ts', suite + '/previous.spec.ts']
  const plan = prPlan({ pr: { ...pr, files: [source, ...deleted] } }, '/packages/taro-runtime/tests/ @owner')
  assert.deepEqual(plan.reviewers, [{ handle: '@owner', owned: 2, contributed: 0 }])
  assert.ok(![...plan.tests.selected, ...plan.tests.requiredGaps].some(row => deleted.includes(row.value)))
  assert.deepEqual(plan.untested, ['packages/taro-runtime/'])
  assert.ok(plan.risk.reasons.includes('no-test-change'))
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

test('plain directory rules cover descendants and respect anchored path boundaries', () => {
  const files = ['docs', 'docs/deep/guide.md', 'docs-other/file.md', 'other/docs/guide.md']
  const reviewers = (rule: string) => prPlan({ pr: { ...pr, files } }, '* @all\n' + rule).reviewers
  const fallback = { handle: '@all', owned: 2, contributed: 0 }
  assert.deepEqual(reviewers('/docs @team'), [fallback, { handle: '@team', owned: 2, contributed: 0 }])
  assert.deepEqual(reviewers('/docs'), [fallback])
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
  assert.ok(report.evidence)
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
