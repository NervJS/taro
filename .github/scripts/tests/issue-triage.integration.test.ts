import assert from 'node:assert/strict'
import { test } from 'node:test'

import { main } from '../src/issue-triage.ts'

const env = { GITHUB_REPOSITORY: 'NervJS/taro', GITHUB_TOKEN: 'test-token', ISSUE_NUMBER: '42' }
const repoUrl = 'https://api.github.com/repos/NervJS/taro'
const issueUrl = repoUrl + '/issues/42'
const commentsUrl = issueUrl + '/comments'
const patchUrl = repoUrl + '/issues/comments/75'
const searchUrl = 'https://api.github.com/search/issues'
const modelUrl = 'https://example.invalid/chat'
const ai = {
  TRIAGE_ENDPOINT: modelUrl,
  TRIAGE_MODEL: 'example',
  TRIAGE_MODEL_TOKEN: 'independent',
  TRIAGE_ALLOWED_HOSTS: 'other.invalid, example.invalid',
  TRIAGE_AI_ENABLED: 'true'
}
const completion = (content: unknown) => Response.json({ choices: [{ message: { content } }] })
const attack = '@team\n## injected\n[link](https://evil.invalid)'
const bot = { login: 'github-actions[bot]', type: 'Bot' }
const completeForm = [
  '### Taro 版本', '4.3.3', '### 相关平台', '- [x] Web 端（H5）',
  '### 复现步骤', 'Open the page', '### 复现链接', 'https://example.invalid/repro'
].join('\n')
const items = [
  { number: 42, repository_url: repoUrl, title: 'self' },
  { number: 9, repository_url: repoUrl, title: 'related', body: 'Fixes #42 private-log', pull_request: {} },
  { number: 10, repository_url: repoUrl + '-other', title: 'other', body: 'Fixes #42' },
  { number: 11, repository_url: repoUrl, title: 'also related', body: '#42 ' + attack },
  { number: 12, repository_url: repoUrl, title: 'unrelated' }
]

type Scenario = {
  model?: () => Response
  failAt?: string
  issue?: object
  candidates?: unknown[]
  incomplete?: boolean
  comments?: (page: number) => unknown
}

// All requests, including writes, end here. Never consult the process environment.
function scenario ({ model, failAt, issue, candidates = items, incomplete = false, comments }: Scenario = {}) {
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
    if (url === issueUrl) return Response.json({ title: 'rn build', body: 'private-report', labels: [{ name: 'bug' }, 'T-rn'], ...issue })
    if (url.startsWith(searchUrl + '?')) return Response.json({ items: candidates, incomplete_results: incomplete })
    if (url.startsWith(commentsUrl + '?')) return Response.json(comments ? comments(Number(new URL(url).searchParams.get('page'))) : [])
    if (url === modelUrl && model) return model()
    if (url === commentsUrl || url === patchUrl) return Response.json({})
    throw new Error('Unexpected request')
  }
  const posted = () => JSON.parse(requests.at(-1)!.body).body as string
  return { run: (options = {}) => main({ ...env, ...options }, request), requests, posted }
}

