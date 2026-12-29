import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildSearchQuery,
  formatComment,
  sanitizeDecision,
  truncateText
} from '../src/issue-triage.ts'

test('truncateText caps long issue bodies without altering short text', () => {
  assert.equal(truncateText('short body', 50), 'short body')
  const truncated = truncateText('a'.repeat(100), 20)
  assert.ok(truncated.startsWith('a'.repeat(20)))
  assert.ok(truncated.endsWith('...(truncated)'))
})

test('buildSearchQuery strips punctuation and excludes current issue', () => {
  const q = buildSearchQuery('NervJS/taro', '[weapp] rspack: build fails (v4.3)', 19797)
  assert.equal(q, 'repo:NervJS/taro weapp rspack build fails v4.3 -issue:19797')
  assert.equal(buildSearchQuery('NervJS/taro', '!', 1), '')
})

test('sanitizeDecision enforces label whitelist, deduplication, and candidate bounds', () => {
  const decision = sanitizeDecision(
    {
      labels: ['T-weapp', 'A-runner', 'unknown-label', 'bug', 'V-4', 'F-react', 'A-cli'],
      related: [
        { number: 123, reason: '同样是 weapp rspack 构建问题' },
        { number: 999, reason: '不在候选列表中的幻觉编号' }
      ],
      missingInfo: '  请补充 taro info 输出。  '
    },
    ['bug'],
    new Set([123, 456])
  )
  assert.deepEqual(decision.labels, ['T-weapp', 'A-runner', 'V-4', 'F-react'])
  assert.deepEqual(decision.related, [{ number: 123, reason: '同样是 weapp rspack 构建问题' }])
  assert.equal(decision.missingInfo, '请补充 taro info 输出。')
})

test('formatComment omits empty sections and returns empty string when nothing to post', () => {
  assert.equal(formatComment({ related: [], missingInfo: '' }), '')
  const comment = formatComment({
    related: [{ number: 123, reason: '相关构建问题' }],
    missingInfo: '请补充最小复现步骤。'
  })
  assert.match(comment, /#123：相关构建问题/)
  assert.match(comment, /请补充最小复现步骤。/)
})
