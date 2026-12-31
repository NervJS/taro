import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseForm } from '../src/issue-form.ts'
import { buildSearchQuery } from '../src/issue-triage.ts'
import { formatComment, MISSING_INFO_MESSAGES, triagePlan } from '../src/triage-plan.ts'

test('buildSearchQuery scopes the query and caps keywords including unicode', () => {
  const q = buildSearchQuery('NervJS/taro', '[weapp] rspack: build fails (v4.3)')
  assert.equal(q, 'repo:NervJS/taro weapp rspack build fails v4.3')
  const long = buildSearchQuery('NervJS/taro', '微'.repeat(300))
  assert.ok(long.startsWith('repo:NervJS/taro 微') && long.length <= 256)
  assert.equal(buildSearchQuery('NervJS/taro', '!'), '')
  assert.doesNotMatch(buildSearchQuery('NervJS/taro', 'repo:other/project is:pr'), /repo:other|is:pr/)
})

const form = [
  '### Taro 版本', 'v4', '### 相关平台', '- [ ] Web 端（H5）', '- [X] 微信小程序',
  '### 复现步骤', '<!-- TODO -->', '### 复现链接', '_No response_',
  '### 开源贡献', '- [ ] [贡献指南](https://github.com/NervJS/taro/blob/main/CONTRIBUTING.md)',
  '### 环境信息', '```bash', 'Node: 22.22.3', '### 复现链接', 'https://private.invalid', '```'
].join('\r\n')

test('only labeled bugs get specific prompts, honoring placeholders, fenced headings and exact versions', () => {
  const issue = { number: 42, title: 'compile fails', body: form, labels: ['bug'] }
  const plan = (body = form, labels = issue.labels) => triagePlan({ repo: 'NervJS/taro', issue: { ...issue, labels, body } })
  assert.deepEqual(plan().missingInfo, ['version', 'reproduction', 'steps'])
  assert.deepEqual(plan(form, ['enhancement']).missingInfo, [])
  assert.deepEqual(plan(form, ['bug', 'enhancement']).missingInfo, [])
  assert.deepEqual(plan(form, []).missingInfo, [])
  const full = 'x'.repeat(4000) + '\n' + form.replace('Node:', '@tarojs/cli: 4.3.3\nNode:')
    .replace('_No response_', 'https://example.invalid/demo').replace('<!-- TODO -->', 'open page')
  assert.deepEqual(plan(full).missingInfo, [])
  assert.deepEqual(plan(full.replace('[X]', '[ ]')).missingInfo, ['platform'])
})

test('compiler field takes precedence over narrative and framework headings work in both templates', () => {
  const feature = '### 相关框架\nVue3\n### 功能描述\nVite watch fails'
  assert.deepEqual(parseForm(feature).compilers, ['vite'])
  assert.deepEqual(parseForm(feature).fields.framework, ['Vue3'])
  assert.deepEqual(parseForm(feature + '\n### 编译器\nWebpack 5').compilers, ['webpack5'])
  assert.deepEqual(parseForm(feature + '\n### 编译器\n不确定或不适用').compilers, [])
  assert.deepEqual(parseForm('### 使用框架\nReact\n### 相关领域\nWebpack runner').compilers, [])
})

test('fixed rendering excludes untrusted text, unknown fields, malformed numbers and duplicates', () => {
  assert.equal(formatComment({ related: [], missingInfo: [] }), '')
  const unsafe = '@all\n## Injected Heading\n[link](https://evil.example)'
  const comment = formatComment(JSON.parse(JSON.stringify({
    related: [123, 123, -1, 1.2, '456', { number: 456, reason: unsafe }],
    missingInfo: ['steps', 'steps', unsafe, '__proto__', 'constructor'],
    unknown: unsafe
  })))
  assert.match(comment, /### 可能相关的 Issue \/ PR\n- #123\n\n/)
  assert.match(comment, new RegExp(MISSING_INFO_MESSAGES.steps))
  assert.doesNotMatch(comment, /#456|https?:|@|Injected|quoted|constructor|undefined/)
})
