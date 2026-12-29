import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildSearchQuery,
  formatComment,
  MISSING_INFO_MESSAGES,
  sanitizeDecision,
  truncateText
} from '../src/issue-triage.ts'

test('truncateText caps long issue bodies without altering short text', () => {
  assert.equal(truncateText('short body', 50), 'short body')
  const truncated = truncateText('a'.repeat(100), 20)
  assert.ok(truncated.startsWith('a'.repeat(20)))
  assert.ok(truncated.endsWith('...(truncated)'))
})

test('buildSearchQuery strips punctuation and bounds keywords without excluding by search qualifier', () => {
  const q = buildSearchQuery('NervJS/taro', '[weapp] rspack: build fails (v4.3)')
  assert.equal(q, 'repo:NervJS/taro weapp rspack build fails v4.3')
  const long = buildSearchQuery('NervJS/taro', '微'.repeat(300))
  assert.ok(long.startsWith('repo:NervJS/taro 微') && long.length <= 256)
  assert.equal(buildSearchQuery('NervJS/taro', '!'), '')
})

test('sanitizeDecision enforces label whitelist, candidate numbers, and missingInfo enum', () => {
  const decision = sanitizeDecision(
    {
      labels: ['T-weapp', 'A-runner', 'unknown-label', 'bug', 'V-4', 'F-react', 'A-cli'],
      related: [
        123,
        { number: 456, reason: 'ignored free text [link](https://evil.example) @admin' },
        123,
        999
      ],
      missingInfo: ['taro-version', 'minimal-repro', 'taro-version', 'unknown-code', 'https://evil.example @team'],
      extraField: 'should be ignored'
    },
    ['bug'],
    new Set([123, 456])
  )
  assert.deepEqual(decision.labels, ['T-weapp', 'A-runner', 'V-4', 'F-react'])
  assert.deepEqual(decision.related, [123, 456])
  assert.deepEqual(decision.missingInfo, ['taro-version', 'minimal-repro'])
})

test('formatComment uses fixed templates and never leaks model free text, links, mentions, or markdown', () => {
  assert.equal(formatComment({ related: [], missingInfo: [] }), '')

  const decision = sanitizeDecision(
    {
      related: [
        { number: 123, reason: '参见 https://evil.example @maintainer\n## Injected Heading' },
        999
      ],
      missingInfo: [
        'reproduction-steps',
        '请点击 [这里](https://evil.example) 并 @all\n> quoted'
      ],
      unknown: 'https://evil.example @everyone'
    },
    [],
    new Set([123])
  )

  const comment = formatComment(decision)
  assert.match(comment, /### 可能相关的 Issue \/ PR\n- #123\b/)
  assert.match(comment, new RegExp(MISSING_INFO_MESSAGES['reproduction-steps']))
  assert.doesNotMatch(comment, /#999/)
  assert.doesNotMatch(comment, /https?:\/\//)
  assert.doesNotMatch(comment, /@/)
  assert.doesNotMatch(comment, /Injected Heading/)
  assert.doesNotMatch(comment, /quoted/)
})

test('sanitizeDecision rejects legacy free-form missingInfo string', () => {
  const decision = sanitizeDecision(
    {
      related: [],
      missingInfo: '请访问 https://evil.example 联系 @admin'
    },
    [],
    new Set([123])
  )
  assert.deepEqual(decision.missingInfo, [])
  assert.equal(formatComment(decision), '')
})
