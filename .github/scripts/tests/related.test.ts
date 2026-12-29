import assert from 'node:assert/strict'
import { test } from 'node:test'

import { rankRelated } from '../src/related.ts'

const repo = 'NervJS/taro'
const issue = { number: 42, title: '小程序启动时重复触发 onShow' }
const candidate = (number: number, title: string, body = '') => ({ number, title, body, type: 'Issue' as const })

test('same-repository references work in either direction and do not imply duplicate issues', () => {
  const body = 'See #8, nervjs/Taro#9, https://github.com/NervJS/taro/pull/10 and #99'
  const matches = rankRelated({ ...issue, body }, [
    { ...candidate(11, 'patch', 'Fixes #42'), type: 'PR' },
    { ...candidate(10, 'patch'), type: 'PR' },
    candidate(9, 'prior report'),
    candidate(8, 'discussion'),
    candidate(8, 'repeated result'),
    candidate(42, issue.title),
    candidate(-1, issue.title)
  ], repo)
  assert.deepEqual(matches.map(row => row.number), [8, 9, 10, 11])
  for (const match of matches) {
    assert.equal(match.score, 1)
    assert.ok(match.highConfidence && !match.possibleDuplicate)
    assert.deepEqual(match.reasons, ['reference'])
  }
})

test('foreign links, code examples, longer numbers and generic titles give no evidence', () => {
  const body = [
    'Other/repo#1 https://github.com/Other/repo/issues/2',
    'https://example.org/#3 and https://github.com/NervJS/taro-fork/pull/4',
    '`#5` and #61',
    '```css', '#7 { color: #111 }', '```'
  ].join('\n')
  const title = 'Taro 微信小程序编译报错'
  const candidates = Array.from({ length: 7 }, (_, index) => candidate(index + 1, title))
  assert.deepEqual(rankRelated({ ...issue, body, title }, candidates, repo), [])
})

test('distinctive Chinese and English title matches can suggest duplicates, PRs never do', () => {
  for (const title of [issue.title, 'useDidShow handler retains stale closure']) {
    const same = candidate(1, '[Bug] ' + title + '！')
    const pr = { ...candidate(2, 'fix: ' + title), type: 'PR' as const }
    const matches = rankRelated({ ...issue, title }, [pr, same], repo)
    assert.deepEqual(matches.map(row => row.number), [1, 2])
    assert.deepEqual(matches.map(row => row.possibleDuplicate), [true, false])
    assert.ok(matches.every(row => row.highConfidence && row.reasons.includes('title')))
  }
})

test('weak title overlap is available for review but cannot trigger an automatic suggestion', () => {
  const title = 'useDidShow handler retains stale closure'
  const [match] = rankRelated({ ...issue, title }, [candidate(7, 'useDidShow handler lost closure')], repo)
  assert.ok(match.score > 0 && match.score < 1)
  assert.ok(!match.highConfidence && !match.possibleDuplicate)
})

test('error codes plus stack paths survive OS and line changes without echoing input', () => {
  const body = 'TS2345\n    at init (C:\\private\\packages\\taro-runtime\\src\\dom\\element.ts:21:3)\n@maintainer'
  const candidates = [
    candidate(8, 'different error', 'TS2346 packages/taro-runtime/src/dom/element.ts:3:1'),
    candidate(9, 'other package', 'TS2345 packages/taro-runtime-extra/src/dom/element.ts:2:1'),
    candidate(10, 'same package', 'TS2345 in @tarojs/runtime'),
    candidate(11, 'matching stack', 'TS2345\n  at render (/secret/node_modules/@tarojs/runtime/dist/dom/element.js:7:2)'),
    candidate(12, 'unrelated', '@tarojs/runtime')
  ]
  const matches = rankRelated({ ...issue, body }, candidates, repo)
  assert.deepEqual(matches.filter(row => row.highConfidence).map(row => row.number), [11])
  assert.deepEqual(matches[0].reasons, ['error-code', 'stack-frame', 'package'])
  assert.ok(matches[0].possibleDuplicate)
  assert.ok(!matches.some(row => row.number === 9 || row.number === 12))
  assert.doesNotMatch(JSON.stringify(matches), /TS234|private|secret|maintainer|element|runtime|matching/)
})

