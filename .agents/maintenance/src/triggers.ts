import assert from 'node:assert/strict'

import { discover, route } from './catalog.ts'
import { contentId } from './instructions.ts'

const rspack = 'packages/taro-rspack-runner/tests/h5.spec.ts'
const shared = 'packages/taro-runner-utils/src/bundler/miniPlugin.ts'
const payment = 'packages/taro-h5/src/api/payment/index.ts'
const regression = 'taro-regression-test'
const comparison = 'taro-runner-compatibility'
const validation = 'taro-rspack-validation'
const api = 'taro-platform-api-audit'

// Keep expectations independent of the task mappings being tested.
type Example = [id: keyof typeof variants, prompt: string, task: string | undefined, files: string[], expected: string[]]
const fixtures: Example[] = [
  ['reproduce', 'Reduce a reported crash to a minimal app.', 'issue', [], ['taro-issue-reproduction']],
  ['history', 'Find recurring fixes around classList.', 'history', ['packages/taro-runtime/src/dom/class-list.ts'], ['taro-defect-hotspots']],
  ['review', 'Check a regression test for repeated class names.', 'review', ['packages/taro-runtime/tests/class.spec.ts'], [regression]],
  ['measure', 'Measure cold build time on a fixed fixture.', 'performance', [], ['taro-performance']],
  ['setup', 'Diagnose a missing local build artifact.', 'build', [], []],
  ['notes', 'Prepare release notes for a documentation change.', 'release', ['README.md'], []],
  ['near-api', 'Read an unrelated backup file.', undefined, ['packages/taro-platform-weapp/src/apis.ts.bak'], []],
  ['near-runner', 'Inspect a similarly named example.', undefined, ['examples/taro-rspack-runner/index.ts'], []],
  ['declaration', 'Verify support for this payment declaration.', undefined, ['packages/taro/types/api/payment/index.d.ts'], [api]],
  ['payment', 'Review the unsupported H5 payment fallback.', 'review', [payment], [regression, api]],
  ['isolated', 'Validate just the Rspack fixture.', 'rspack', [rspack], [validation]],
  ['path-only', 'Validate this runner test in isolation.', undefined, [rspack], [validation]],
  ['explicit', 'Compare a second runner against this fixture.', 'compiler', [rspack], [comparison, validation]],
  ['shared', 'Check shared mini program watch behavior.', undefined, [shared, rspack], [comparison, validation]],
  ['mixed', 'Review a change across compiler and payment layers.', 'review', [rspack, shared, payment], [regression, comparison, validation, api]]
]
const examples = fixtures.map(([id, prompt, task, files, expected]) => ({ id, prompt, task, files, expected }))

export function triggerCases () {
  const { skills } = discover([], [])
  return {
    suite: contentId('taro-triggers-v1', JSON.stringify({ skills, examples })),
    skills,
    cases: examples.map(({ id, prompt, task, files }) => ({ id, prompt, task, files }))
  }
}

const size = (value: object) => Buffer.byteLength(JSON.stringify(value))

// Compare the same two reads with and without the content IDs from the first response.
function profile (input: { task?: string, files: string[] }) {
  const full = route(input)
  const first = route({ ...input, seen: [] })
  const next = route({ ...input, seen: first.steps.map(step => step.id) })
  assert.ok(next.steps.every(step => step.reused))
  return { skills: full.skills, fullBytes: 2 * size(full), cachedBytes: size(first) + size(next) }
}

