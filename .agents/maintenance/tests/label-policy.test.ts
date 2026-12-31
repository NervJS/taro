import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { labelPolicyId, loadLabelPolicy, templates } from '../src/label-policy.ts'

const platforms = ['ASCF 元服务', '支付宝 IOT 小程序']
const fields = { version: [], framework: ['React'], platform: platforms, area: [] }
const source = JSON.stringify({
  policy: [
    {
      template: [templates.bug, templates.feature],
      section: [{
        id: ['framework'],
        label: [
          { name: 'F-react', keys: ['React'] }, { name: 'F-vue', keys: ['Vue'] }
        ]
      }]
    },
    { template: [templates.bug], section: [{ id: ['platform'], label: [{ name: 'T-test', keys: [platforms[0]] }] }] }
  ]
})

test('the local revision fingerprints the exact policy source used for label planning', () => {
  const bytes = readFileSync(new URL('../../../.github/advanced-issue-labeler.yml', import.meta.url))
  assert.equal(labelPolicyId(), createHash('sha256').update(bytes).digest('hex'))
  const original = loadLabelPolicy(() => source)
  const updated = loadLabelPolicy(() => source.replace('T-test', 'T-other'))
  assert.notEqual(original.id, updated.id)
  assert.deepEqual(original.plan(fields, ['bug']).selected, ['T-test'])
  assert.deepEqual(updated.plan(fields, ['bug']).selected, ['T-other'])
})

test('audit and plan share platform coverage even when a template spans policy entries', () => {
  const policy = loadLabelPolicy(() => source)
  const bug = policy.plan(fields, ['bug', 'F-vue'])
  assert.deepEqual(bug.labels, { template: templates.bug, suggested: ['T-test'], conflicts: ['framework'] })
  assert.deepEqual(bug.unmapped, ['alipay-iot'])
  assert.deepEqual(policy.unmapped(templates.bug, [...platforms, 'unknown', ...platforms]), bug.unmapped)
  const feature = policy.plan(fields, ['enhancement'])
  assert.deepEqual(feature.labels.suggested, ['F-react'])
  assert.deepEqual(feature.unmapped, ['ascf', 'alipay-iot'])
  assert.deepEqual(policy.unmapped(templates.feature, platforms), feature.unmapped)
  assert.deepEqual(policy.plan(fields, ['bug', 'enhancement']).labels, { template: null, suggested: [], conflicts: ['type'] })
  assert.deepEqual(policy.plan(fields, []).labels, { template: null, suggested: [], conflicts: [] })
})

test('single-choice conflicts are detected across split sections of a template', () => {
  const policy = ['React', 'Vue'].map(name => ({
    template: [templates.bug], section: [{ id: ['framework'], label: [{ name, keys: [name] }] }]
  }))
  const rules = loadLabelPolicy(() => JSON.stringify({ policy }))
  assert.deepEqual(rules.plan(fields, ['bug', 'Vue']).labels, {
    template: templates.bug, conflicts: ['framework'], suggested: []
  })
})

test('reader, YAML and policy shape errors do not expose source contents', () => {
  for (const read of [
    () => { throw new Error('private file path') },
    () => 'policy: [private source',
    () => 'policy: private',
    () => source.replace('["React"]', '"private"')
  ]) assert.throws(() => loadLabelPolicy(read), { message: 'Cannot load local label policy' })
})