test('default triage never calls inference or writes labels and ignores the contribution template link', async () => {
  const body = '### Taro 版本\nv4\n### 复现步骤\n1. 打开页面\n### 复现链接\n_No response_\n### 开源贡献\n- [ ] [贡献指南](https://github.com/NervJS/taro/blob/main/CONTRIBUTING.md)'
  for (const options of [{}, { ...ai, TRIAGE_AI_ENABLED: 'false' }, { TRIAGE_MODEL: 'legacy', TRIAGE_ENDPOINT: modelUrl }]) {
    const { run, requests, posted } = scenario({ issue: { body } })
    await run(options)
    assert.deepEqual(requests.map(r => [r.method, r.url.split('?')[0]]), [
      ['GET', issueUrl], ['GET', searchUrl], ['GET', commentsUrl], ['POST', commentsUrl]
    ])
    assert.equal(new URL(requests[1].url).searchParams.get('q'), 'repo:NervJS/taro rn build')
    assert.match(posted(), /最小复现/)
    assert.match(posted(), /完整 Taro 版本/)
    assert.match(posted(), /#9\n- #11/)
    assert.doesNotMatch(posted(), /https:|@|injected|#42|#10|#12|操作步骤/)
  }
})

test('one optional title-only rerank uses a distinct credential and cannot change the candidate set', async () => {
  const { run, requests, posted } = scenario({ model: () => completion('{"related":[11,9]}') })
  await run(ai)
  const calls = requests.filter(r => r.url === modelUrl)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].auth, 'Bearer independent')
  assert.ok(requests.every(r => r.redirect === 'error' && (r.url === modelUrl || r.auth === 'Bearer test-token')))
  assert.doesNotMatch(calls[0].body, /private|test-token|unrelated|injected|evil/)
  assert.match(posted(), /#11\n- #9/)
  assert.match(posted(), /最小复现/)
})

test('misconfiguration never sends a credential or disables the rule plan', async t => {
  t.mock.method(console, 'warn', () => {})
  for (const override of [
    { TRIAGE_MODEL: '' }, { TRIAGE_MODEL_TOKEN: '' }, { TRIAGE_MODEL_TOKEN: ' test-token ' }, { TRIAGE_ALLOWED_HOSTS: '' },
    ...['', 'bad', 'http://example.invalid', 'https://example.invalid@other.invalid', 'https://example.invalid.evil',
      modelUrl + '?query', modelUrl + '#frag', 'https://example.invalid:4000'].map(TRIAGE_ENDPOINT => ({ TRIAGE_ENDPOINT })),
    { TRIAGE_ENDPOINT: 'https://models.github.ai/inference/chat/completions', TRIAGE_ALLOWED_HOSTS: 'models.github.ai' }
  ]) {
    const { run, requests, posted } = scenario()
    await run({ ...ai, ...override })
    assert.ok(requests.every(r => r.url.startsWith('https://api.github.com/')))
    assert.match(posted(), /#9\n- #11/)
  }
})

test('invalid responses, timeouts and rate limits preserve the deterministic comment without retries', async t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const invalid = [
    () => completion('{"related":'), () => new Response('not JSON'), () => completion({ related: [11, 9] }),
    () => completion('null'), () => completion('[]'), () => Response.json({ choices: [] }),
    () => completion(JSON.stringify({ related: [11, 9], unknown: attack, missingInfo: [attack] })),
    () => completion(JSON.stringify({ related: [{ number: 11, reason: attack }, 9] })),
    () => completion('{"related":[11,11]}'), () => completion('{"related":[11,10]}'),
    () => new Response('unavailable', { status: 429 }), () => { throw new DOMException('Timeout', 'TimeoutError') },
    () => { throw new Error('network error with untrusted content') }
  ]
  for (const model of invalid) {
    const { run, requests, posted } = scenario({ model })
    await run(ai)
    assert.equal(requests.filter(r => r.url === modelUrl).length, 1)
    assert.match(posted(), /#9\n- #11/)
    assert.doesNotMatch(posted(), /https:|@|injected|#10/)
  }
  assert.equal(warn.mock.callCount(), invalid.length)
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map(call => call.arguments)), /untrusted|test-token|not JSON|independent/)
})

test('repeated events recognize only the bot marker across pages and update changed results in place', async () => {
  const original = scenario()
  await original.run()
  const row = { id: 75, user: bot, body: original.posted() }
  const spoof = { ...row, user: { login: 'reporter', type: 'User' } }
  const duplicate = scenario({ comments: page => page === 1 ? Array(100).fill(spoof) : [row] })
  await duplicate.run(ai)
  assert.ok(duplicate.requests.every(r => r.method === 'GET'))
  assert.match(duplicate.requests.at(-1)!.url, /page=2$/)
  const fresh = scenario({ comments: () => [spoof] })
  await fresh.run()
  assert.equal(fresh.requests.at(-1)?.method, 'POST')
  const changed = scenario({ comments: () => [row], issue: { labels: ['enhancement'] } })
  await changed.run()
  assert.equal(changed.requests.at(-1)?.method, 'PATCH')
  assert.equal(changed.requests.at(-1)?.url, patchUrl)
  assert.doesNotMatch(changed.posted(), /补充信息/)
})

test('dry run, no matches, one match, closed reports and pull requests avoid inference', async () => {
  const preview = scenario()
  const result = await preview.run({ ...ai, TRIAGE_DRY_RUN: 'true' })
  assert.deepEqual(result?.related, [9, 11])
  assert.ok(preview.requests.every(r => r.method === 'GET'))
  for (const issue of [{ labels: ['enhancement'] }, { state: 'closed' }, { pull_request: {} }]) {
    const { run, requests } = scenario({ issue, candidates: [] })
    await run(ai)
    assert.ok(requests.every(r => r.method === 'GET'))
  }
  const one = scenario({ candidates: [items[1]] })
  await one.run(ai)
  assert.match(one.posted(), /#9/)
  assert.ok(!one.requests.some(r => r.url === modelUrl))
})

test('a common TypeError on different paths cannot trigger a comment or a comment scan', async () => {
  const title = "TypeError: Cannot read properties of undefined (reading 'map')"
  const { run, requests } = scenario({
    issue: { title, body: completeForm + '\npackages/taro-runtime/src/dom/element.ts:12' },
    candidates: [{ number: 8, repository_url: repoUrl, title, body: 'packages/taro-runtime/src/dom/node.ts:20' }]
  })
  const result = await run()
  assert.deepEqual(result.related, [])
  assert.deepEqual(result.publication, { reason: 'empty', digest: null, writes: [] })
  assert.deepEqual(requests.map(r => r.url.split('?')[0]), [issueUrl, searchUrl])
})

test('search outages preserve prompts and never overwrite existing suggestions', async t => {
  t.mock.method(console, 'warn', () => {})
  const first = scenario({ failAt: searchUrl })
  await first.run(ai)
  assert.match(first.posted(), /最小复现/)
  assert.doesNotMatch(first.posted(), /#9/)
  const retry = scenario({ failAt: searchUrl, comments: () => [{ user: bot, body: first.posted(), id: 75 }], issue: { body: '### 复现步骤\nopen' } })
  await retry.run()
  assert.ok(retry.requests.every(r => r.method === 'GET'))
})

test('partial or skipped searches cannot replace a bot comment or send partial matches to inference', async () => {
  const original = scenario()
  await original.run()
  const comments = () => [{ id: 75, user: bot, body: original.posted() }]
  for (const options of [{ incomplete: true, candidates: [...items].reverse() }, { issue: { title: '!' } }]) {
    const retry = scenario({ ...options, comments, issue: { ...options.issue, body: '### 复现步骤\nopen' } })
    const result = await retry.run(ai)
    assert.equal(result.provenance.search, options.incomplete ? 'incomplete' : 'skipped')
    assert.deepEqual(result.related, [])
    assert.equal(result.publication.reason, 'search-unavailable')
    assert.ok(retry.requests.every(row => row.method === 'GET'))
  }
  const first = scenario({ incomplete: true })
  await first.run(ai)
  assert.match(first.posted(), /最小复现/)
  assert.doesNotMatch(first.posted(), /#9|#11/)
  const complete = scenario({ candidates: [], comments })
  assert.equal((await complete.run()).publication.reason, 'update')
  assert.equal(complete.requests.at(-1)?.method, 'PATCH')
})

test('GitHub failures and incomplete comment scans stop publication', async () => {
  for (const failAt of [issueUrl, commentsUrl, patchUrl]) {
    const { run, requests } = scenario({ failAt, comments: () => [{ id: 75, body: '<!-- taro-issue-triage:v1:old -->', user: bot }] })
    await assert.rejects(run(), { message: 'GitHub API ' + new URL(failAt).pathname + ' failed: 403' })
    assert.equal(requests.at(-1)?.url.split('?')[0], failAt)
  }
  for (const comments of [() => ({}), () => Array(100).fill({})]) {
    const { run, requests } = scenario({ comments })
    await assert.rejects(run(), /comment/)
    assert.ok(requests.every(r => r.method === 'GET'))
  }
  const invalid = scenario()
  await assert.rejects(invalid.run({ GITHUB_REPOSITORY: 'org/../other' }))
  assert.equal(invalid.requests.length, 0)
})

test('read-only previews predict create, update and skip without inference or a write credential', async () => {
  const readOnly = { ...ai, GITHUB_TOKEN: '', TRIAGE_READ_TOKEN: 'reader', TRIAGE_DRY_RUN: 'true' }
  const preview = scenario()
  const result = await preview.run(readOnly)
  assert.ok(result?.dryRun)
  assert.equal(result.publication.reason, 'create')
  assert.equal(result.publication.writes.length, 1)
  assert.equal(result.provenance.source, 'github')
  assert.equal(result.provenance.ranking, 'rules')
  assert.ok(preview.requests.every(r => r.method === 'GET' && r.auth === 'Bearer reader'))
  const live = scenario()
  await live.run()
  assert.equal(result.publication.writes[0].body, live.posted())
  const comments = () => [{ id: 75, user: bot, body: live.posted() }]
  const rerun = scenario({ comments })
  const unchanged = await rerun.run(readOnly)
  assert.equal(unchanged?.publication.reason, 'unchanged')
  assert.deepEqual(unchanged?.publication.writes, [])
  const changed = scenario({ comments, issue: { labels: [] } })
  const update = await changed.run(readOnly)
  assert.equal(update?.publication.reason, 'update')
  assert.equal(update?.publication.writes[0].commentId, 75)
  assert.ok(changed.requests.every(r => r.method === 'GET'))
  assert.doesNotMatch(JSON.stringify(update), /reader|independent|private|injected|@team/)
})

test('empty previews retain the last bot digest when the optional comment scan succeeds', async () => {
  const live = scenario()
  const { publication } = await live.run()
  const options = { issue: { body: completeForm }, candidates: [] }
  const preview = { TRIAGE_DRY_RUN: 'true' }
  const found = scenario({ ...options, comments: () => [{ id: 75, user: bot, body: live.posted() }] })
  const result = await found.run(preview)
  assert.ok(publication.digest)
  assert.deepEqual(result.publication, { reason: 'empty', digest: publication.digest, writes: [] })
  assert.ok(found.requests.every(r => r.method === 'GET'))
  for (const failure of [{ failAt: commentsUrl }, { comments: () => Array(100).fill({}) }]) {
    const empty = scenario({ ...options, ...failure })
    assert.deepEqual((await empty.run(preview)).publication, { reason: 'empty', digest: null, writes: [] })
    assert.ok(empty.requests.every(r => r.method === 'GET'))
    await assert.rejects(scenario(failure).run(preview), /comment/)
  }
})

test('read, infer and publish use distinct capabilities and invalid dry-run values fail closed', async () => {
  const triage = scenario({ model: () => completion('{"related":[11,9]}') })
  const tokens = { ...ai, GITHUB_TOKEN: '', TRIAGE_READ_TOKEN: 'reader', TRIAGE_WRITE_TOKEN: 'publisher' }
  const result = await triage.run(tokens)
  assert.equal(result?.provenance.ranking, 'model')
  assert.equal(result?.provenance.modelStatus, 'applied')
  assert.deepEqual(result?.provenance.ruleOrder, [9, 11])
  assert.match(triage.posted(), /#11\n- #9/)
  for (const request of triage.requests) {
    assert.equal(request.auth, 'Bearer ' + (request.method === 'GET' ? 'reader' : request.url === modelUrl ? 'independent' : 'publisher'))
  }
  const blocked = scenario()
  await assert.rejects(blocked.run({ ...tokens, TRIAGE_DRY_RUN: 'yes' }))
  await assert.rejects(blocked.run({ ...tokens, TRIAGE_WRITE_TOKEN: '' }))
  await assert.rejects(blocked.run({ ...tokens, TRIAGE_WRITE_TOKEN: ' reader ' }))
  await assert.rejects(blocked.run({ TRIAGE_READ_TOKEN: 'reader' }))
  assert.ok(!blocked.requests.some(row => row.method !== 'GET'))
})
