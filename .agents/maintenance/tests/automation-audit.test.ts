import assert from 'node:assert/strict'
import { test } from 'node:test'

import { automationAudit } from '../src/automation-audit.ts'

import type { Workflow } from '../src/automation-audit.ts'

const checkout = { uses: 'actions/checkout@v5', with: { 'persist-credentials': false } }
const permissions = { contents: 'read', issues: 'write' }
const templates = ['bug_report.yml', 'feature_request.yml']
const platforms = ['ASCF 元服务', '支付宝 IOT 小程序']
const form = { body: [{ id: 'platform', attributes: { options: platforms.map(label => ({ label })) } }] }

function fixtures () {
  const triage: Workflow = { permissions, jobs: { triage: { steps: [checkout] } } }
  const labeler: Workflow = {
    permissions,
    jobs: { label: { strategy: { matrix: { template: templates } }, steps: [checkout] } }
  }
  const review: Workflow = {
    permissions: { contents: 'read' },
    jobs: { review: { steps: [{ run: 'echo ok', env: { DETAILS: 'toJson(github.event.issue)' } }] } }
  }
  const label: { name?: string, keys: string[] } = { name: 'target', keys: platforms }
  return {
    'workflows/issue-triage.yml': triage,
    'workflows/issue-labeler.yml': labeler,
    'workflows/auto-review.yml': review,
    'advanced-issue-labeler.yml': {
      policy: [{ template: templates, section: [{ id: ['platform'], label: [label] }] }]
    },
    'ISSUE_TEMPLATE/bug_report.yml': form,
    'ISSUE_TEMPLATE/feature_request.yml': form
  }
}

const inspect = (files: Record<string, unknown>) => automationAudit(file => JSON.stringify(files[file]))

test('explicit permissions, private checkout and matching policies need no suggestions', () => {
  const files = fixtures()
  const triage = files['workflows/issue-triage.yml']
  triage.permissions = { ...permissions, models: 'read' }
  triage.jobs.triage.permissions = permissions
  assert.deepEqual(inspect(files), { advisory: true, findings: [] })
})

test('model defaults, inherited permissions and stored credentials surface without leaking values', () => {
  const files = fixtures()
  const triage = files['workflows/issue-triage.yml']
  triage.permissions = { ...permissions, models: 'read' }
  triage.jobs.triage.steps = [
    { uses: 'actions/checkout@v5' },
    { env: { TRIAGE_ENDPOINT: 'https://models.github.ai/inference/private', TRIAGE_MODEL_TOKEN: 'private' } }
  ]
  const report = inspect(files)
  assert.deepEqual(report.findings, [
    { scope: 'issue-triage', code: 'remove-models-permission' },
    { scope: 'issue-triage', code: 'disable-checkout-credentials' },
    { scope: 'issue-triage', code: 'remove-legacy-endpoint' }
  ])
  assert.doesNotMatch(JSON.stringify(report), /private|github\.ai/)
})

test('an existing feature policy needs an active route and each form needs matching platform keys', () => {
  const files = fixtures()
  const label = files['workflows/issue-labeler.yml'].jobs.label
  assert.ok(label.strategy?.matrix)
  label.strategy.matrix.template = [templates[0]]
  label.permissions = { issues: 'write' }
  files['advanced-issue-labeler.yml'].policy[0].section[0].label[0].keys = [platforms[0]]
  assert.deepEqual(inspect(files).findings, [
    { scope: 'issue-labeler', code: 'check-contents-read' },
    { scope: 'bug', code: 'map-alipay-iot' },
    { scope: 'feature', code: 'route-template' },
    { scope: 'feature', code: 'map-alipay-iot' }
  ])
})

test('a platform rule for one template cannot cover the other template', () => {
  const files = fixtures()
  const policy = files['advanced-issue-labeler.yml'].policy
  policy[0].template = [templates[0]]
  policy.push({ template: [templates[1]], section: [{ id: ['platform'], label: [{ keys: [platforms[1]] }] }] })
  assert.deepEqual(inspect(files).findings, [{ scope: 'feature', code: 'map-ascf' }])
})

test('title and commit approval, full context logs and floating actions produce fixed codes only', () => {
  const files = fixtures()
  const workflow = files['workflows/auto-review.yml']
  delete workflow.permissions
  workflow.jobs.review.steps = [
    { env: { PRIVATE: 'toJSON(github)' }, run: 'echo "$PRIVATE"' },
    { if: 'contains(github.event.pull_request.title, "secret")', uses: 'private/tool@master', with: { EVENT_TYPE: 'APPROVE' } },
    { if: 'contains(env.commit_msg, "secret")', with: { EVENT_TYPE: 'APPROVE' } }
  ]
  const report = inspect(files)
  assert.deepEqual(report.findings.map(row => row.code), [
    'declare-permissions', 'avoid-context-log', 'replace-master', 'avoid-title-approval', 'avoid-commit-approval'
  ])
  assert.doesNotMatch(JSON.stringify(report), /private|secret/i)
})

test('invalid YAML never echoes source excerpts', () => {
  assert.throws(() => automationAudit(() => 'private: ['), { message: 'Cannot inspect local automation configuration' })
})
