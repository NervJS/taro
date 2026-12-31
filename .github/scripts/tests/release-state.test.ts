import assert from 'node:assert/strict'
import { test } from 'node:test'

import { checkRelease } from '../src/release-state.ts'

const release = {
  version: '4.4.0', repository: 'NervJS/taro', commit: 'release-sha',
  packages: ['@tarojs/taro', '@tarojs/cli'], stable: true
}

function registry (missing: string[] = [], status = 404) {
  return async (url: string) => {
    if (missing.some(part => url.includes(part))) return new Response(null, { status })
    if (url.includes('ohpm.')) return Response.json({ versions: { '4.4.0': {} } })
    if (url.includes('registry.npmjs.org')) return Response.json({ version: '4.4.0' })
    return Response.json({ tag_name: 'v4.4.0', draft: false })
  }
}

const tags = () => 'release-sha'
const verification = { ...release, verify: true }

test('only post-publish verification retries npm 404s and only for missing packages', async () => {
  const available = registry()
  const calls: string[] = []
  const delays: number[] = []
  const request = async (url: string) => {
    calls.push(url)
    if (url.includes('cli/') && delays.length === 0) return new Response(null, { status: 404 })
    return available(url)
  }
  const wait = async (ms: number) => { delays.push(ms) }
  await assert.rejects(checkRelease(release, tags, request, wait), /Missing: npm @tarojs\/cli/)
  assert.deepEqual(delays, [])
  calls.length = 0
  assert.equal(await checkRelease(verification, tags, request, wait), 'complete')
  assert.deepEqual(delays, [60_000])
  assert.equal(calls.filter(url => url.includes('cli/')).length, 2)
  assert.equal(calls.filter(url => !url.includes('cli/')).length, 3)
})

test('prerelease verification reports only packages still missing after the last retry', async () => {
  let retries = 0
  const wait = async () => { retries++ }
  const request = (url: string) => registry(retries ? ['cli/'] : ['registry.npmjs.org'])(url)
  await assert.rejects(checkRelease({ ...verification, stable: false }, tags, request, wait), /Missing: npm @tarojs\/cli\. Check/)
  assert.equal(retries, 15)
})

test('verification does not wait on tag conflicts or other registry errors', async () => {
  const unexpectedWait = async () => assert.fail('unexpected npm retry')
  await assert.rejects(checkRelease(verification, () => 'other', registry(['cli/']), unexpectedWait), /points to other/)
  await assert.rejects(checkRelease(verification, tags, registry(['cli/'], 503), unexpectedWait), /503/)
  await assert.rejects(checkRelease(verification, tags, registry(['cli/', 'releases/tags']), unexpectedWait), /GitHub Release/)
})

test('only a completely new version may publish', async () => {
  const empty = registry(['registry.npmjs.org', 'releases/tags'])
  const request = (url: string) => url.includes('ohpm.') ? Promise.resolve(Response.json({ versions: {} })) : empty(url)
  assert.equal(await checkRelease(release, () => '', request), 'new')
  await assert.rejects(checkRelease(release, repo => repo.includes('capi') ? 'tag' : '', request), /Incomplete/)
})

test('completed releases skip, prereleases need no GitHub Release', async () => {
  assert.equal(await checkRelease(release, tags, registry()), 'complete')
  assert.equal(await checkRelease({ ...release, stable: false }, tags, registry(['releases/tags'])), 'complete')
})

test('identify missing registry packages, tags and release notes', async () => {
  await assert.rejects(checkRelease(release, tags, registry(['cli/'])), /npm @tarojs\/cli/)
  await assert.rejects(checkRelease(release, tags, registry(['releases/tags'])), /GitHub Release/)
  await assert.rejects(checkRelease(release, repo => repo.includes('capi') ? '' : 'tag', registry()), /capi-library/)
  const missingHar = (url: string) => url.includes('ohpm.') ? Promise.resolve(Response.json({ versions: {} })) : registry()(url)
  await assert.rejects(checkRelease(release, tags, missingHar), /OHPM/)
  await assert.rejects(checkRelease({ ...release, stable: false }, tags, registry(['registry.npmjs.org'])), /npm @tarojs\/taro/)
})

test('fail closed on conflicts, registry errors and malformed metadata', async () => {
  await assert.rejects(checkRelease(release, () => 'wrong-sha', registry()), /points to/)
  await assert.rejects(checkRelease(release, tags, registry(['cli/'], 503)), /503/)
  await assert.rejects(checkRelease(release, tags, registry(['ohpm.'])), /OHPM/)
  await assert.rejects(checkRelease(release, tags, async () => Response.json({})), /OHPM/)
  await assert.rejects(checkRelease({ ...release, packages: [] }, tags, registry()), /packages/)
})
