import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

import { main } from '../../../.github/scripts/src/issue-triage.ts'
import { planComment } from '../src/intake.ts'
import { labelPolicyId } from '../src/label-policy.ts'

const root = new URL('../../../', import.meta.url)
const Ajv = createRequire(createRequire(import.meta.url).resolve('eslint'))('ajv')
const validate = new Ajv().compile(JSON.parse(readFileSync(new URL('.agents/schemas/preview-response.schema.json', root), 'utf8')))
const repo = 'NervJS/taro'
const issue = { number: 42, title: 'build fails', body: '### 使用框架\nReact\n### 问题描述\nSee #8 #9 private-data', labels: ['bug'] }
const candidates = Array.from({ length: 9 }, (_, i) => ({
  repo, number: i + 8, title: 'private-data', type: 'Issue', body: i === 8 ? 'Fixes #42' : ''
}))
const snapshot = { repo, issue, candidates }
const request = (report, input) => ({ version: 1, dryRun: true, report, input })

function run (args, data, status = 0) {
  const child = spawnSync(process.execPath, ['.agents/maintenance/src/report.ts', ...args], {
    cwd: root,
    input: JSON.stringify(data),
    encoding: 'utf8',
    env: { ...process.env, TRIAGE_AI_ENABLED: 'true', GITHUB_TOKEN: 'private-data', TRIAGE_MODEL_TOKEN: 'private-data' }
  })
  assert.equal(child.status, status, child.stderr)
  assert.equal(child.stderr, '')
  assert.doesNotMatch(child.stdout, /private-data|api\.github\.com|@team/)
  const result = JSON.parse(child.stdout)
  assert.ok(validate(result), JSON.stringify(validate.errors))
  return result
}

test('all four offline plans agree across CLI and JSON, including version and source', () => {
  const pr = { number: 12, title: 'docs: typo', base: 'main', body: 'private-data', files: ['README.md'], issues: [] }
  const input = { runner: 'rust', data: 'running 1 test\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out;', exitCode: 0 }
  const provenance = { source: 'github', ruleVersion: 2, ruleOrder: [8, 9], modelStatus: 'applied', ranking: 'model', search: 'available' }
  for (const [name, data] of Object.entries({
    'issue-plan': snapshot,
    'pr-plan': { pr },
    'test-summary': input,
    'triage-replay': { cases: [{ ...snapshot, aiOrder: [9, 8], confirmedRelated: [9], provenance }] }
  })) {
    const plan = run(['--dry-run', name, '-'], data)
    assert.deepEqual(plan, run(['--json'], request(name, data)))
    assert.equal(plan.dryRun, true)
    assert.equal(plan.provenance.ruleVersion, name === 'issue-plan' || name === 'triage-replay' ? 2 : 1)
    if (name !== 'issue-plan') assert.deepEqual(plan.publication.writes, [])
    if (name === 'triage-replay') {
      assert.equal(plan.provenance.labelPolicyId, labelPolicyId())
      assert.equal(plan.result.comparison.netHits, 1)
    }
    if (name === 'test-summary') assert.equal(plan.result.status, 'passed')
    if (name === 'pr-plan') assert.equal(plan.result.number, 12)
  }
})

test('a local issue snapshot and GitHub dry run prepare the same comment without delegating label writes', async () => {
  const preview = run(['--dry-run', 'issue-plan', '-'], snapshot)
  assert.equal(preview.provenance.labelPolicyId, labelPolicyId())
  assert.deepEqual(preview.result.labels.suggested, ['F-react'])
  assert.equal(preview.publication.writes.length, 1)
  const github = await main({
    ISSUE_NUMBER: '42', GITHUB_REPOSITORY: repo, TRIAGE_READ_TOKEN: 'reader', TRIAGE_DRY_RUN: 'true'
  }, async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://api.github.com')
    assert.equal(init?.method ?? 'GET', 'GET')
    if (url.pathname === '/search/issues') {
      assert.equal(url.searchParams.get('per_page'), '9')
      return Response.json({
        incomplete_results: false,
        items: candidates.map(row => ({ ...row, repository_url: url.origin + '/repos/' + repo }))
      })
    }
    return Response.json(url.pathname.endsWith('/comments') ? [] : issue)
  })
  assert.deepEqual(github?.publication, preview.publication)
  assert.deepEqual(github?.related, [8, 9])
  assert.equal(github?.provenance.ruleVersion, preview.provenance.ruleVersion)
  const previousComment = { id: 77, digest: preview.publication.digest }
  const repeated = run(['--dry-run', 'issue-plan', '-'], { ...snapshot, previousComment })
  assert.equal(repeated.publication.reason, 'unchanged')
  assert.deepEqual(repeated.publication.writes, [])
  const changed = run(['--dry-run', 'issue-plan', '-'], { ...snapshot, candidates: [], previousComment })
  assert.equal(changed.publication.reason, 'update')
  assert.equal(changed.publication.writes[0].commentId, 77)
  const partial = run(['--dry-run', 'issue-plan', '-'], { ...snapshot, previousComment, search: 'incomplete' })
  assert.deepEqual(partial.result.related, [])
  assert.equal(partial.publication.reason, 'search-unavailable')
  assert.deepEqual(partial.publication.writes, [])
  assert.equal(partial.publication.digest, previousComment.digest)
  const resumed = run(['--dry-run', 'issue-plan', '-'], {
    ...snapshot, candidates: [], previousComment: { id: previousComment.id, digest: partial.publication.digest }
  })
  assert.deepEqual(resumed.publication, changed.publication)
  const empty = run(['--dry-run', 'issue-plan', '-'], { repo, issue: { ...issue, labels: [] } })
  assert.equal(empty.publication.reason, 'empty')
  assert.equal(empty.publication.digest, null)
  const noMatches = { related: [], missingInfo: [] }
  assert.equal(planComment(42, noMatches, previousComment).digest, previousComment.digest)
  assert.equal(planComment(42, noMatches, { id: 77, digest: 'invalid' }).digest, null)
  assert.throws(() => planComment(42, { related: [8, 9], missingInfo: [] }, undefined, 'available', [8, 100]))
})

test('unsupported reports, command injection and incomplete records are rejected without echoing input', () => {
  for (const payload of [
    { ...request('issue-plan', snapshot), dryRun: false },
    request('issue-plan', { ...snapshot, publish: true }),
    request('issue-plan', { ...snapshot, previousComment: { id: 77, digest: 'private-data' } }),
    request('pr-plan', { pr: issue }),
    request('test-summary', { runner: 'jest', data: 'private-data' }),
    request('triage-replay', { cases: [{ ...snapshot, provider: 'private-data' }] }),
    request('unknown', {}),
    request('__proto__', {})
  ]) {
    const result = run(['--json'], payload, 1)
    assert.deepEqual(result, { version: 1, ok: false, error: 'report-failed' })
  }
  run(['--dry-run', 'issue-plan', '-', '--publish'], snapshot, 1)
})
