import assert from 'node:assert/strict'
import { test } from 'node:test'

import { main, MISSING_INFO_MESSAGES } from '../src/issue-triage.ts'

const env = { GITHUB_REPOSITORY: 'NervJS/taro', GITHUB_TOKEN: 'test-token', ISSUE_NUMBER: '42' }
const repoUrl = 'https://api.github.com/repos/NervJS/taro'
const issueUrl = repoUrl + '/issues/42'
const modelUrl = 'https://models.github.ai/inference/chat/completions'
const searchUrl = 'https://api.github.com/search/issues'
const completion = (content: unknown) => Response.json({ choices: [{ message: { content } }] })

// All requests, including writes, end here. Never consult the process environment.
function scenario (model: () => Response, failAt = '', issue = {}) {
  const requests: { url: string, method: string, body: string, auth: string | null, redirect?: string }[] = []
  const request: typeof fetch = async (input, init) => {
    const url = String(input)
    requests.push({
      url,
      auth: new Headers(init?.headers).get('Authorization'),
      redirect: init?.redirect,
      method: init?.method ?? 'GET',
      body: String(init?.body ?? '')
    })
    if (url.split('?')[0] === failAt) return new Response('untrusted response', { status: 403 })
    if (url === issueUrl) return Response.json({ title: 'rn build', body: 'x'.repeat(5000), labels: [{ name: 'bug' }, 'T-rn'], ...issue })
    if (url.startsWith(searchUrl + '?')) {
      return Response.json({
        items: [
          { number: 42, repository_url: repoUrl, title: 'self' },
          { number: 9, repository_url: repoUrl, title: 'related', state: 'open', pull_request: {} },
          { number: 10, repository_url: repoUrl + '-other', title: 'foreign repository' }
        ]
      })
    }
    if (url === modelUrl) return model()
    if (url === issueUrl + '/labels' || url === issueUrl + '/comments') return Response.json({})
    throw new Error('Unexpected request')
  }
  return { run: (options = {}) => main({ ...env, ...options }, request), requests }
}

test('main publishes only new labels and a fixed comment from same-repository candidates', async () => {
  const attack = '@team\n## injected\n[link](https://example.invalid)'
  const { run, requests } = scenario(() => completion(JSON.stringify({
    labels: ['bug', 'T-rn', 'A-runner', 'A-runner', attack],
    related: [42, 10, 999, { number: 9, reason: attack }, 9],
    missingInfo: [attack, 'minimal-repro', 'minimal-repro'],
    comment: attack
  })))
  await run()
  assert.deepEqual(requests.map(r => [r.method, r.url.split('?')[0]]), [
    ['GET', issueUrl], ['GET', searchUrl], ['POST', modelUrl],
    ['POST', issueUrl + '/labels'], ['POST', issueUrl + '/comments']
  ])
  assert.equal(new URL(requests[1].url).searchParams.get('q'), 'repo:NervJS/taro rn build')
  const prompt = JSON.parse(JSON.parse(requests[2].body).messages[1].content)
  assert.deepEqual(prompt.candidates, [{ number: 9, title: 'related', type: 'PR', state: 'open' }])
  assert.deepEqual(prompt.existingLabels, ['bug', 'T-rn'])
  assert.ok(prompt.body.endsWith('...(truncated)'))
  assert.deepEqual(new Set(prompt.allowedMissingInfo), new Set(Object.keys(MISSING_INFO_MESSAGES)))
  assert.deepEqual(JSON.parse(requests[3].body), { labels: ['A-runner'] })
  assert.deepEqual(JSON.parse(requests[4].body), {
    body: [
      '### 可能相关的 Issue / PR\n- #9',
      '### 补充信息建议\n- ' + MISSING_INFO_MESSAGES['minimal-repro'],
      '<sub>由轻量分拣助手自动生成，仅供参考。</sub>'
    ].join('\n\n')
  })
})

