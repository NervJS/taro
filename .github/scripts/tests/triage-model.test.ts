import assert from 'node:assert/strict'
import { test } from 'node:test'

import { rankWithModel, reorder } from '../src/triage-model.ts'
import { isReordering } from '../src/triage-plan.ts'

import type { ModelCodec } from '../src/triage-model.ts'

const env = {
  GITHUB_TOKEN: 'repo-secret',
  TRIAGE_AI_ENABLED: 'true',
  TRIAGE_MODEL: 'example',
  TRIAGE_MODEL_TOKEN: 'model-secret',
  TRIAGE_ENDPOINT: 'https://example.invalid/ranking',
  TRIAGE_ALLOWED_HOSTS: 'example.invalid'
}
const numbers = [8, 10]
const candidates = [...numbers, 18].map(number => ({
  type: 'Issue' as const,
  number,
  title: number === 18 ? 'unrelated' : 'a'.repeat(256) + 'truncated',
  body: 'private'
}))
const result = '{"related":[10,8]}'
const applied = { related: [10, 8], source: 'model', status: 'applied' }
const rules = (status: string) => ({ related: numbers, source: 'rules', status })
const message = { type: 'message', content: [{ type: 'output_text', text: result }] }

test('permutations require distinct positive safe IDs on both sides', () => {
  assert.ok(isReordering(numbers, numbers))
  assert.ok(isReordering([3, 2, 1], [1, 2, 3]))
  for (const invalid of [null, '8,10', { related: numbers }, ['8', 10], [8, 10, 10], [10], [10, 11], [8, 8]]) {
    assert.ok(!isReordering(invalid, numbers))
  }
  for (const invalid of [[1, 1], [0, 2], [-1, 2], [1.5, 2], [Number.MAX_SAFE_INTEGER + 1, 2], new Array(2)]) {
    assert.ok(!isReordering(invalid, invalid))
  }
})

test('read, write and legacy repository credentials can never be used for inference', async t => {
  t.mock.method(console, 'warn', () => {})
  let calls = 0
  for (const key of ['GITHUB_TOKEN', 'TRIAGE_READ_TOKEN', 'TRIAGE_WRITE_TOKEN']) {
    const config = { ...env, GITHUB_TOKEN: undefined, [key]: ' model-secret ' }
    const decision = await rankWithModel(config, async () => {
      calls++
      return Response.json({})
    }, 'title', candidates, numbers)
    assert.deepEqual(decision, rules('misconfigured'))
  }
  assert.equal(calls, 0)
})

test('default chat and explicit Responses adapters send bounded data through the same transport', async () => {
  for (const format of [undefined, 'chat-completions', 'responses']) {
    let calls = 0
    const request: typeof fetch = async (url, init) => {
      calls++
      assert.equal(url, env.TRIAGE_ENDPOINT)
      assert.equal(init?.redirect, 'error')
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer model-secret')
      const wire = String(init?.body)
      assert.doesNotMatch(wire, /secret|private|unrelated|truncated|example.invalid/)
      const body = JSON.parse(wire)
      assert.equal(body.model, 'example')
      const input = JSON.parse(format === 'responses' ? body.input : body.messages[1].content)
      assert.equal(input.title.length, 256)
      assert.deepEqual(input.candidates, numbers.map(number => ({ number, title: 'a'.repeat(256) })))
      if (format === 'responses') {
        assert.equal(body.store, false)
        assert.equal(body.text.format.type, 'json_object')
        assert.ok(!body.messages)
        return Response.json({ status: 'completed', output: [{ type: 'reasoning' }, message] })
      }
      assert.equal(body.response_format.type, 'json_object')
      return Response.json({ choices: [{ message: { content: result } }] })
    }
    const config = { ...env, TRIAGE_MODEL_FORMAT: format }
    assert.deepEqual(await rankWithModel(config, request, 'a'.repeat(256) + 'truncated', candidates, numbers), applied)
    assert.equal(calls, 1)
  }
  const request = async () => Response.json({ choices: [{ message: { content: result } }] })
  assert.deepEqual(await reorder(env, request, 'title', candidates, numbers), applied.related)
})

test('dry runs, unknown formats and invalid candidate sets skip the model', async t => {
  t.mock.method(console, 'warn', () => {})
  let calls = 0
  const request = async () => {
    calls++
    return Response.json({})
  }
  for (const config of [{ TRIAGE_AI_ENABLED: 'false' }, { TRIAGE_DRY_RUN: 'true' }, { TRIAGE_DRY_RUN: 'yes' }]) {
    assert.deepEqual(await rankWithModel({ ...env, ...config }, request, 'title', candidates, numbers), rules('disabled'))
  }
  for (const format of ['../../provider.ts', '__proto__', 'toString', '']) {
    const config = { ...env, TRIAGE_MODEL_FORMAT: format }
    assert.deepEqual(await rankWithModel(config, request, 'title', candidates, numbers), rules('misconfigured'))
  }
  for (const invalid of [[], [8], [8, 8], [8, 10, 18, 11], [8, 99]]) {
    assert.deepEqual(await rankWithModel(env, request, 'title', candidates, invalid), { ...rules('ineligible'), related: invalid })
  }
  assert.equal(calls, 0)
})

test('incomplete, ambiguous and untrusted Responses replies fall back without free text', async t => {
  t.mock.method(console, 'warn', () => {})
  const config = { ...env, TRIAGE_MODEL_FORMAT: 'responses' }
  for (const data of [
    { status: 'incomplete', output: [message] },
    { status: 'completed', output: [message, message] },
    { status: 'completed', output: [{ ...message, content: [{ type: 'refusal', text: result }] }] },
    { status: 'completed', output: [{ ...message, content: [{ type: 'output_text', text: '{"related":[8,9]}' }] }] }
  ]) {
    assert.deepEqual(await rankWithModel(config, async () => Response.json(data), 'title', candidates, numbers), rules('invalid'))
  }
})

test('injected codecs receive only prompt data and cannot bypass validation or alter the transport', async t => {
  const warnings = t.mock.method(console, 'warn', () => {})
  const codec: ModelCodec = {
    encode (prompt) {
      assert.deepEqual(Object.keys(prompt).sort(), ['input', 'instructions', 'model'])
      assert.doesNotMatch(JSON.stringify(prompt), /secret|private|example.invalid|unrelated/)
      return { query: prompt.input }
    },
    decode: data => data
  }
  for (const content of [result, '{"related":[10,8],"note":"@team"}', '{"related":[8,18]}', 'x'.repeat(513)]) {
    const decision = await rankWithModel(env, async (url, init) => {
      assert.equal(url, env.TRIAGE_ENDPOINT)
      assert.equal(JSON.parse(JSON.parse(String(init?.body)).query).title, 'title')
      return Response.json(content)
    }, 'title', candidates, numbers, codec)
    assert.deepEqual(decision, content === result ? applied : rules('invalid'))
  }
  const unavailable = async () => { throw new Error('private') }
  assert.deepEqual(await rankWithModel(env, unavailable, 'title', candidates, numbers, codec), rules('unavailable'))
  assert.deepEqual(await rankWithModel(env, async () => new Response('', { status: 429 }), 'title', candidates, numbers), rules('unavailable'))
  assert.doesNotMatch(JSON.stringify(warnings.mock.calls.map(call => call.arguments)), /secret|private|@team/)
})