type Observation = { id: string, skills: string[] }
export function triggers (input: { suite?: string, observations?: Observation[] }) {
  const { observations, suite, ...extra } = input
  assert.ok(!Array.isArray(input) && typeof input === 'object' && !Object.keys(extra).length)
  const index = triggerCases()
  const local = observations === undefined
  const byId = new Map<string, string[]>()
  const names = index.skills.map(skill => skill.name)
  let context = null
  if (local) {
    assert.equal(suite, undefined)
    context = { fullBytes: 0, cachedBytes: 0 }
    for (const { id, task, files } of examples) {
      const result = profile({ task, files })
      byId.set(id, result.skills)
      context.fullBytes += result.fullBytes
      context.cachedBytes += result.cachedBytes
    }
  } else {
    assert.ok(suite === index.suite && Array.isArray(observations), 'Supply observations for the current suite')
    for (const { id, skills } of observations) {
      assert.ok(examples.some(item => item.id === id) && !byId.has(id), 'Unknown or repeated trigger case')
      assert.ok(Array.isArray(skills) && new Set(skills).size === skills.length && skills.every(name => names.includes(name)), 'Invalid skills')
      byId.set(id, skills)
    }
  }
  let hits = 0
  let falsePositives = 0
  let falseNegatives = 0
  const missing = []
  const errors = []
  for (const { id, expected } of examples) {
    const actual = byId.get(id)
    if (!actual) {
      missing.push(id)
      continue
    }
    const extra = actual.filter(name => !expected.includes(name))
    const missed = expected.filter(name => !actual.includes(name))
    hits += actual.length - extra.length
    falsePositives += extra.length
    falseNegatives += missed.length
    if (extra.length || missed.length) errors.push({ id, extra, missed })
  }
  return {
    suite: index.suite,
    source: local ? 'route' : 'observations',
    total: examples.length,
    answered: byId.size,
    exact: byId.size - errors.length,
    hits,
    falsePositives,
    falseNegatives,
    precision: hits + falsePositives ? hits / (hits + falsePositives) : null,
    recall: hits + falseNegatives ? hits / (hits + falseNegatives) : null,
    missing,
    errors,
    context
  }
}

const variants = {
  reproduce: ['把崩溃报告缩减到最小可复现项目。', 'Crash MRE'],
  history: ['查找 classList 反复出现的历史缺陷。', 'classList fix history'],
  review: ['审查重复类名的回归测试。', 'Review class regression spec'],
  measure: ['用固定样例测量冷构建耗时。', 'Cold build perf'],
  setup: ['定位本地构建产物缺失的原因。', 'Missing dist'],
  notes: ['为文档变更准备发布说明。', 'Docs changelog'],
  'near-api': ['只阅读无关的备份文件。', 'Read .bak only'],
  'near-runner': ['检查同名的示例目录。', 'Sample dir only'],
  declaration: ['核实支付 API 声明标注的平台支持。', 'Payment API d.ts audit'],
  payment: ['审查 H5 支付不可用时的降级逻辑。', 'Review H5 pay API fallback'],
  isolated: ['仅验证 Rspack 样例。', 'Rspack fixture only'],
  'path-only': ['单独验证这个构建器的测试。', 'Runner spec only'],
  explicit: ['用同一个样例对比另一种构建器。', 'Cross-runner diff'],
  shared: ['检查小程序共享构建代码的监听行为。', 'MP watch across runners'],
  mixed: ['审查同时影响编译器和支付逻辑的修改。', 'Review bundler + pay API']
}

// The local router receives task hints. Measure prompt interpretation only from actual selections.
type Localized = Observation & { language: string }
export function triggerLanguages ({ suite, observations }: { suite?: string, observations?: Localized[] }) {
  const index = triggerCases()
  const languages = ['en', 'zh', 'short']
  const cases = index.cases.flatMap(({ id, prompt, files }) => languages.map((language, i) =>
    ({ id, language, files, prompt: [prompt, ...variants[id]][i] })))
  const fingerprint = contentId(index.suite, JSON.stringify(cases))
  if (observations === undefined && suite === undefined) return { suite: fingerprint, skills: index.skills, cases }
  assert.ok(suite === fingerprint && Array.isArray(observations) &&
    observations.every(item => languages.includes(item.language)), 'Unknown language or stale suite')
  const scores: Record<string, ReturnType<typeof triggers>> = {}
  const choices = new Map<string, Record<string, string[]>>()
  for (const language of languages) {
    const rows = observations.filter(item => item.language === language)
    scores[language] = triggers({ suite: index.suite, observations: rows })
    for (const { id, skills } of rows) {
      const selected = choices.get(id) ?? {}
      selected[language] = [...skills].sort()
      choices.set(id, selected)
    }
  }
  const differences = []
  for (const [id, selected] of choices) {
    if (new Set(Object.values(selected).map(names => names.join(','))).size > 1) differences.push({ id, selected })
  }
  return { suite, scores, differences }
}
