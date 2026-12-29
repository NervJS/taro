import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { platformReport } from '../src/platform.ts'

test('profiles inspect real platform launchers and dependencies declared by their owners', () => {
  const { checked, withGaps, profiles, hostVerified, buildVerified } = platformReport()
  assert.equal(checked, profiles.length)
  assert.equal(withGaps, profiles.filter(item => item.gaps > 0).length)
  assert.equal(hostVerified, false)
  assert.equal(buildVerified, false)
  for (const name of ['h5', 'weapp', 'rn', 'harmony', 'harmony-cpp', 'harmony-hybrid']) {
    assert.ok(profiles.some(item => item.target === name))
  }
  for (const { directory, entries, modules } of profiles) {
    const file = new URL('../../../' + directory + '/package.json', import.meta.url)
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    const declared = { ...manifest.dependencies, ...manifest.peerDependencies }
    assert.equal(entries[0].path, manifest.main)
    assert.equal(entries[0].status, 'present')
    for (const { name } of modules) {
      const dep = name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/')
      assert.ok(Object.hasOwn(declared, dep), directory + ' dependency ' + dep)
    }
  }
})

test('detect missing and empty artifacts without loading code or rejecting the RN marker', t => {
  const root = mkdtempSync(join(tmpdir(), 'taro-platform-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const runner = join(root, 'packages/taro-rn-runner')
  const supporter = join(runner, 'node_modules/@tarojs/rn-supporter')
  mkdirSync(supporter, { recursive: true })
  mkdirSync(join(runner, 'dist'))
  writeFileSync(join(runner, 'index.js'), 'throw Error("never run")')
  writeFileSync(join(runner, 'dist/index.js'), '')
  writeFileSync(join(supporter, 'entry-file.js'), '')
  writeFileSync(join(supporter, 'index.js'), 'throw Error("never run")')
  const { profiles } = platformReport(root)
  const rn = profiles.find(item => item.target === 'rn')
  assert.ok(rn)
  assert.deepEqual(rn.entries.map(item => item.status), ['present', 'empty', 'missing', 'missing'])
  assert.equal(rn.modules.find(item => item.name.endsWith('entry-file.js'))?.status, 'present')
  assert.equal(rn.modules.find(item => item.name === '@tarojs/rn-supporter')?.status, 'present')
  assert.equal(rn.gaps, 3 + rn.modules.filter(item => item.status !== 'present').length)
})