test('main skips invalid or unavailable model responses without retrying or writing', async t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const invalidResponses = [
    () => completion('{"labels":["A-cli"],'),
    () => new Response('not JSON'),
    () => completion({ labels: ['A-cli'] }),
    () => completion('null'),
    () => completion('[]'),
    () => Response.json({ choices: [] }),
    () => Response.json({ choices: { 0: { message: { content: '{"labels":["A-cli"]}' } } } }),
    () => new Response('unavailable', { status: 429 }),
    () => { throw new DOMException('Timeout', 'TimeoutError') },
    () => { throw new Error('network error with untrusted content') }
  ]
  for (const model of invalidResponses) {
    const { run, requests } = scenario(model)
    await run()
    assert.deepEqual(requests.map(r => r.url.split('?')[0]), [issueUrl, searchUrl, modelUrl])
  }
  assert.equal(warn.mock.callCount(), invalidResponses.length)
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map(call => call.arguments)), /untrusted|test-token|not JSON/)
})

test('main makes no writes when the model supplies no usable fields', async () => {
  const { run, requests } = scenario(() => completion('{"labels":["bug"],"related":[42],"missingInfo":"free text"}'))
  await run()
  assert.equal(requests.length, 3)
})

test('GitHub read and publication failures remain visible and stop further writes', async () => {
  for (const url of [issueUrl, issueUrl + '/labels', issueUrl + '/comments']) {
    const { run, requests } = scenario(() => completion('{"labels":["A-cli"],"related":[9]}'), url)
    await assert.rejects(run(), { message: 'GitHub API ' + new URL(url).pathname + ' failed: 403' })
    assert.equal(requests.at(-1)?.url.split('?')[0], url)
  }
})

test('search failures only disable related suggestions', async t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const { run, requests } = scenario(() => completion('{"labels":["A-cli"],"related":[9],"missingInfo":["minimal-repro"]}'), searchUrl)
  await run()
  assert.equal(warn.mock.callCount(), 1)
  assert.deepEqual(JSON.parse(JSON.parse(requests[2].body).messages[1].content).candidates, [])
  assert.equal(requests[3].url, issueUrl + '/labels')
  assert.match(requests[4].body, /最小复现/)
  assert.doesNotMatch(requests[4].body, /#9/)
})

test('only GitHub Models may receive the repository token and redirects are disabled', async t => {
  t.mock.method(console, 'warn', () => {})
  for (const endpoint of ['http://models.github.ai/', 'https://models.github.ai.example.org/', 'https://models.github.ai@other.example.org/', modelUrl + '?other', 'bad']) {
    const { run, requests } = scenario(() => completion('{}'))
    await assert.rejects(run({ TRIAGE_ENDPOINT: endpoint }), /endpoint/i)
    assert.equal(requests.length, 0)
  }
  const url = 'https://example.org/inference'
  for (const [endpoint, token] of [['http://example.org', 'separate'], [url, env.GITHUB_TOKEN]]) {
    const blocked = scenario(() => completion('{}'))
    await assert.rejects(blocked.run({ TRIAGE_ENDPOINT: endpoint, TRIAGE_MODEL_TOKEN: token }), /endpoint/i)
    assert.equal(blocked.requests.length, 0)
  }
  const other = scenario(() => completion('{}'))
  await other.run({ TRIAGE_ENDPOINT: url, TRIAGE_MODEL_TOKEN: 'separate' })
  assert.equal(other.requests.at(-1)?.url, url)
  assert.equal(other.requests.at(-1)?.auth, 'Bearer separate')
  assert.ok(other.requests.every(r => r.redirect === 'error'))
  const github = scenario(() => completion('{}'))
  await github.run()
  assert.equal(github.requests[2].auth, 'Bearer test-token')
})

test('missing fields require an existing bug label and are checked against the full report', async () => {
  for (const issue of [
    { labels: ['enhancement'] },
    { body: 'x'.repeat(4000) + '\n### Taro 版本\n\nv4\n### 复现链接\nhttps://github.com/example/demo' }
  ]) {
    const { run, requests } = scenario(() => completion('{"missingInfo":["taro-version","minimal-repro"]}'), '', issue)
    await run()
    assert.equal(requests.length, 3)
  }
})
