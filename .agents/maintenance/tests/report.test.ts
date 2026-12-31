import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { metrics, performanceReport, review } from '../src/checks.ts'
import { compatibility } from '../src/compatibility.ts'

const template = readFileSync(new URL('../../../.github/PULL_REQUEST_TEMPLATE.md', import.meta.url), 'utf8')
const pr = {
  number: 1,
  base: 'main',
  title: 'Fix watch rebuild',
  issues: [42],
  files: ['packages/taro-rspack-runner/src/index.mini.ts', 'packages/taro-runtime/src/index.ts', 'Cargo.toml'],
  body: template
}

test('route one PR to every matching review and ignore empty template hints', () => {
  const result = review({ pr })
  assert.deepEqual(result.areas, ['compiler', 'runtime', 'rust'])
  assert.deepEqual(result.missing, ['复现与预期', '验证范围', '验证命令', '验证结果', '未覆盖场景'])
  assert.equal(result.compared, 0)
  const body = template.replace('- **验证结果**', '- **验证结果** 4 passed')
  const updated = review({ pr: { ...pr, files: ['README.md'], body } })
  assert.deepEqual(updated.areas, [])
  assert.equal(updated.missing.length, 4)
  assert.ok(!updated.missing.includes('验证结果'))
})

test('ignore standalone PR placeholders while retaining explanations and later answers', () => {
  const body = [
    '- **复现与预期** TODO <!-- example -->',
    '- **验证范围**：待填写。',
    '- **验证命令** tBd',
    '- **验证结果** ...',
    '- **未覆盖场景** 待补充',
    '- **未覆盖场景** 真机未测，缺少设备',
    '- **验证结果** TODO appears in the rendered label'
  ].join('\r\n')
  assert.deepEqual(review({ pr: { ...pr, body } }).missing, ['复现与预期', '验证范围', '验证命令'])
})

test('overlap requires a shared file, same base and either a linked issue or a matching title', () => {
  const related = [
    { ...pr, number: 2, title: 'Another fix' },
    { ...pr, number: 3, title: ' FIX watch   rebuild ', issues: [] },
    { ...pr, number: 4, base: 'release' },
    { ...pr, number: 5, files: ['README.md'] },
    { ...pr, number: 6, issues: [], title: 'Unrelated change' }
  ]
  assert.deepEqual(review({ pr, related }).overlaps.map(item => item.number), [2, 3])
  assert.throws(() => review({ pr, related: [pr] }), /Repeated/)
})

test('review attempts and judged findings have separate denominators', () => {
  const data = [
    { pr: 1, id: 'a', status: 'completed', outcomes: ['useful', 'duplicate', 'dismissed', 'pending'] },
    { pr: 1, id: 'b', status: 'quota', outcomes: [] },
    { pr: 2, id: 'c', status: 'failed', outcomes: [] },
    { pr: 2, id: 'd', status: 'completed', outcomes: [] }
  ]
  const result = metrics(data)
  assert.equal(result.prs, 2)
  assert.equal(result.usefulRate, 1 / 3)
  assert.equal(result.duplicateRate, 1 / 3)
  assert.equal(result.quotaFailureRate, 1 / 4)
  assert.equal(metrics([]).quotaFailureRate, null)
  assert.equal(metrics([data[1]]).usefulRate, null)
  assert.throws(() => metrics([...data, data[0]]), /repeated/)
  assert.throws(() => metrics([{ ...data[1], status: 'constructor' }]), /Invalid review/)
  assert.throws(() => metrics([{ ...data[0], status: 'quota' }]), /Failed attempts/)
  assert.throws(() => metrics([{ ...data[0], outcomes: ['__proto__'] }]), /Invalid finding/)
  assert.throws(() => metrics([{ ...data[0], outcomes: ['unknown'] }]), /Invalid finding/)
})

const baseline = {
  revision: 'base',
  workload: 'weapp react watch',
  metric: 'rebuild',
  unit: 'ms',
  environment: 'local arm64 node24',
  samples: [101, 99, 100]
}
const candidate = { ...baseline, revision: 'head', samples: [125, 120, 115, 120] }
const comparison = { baseline, candidate, thresholdPercent: 10 }

test('compare medians with a caller-defined budget and keep ambiguous results inconclusive', () => {
  const result = performanceReport(comparison)
  assert.equal(result.deltaPercent, 20)
  assert.equal(result.result, 'possible regression')
  assert.equal(performanceReport({ ...comparison, thresholdPercent: 20 }).result, 'within budget')
  for (const samples of [[0, 0, 1], [100, 101, 130]]) {
    assert.equal(performanceReport({ ...comparison, baseline: { ...baseline, samples } }).result, 'inconclusive')
  }
})

test('reject incomparable workloads, missing samples and invalid measurements', () => {
  for (const key of ['workload', 'metric', 'unit', 'environment']) {
    assert.throws(() => performanceReport({ ...comparison, candidate: { ...candidate, [key]: 'different' } }))
  }
  for (const samples of [[1], [-1, 2, 3], [1, null, 3]]) {
    assert.throws(() => performanceReport({ ...comparison, candidate: { ...candidate, samples } }))
  }
  assert.throws(() => performanceReport({ ...comparison, candidate: baseline }))
  assert.throws(() => performanceReport({ ...comparison, thresholdPercent: -10 }))
})

test('preserve skips, failures and absent results without copying command output', () => {
  const log = [
    'Compiling',
    'PASS weapp react webpack5',
    'SKIP weapp react vite missing @vitejs/plugin-react',
    'FAIL weapp react rspack private path',
    'PASS qq vue3 rspack'
  ].join('\r\n')
  const table = compatibility(log, 'abcdef1')
  assert.ok(table.includes('| Weapp | .wxml | Verified | Blocked | Failed | Open | Open | Open |'))
  assert.ok(table.includes('| QQ | .qml | Open | Open | Open | Open | Open | Verified |'))
  assert.ok(!table.includes('private path'))
})

test('reject repeated cells, unknown targets, absent evidence and missing revisions', () => {
  const line = 'PASS weapp react vite'
  assert.throws(() => compatibility(line + '\n' + line, 'abcdef1'), /Repeated/)
  assert.throws(() => compatibility('PASS unknown react vite', 'abcdef1'), /Invalid/)
  assert.throws(() => compatibility('Starting', 'abcdef1'), /No compare-mini/)
  assert.throws(() => compatibility('constructor weapp react vite', 'abcdef1'), /No compare-mini/)
  assert.throws(() => compatibility(line), /SHA/)
})
