import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { issuePlan } from '../src/issue-plan.ts'
import { triageMetrics } from '../src/triage-metrics.ts'
import { loadYaml } from '../src/workspace-deps.ts'

const root = new URL('../../../', import.meta.url)
const repo = 'NervJS/taro'
const body = [
  '### Taro 版本', 'v4', '### 使用框架', 'React', '### 相关领域', '高阶组件',
  '### 编译器', 'Rspack', '### 相关平台', '- [X] 微信小程序', '- [ ] 所有平台',
  '- [x] 京东小程序', '- [x] ASCF 元服务', '- [x] 支付宝 IOT 小程序',
  '### 问题描述', 'Vite formerly worked. /private/packages/taro-platform-qq/src/foo.ts',
  '@tarojs/plugin-platform-weapp @tarojs/plugin-platform-alipay-unknown'
].join('\n')
const issue = { number: 42, title: 'build fails', body, labels: ['bug', 'T-weapp'] }

test('missing and conflicting issue types keep known coverage gaps without applying a template', () => {
  for (const labels of [[], ['bug', 'enhancement']]) {
    const plan = issuePlan({ repo, issue: { ...issue, labels } })
    assert.deepEqual(plan.labels, { template: null, suggested: [], conflicts: labels.length ? ['type'] : [] })
    assert.deepEqual(plan.platforms.selected, [])
    assert.deepEqual(plan.platforms.unmapped, ['ascf', 'alipay-iot'])
    assert.equal(plan.comment, '')
  }
})

test('issue plan reads policy, distinguishes selected and new labels and never echoes untrusted text', () => {
  const plan = issuePlan({ repo, issue })
  assert.deepEqual(plan.labels, {
    template: 'bug_report.yml', suggested: ['V-4', 'T-jd', 'F-react', 'A-components-advanced'], conflicts: []
  })
  assert.deepEqual(plan.compilers, ['rspack'])
  assert.deepEqual(plan.platforms, {
    selected: ['T-weapp', 'T-jd'], unmapped: ['ascf', 'alipay-iot'], packageHints: ['qq', 'weapp']
  })
  assert.doesNotMatch(JSON.stringify(plan), /private|@tarojs|Vite/)
})

test('feature forms route separately, preserve maintainer decisions and do not solicit bug details', () => {
  const feature = { ...issue, labels: ['enhancement', 'F-vue3', 'A-cli'], body: body.replace('使用框架', '相关框架') }
  const plan = issuePlan({ repo, issue: feature })
  assert.deepEqual(plan.labels, {
    template: 'feature_request.yml', suggested: ['T-weapp', 'T-jd'], conflicts: ['framework', 'area']
  })
  assert.equal(plan.comment, '')
  const existing = issuePlan({ repo, issue: { ...issue, labels: ['bug', 'V-3'] } })
  assert.deepEqual(existing.labels.conflicts, ['version'])
  assert.ok(!existing.labels.suggested.includes('V-4'))
})

test('CLI accepts only same-repository candidates and considers supplied PR subjects', () => {
  const candidates = [
    { repo: 'Other/taro', number: 5, title: 'Fixes #42', type: 'PR' },
    { repo, number: 42, title: 'Fixes #42', type: 'Issue' },
    { repo, number: 7, title: 'unrelated', type: 'Issue', commits: ['Fixes #42'] },
    { repo, number: 8, title: 'patch', type: 'PR', commits: ['fix(runtime): fixes #42 private-value'] }
  ]
  const text = execFileSync(process.execPath, ['.agents/maintenance/src/report.ts', 'issue-plan', '-'], {
    cwd: root, input: JSON.stringify({ repo, issue, candidates }), encoding: 'utf8'
  })
  assert.deepEqual(JSON.parse(text).related, [8])
  assert.doesNotMatch(text, /private-value|#42|Other/)
})

test('both checked-in templates expose the same optional compiler values and supported headings', () => {
  type Field = { id: string, attributes: { label: string, options?: unknown[] }, validations?: { required?: boolean } }
  const yaml = loadYaml()
  for (const name of ['feature_request', 'bug_report']) {
    const file = new URL('.github/ISSUE_TEMPLATE/' + name + '.yml', root)
    const template: { body: Field[], labels: string[] } = yaml.load(readFileSync(file, 'utf8'))
    const fields = new Map(template.body.map(field => [field.id, field]))
    assert.equal(fields.size, template.body.length)
    const compiler = fields.get('compiler')
    const framework = fields.get('framework')
    assert.ok(compiler && framework)
    assert.equal(compiler.attributes.label, '编译器')
    assert.ok(!compiler.validations?.required)
    assert.deepEqual(compiler.attributes.options, ['Rspack', 'Vite', 'Webpack 5', '不确定或不适用'])
    const form = '### ' + framework.attributes.label + '\nVue3'
    const result = issuePlan({ repo, issue: { ...issue, labels: template.labels, body: form } })
    assert.deepEqual(result.labels.suggested, ['F-vue3'])
  }
})

test('reviewed sets separate corrections, hits, omissions and pending cases', () => {
  const result = triageMetrics({
    observations: [
      { number: 1, labels: ['T-h5', 'F-react', 'T-h5'], confirmedLabels: ['F-react'], related: [2, 3], confirmedRelated: [2, 4, 5], prompts: ['useful', 'falsePositive'] },
      { number: 2, labels: ['F-vue3'], related: [1], prompts: ['pending'] }
    ]
  })
  assert.equal(result.issues, 2)
  assert.equal(result.labels.correctionRate, 0.5)
  assert.equal(result.labels.pending, 1)
  assert.equal(result.related.precision, 0.5)
  assert.equal(result.related.recall, 1 / 3)
  assert.equal(result.related.missed, 2)
  assert.equal(result.prompts.falsePositiveRate, 0.5)
  assert.equal(result.prompts.pending, 1)
  const pending = triageMetrics({ observations: [{ number: 1, labels: ['x'], related: [2], prompts: ['pending'] }] })
  assert.equal(pending.labels.correctionRate, null)
  assert.equal(pending.related.precision, null)
  assert.equal(pending.prompts.falsePositiveRate, null)
  assert.equal(triageMetrics({ observations: [{ number: 1, related: [2], confirmedRelated: [] }] }).related.precision, 0)
  assert.throws(() => triageMetrics({ observations: [{ number: 1 }, { number: 1 }] }))
  assert.throws(() => triageMetrics({ observations: [{ number: 1, confirmedRelated: [1] }] }))
})

test('precise versions use the corresponding major policy and resolved dependency versions count as evidence', () => {
  const plan = issuePlan({ repo, issue: { ...issue, body: '### Taro 版本\n4.3.3' } })
  assert.deepEqual(plan.labels.suggested, ['V-4'])
  assert.equal(plan.checks.version, true)
  const range = '### 环境信息\n@tarojs/cli: ^4.0.0'
  const checked = (body: string) => issuePlan({ repo, issue: { ...issue, body } }).checks.version
  assert.equal(checked(range), false)
  assert.equal(checked('### 环境信息\ntaro-ui: 3.1.1 => 3.1.1'), false)
  assert.equal(checked('### 环境信息\n@tarojs/taro-h5: ^4.0.0 => 4.3.3'), false)
  assert.equal(checked('### 环境信息\nTaro CLI 4.3.3 environment info'), true)
  assert.equal(checked(range + ' => 4.3.3'), true)
  assert.equal(checked(range + '\nReact: ^18.0.0 => 18.2.0'), false)
})