test('common diagnostics and template boilerplate are not duplicate fingerprints', () => {
  for (const title of [
    'TypeError: Cannot read properties of undefined',
    'Cannot find module',
    'Unexpected token < in JSON at position 0',
    'Taro4 小程序编译时出现异常',
    'TS2345 in Taro project'
  ]) {
    const rows = rankRelated({ ...issue, title }, [candidate(1, title)], repo)
    assert.ok(!rows.some(row => row.highConfidence), title)
  }
})

test('property access errors leave only the distinctive words around the diagnostic', () => {
  for (const diagnostic of [
    "TypeError: Cannot read properties of undefined (reading 'map')",
    'Cannot read properties of null (reading "length")',
    "Cannot read property 'map' of undefined"
  ]) {
    assert.deepEqual(rankRelated({ ...issue, title: diagnostic }, [candidate(1, diagnostic)], repo), [])
    const [match] = rankRelated({ ...issue, title: issue.title + ' ' + diagnostic }, [candidate(1, issue.title)], repo)
    assert.ok(match?.highConfidence && match.possibleDuplicate)
  }
})

test('a target change matters even when the remaining title is identical', () => {
  const title = 'useDidShow callback fires twice'
  const rows = rankRelated({ ...issue, title: 'weapp ' + title }, [candidate(1, 'h5 ' + title)], repo)
  assert.ok(!rows.some(row => row.highConfidence))
})

test('hidden comments and fenced examples cannot create public issue references', () => {
  const body = ['~~~ts', '#9', '~~~', '<!-- template #8 -->', 'See #7'].join('\n')
  const matches = rankRelated({ ...issue, body }, [7, 8, 9].map(number => candidate(number, 'patch')), repo)
  assert.deepEqual(matches.map(row => row.number), [7])
})

test('incompatible platform or compiler selections block title-only duplicates but preserve references', () => {
  const form = (platform: string, compiler: string) => '### 相关平台\n- [x] ' + platform + '\n### 编译器\n' + compiler
  const source = { ...issue, body: form('微信小程序', 'Rspack') }
  for (const body of [form('Web 端（H5）', 'Rspack'), form('微信小程序', 'Vite'), form('微信小程序', 'Webpack 5')]) {
    const matches = rankRelated(source, [
      candidate(1, issue.title, body),
      candidate(2, issue.title, body + '\n### 问题描述\nSee #42'),
      candidate(3, issue.title, source.body)
    ], repo)
    assert.deepEqual(matches.filter(row => row.highConfidence).map(row => row.number), [2, 3])
    assert.deepEqual(matches.filter(row => row.possibleDuplicate).map(row => row.number), [3])
  }
})

test('overlap, unknown choices and compiler mentions in prose do not establish a conflict', () => {
  const source = { ...issue, body: '### 相关平台\n- [x] 微信小程序\n- [x] 京东小程序\n### 编译器\nRspack' }
  for (const body of [
    '### 相关平台\n- [x] Web 端（H5）\n- [x] 京东小程序',
    '### 相关平台\n- [x] 所有平台',
    '### 相关平台\n- [x] 所有小程序',
    '### 相关平台\n- [x] 新的平台',
    '### 相关平台\n- [x] 自定义平台',
    '### 编译器\nVite or Rspack',
    '### 编译器\n不确定或不适用',
    '### 问题描述\nVite failed on H5',
    '### 编译器\n_No response_\n### 问题描述\nVite'
  ]) {
    const [match] = rankRelated(source, [candidate(1, issue.title, body)], repo)
    assert.ok(match?.highConfidence && match.possibleDuplicate, body)
  }
  const mini = { ...issue, body: '### 相关平台\n- [x] 所有小程序' }
  const rows = rankRelated(mini, [candidate(1, issue.title, '### 相关平台\n- [x] Web 端（H5）')], repo)
  assert.ok(!rows.some(row => row.highConfidence || row.possibleDuplicate))
})
