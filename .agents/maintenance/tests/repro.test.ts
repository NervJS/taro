import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { reproReport } from '../src/repro.ts'

const root = new URL('../../../', import.meta.url)
const input = { framework: 'react', compiler: 'rspack', target: 'weapp', symptom: 'entry' }

test('choose a trusted fixture and preserve the requested compiler, framework and platform', () => {
  const react = reproReport(input)
  assert.match(react.check, /wxml/)
  assert.equal(react.edit, null)
  assert.match(react.files['src/pages/index/index.jsx'], /Hello world/)
  const vue = reproReport({ framework: 'vue3', compiler: 'vite', target: 'qq', symptom: 'watch' })
  assert.equal(vue.command, 'pnpm exec taro build --type qq --watch')
  assert.ok(vue.edit)
  assert.match(vue.edit, /index\.vue/)
  assert.match(vue.files['config/index.js'], /"compiler": "vite"/)
  const pkg = JSON.parse(vue.files['package.json'])
  assert.equal(pkg.dependencies['@tarojs/plugin-platform-qq'], pkg.devDependencies['@tarojs/cli'])
  assert.ok(pkg.devDependencies['@vitejs/plugin-vue-jsx'])
  assert.ok(!pkg.scripts)
  const split = reproReport({ ...input, compiler: 'webpack5', symptom: 'subpackages' })
  assert.match(split.files['src/app.config.js'], /packageA/)
  assert.ok(split.files['src/packageA/my/index.jsx'])
  assert.ok(split.files['src/packageA/detail/index.jsx'])
  assert.ok(!react.files['src/packageA/common.js'])
})

test('reject unsafe or unsupported input instead of guessing build settings', () => {
  for (const invalid of [
    { framework: '../react' }, { target: '__proto__' }, { target: 'weapp; echo' }, { compiler: ['vite'] },
    { symptom: 'unknown' }, { framework: 'vue3', symptom: 'subpackages' }, { directory: '../' }, { scripts: {} }
  ]) assert.throws(() => reproReport({ ...input, ...invalid }))
  assert.throws(() => reproReport({}))
})

test('invalid replay input cannot fall through to the full runner comparison', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'taro-replay-test-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const script = fileURLToPath(new URL('.agents/skills/taro-runner-compatibility/scripts/compare-mini.ts', root))
  for (const input of ['null', 'false', '0', '""']) {
    const result = spawnSync(process.execPath, [script, 'weapp', '--repro'], { cwd, input, encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Expected replay settings/)
    assert.doesNotMatch(result.stderr, /^(FAIL|SKIP) /m)
    assert.equal(result.stdout, '')
  }
})

test('explicit exports create distinct private directories with only the previewed files', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'taro-export-test-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  function run (value: object, ...args: string[]) {
    return spawnSync(process.execPath, ['.agents/maintenance/src/repro.ts', '--export', ...args], {
      cwd: root,
      env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp },
      input: JSON.stringify(value),
      encoding: 'utf8'
    })
  }
  assert.equal(run(input, tmp).status, 1)
  assert.equal(run({ ...input, directory: tmp }).status, 1)
  assert.deepEqual(readdirSync(tmp), [])
  const preview = reproReport(input)
  const paths = new Set<string>()
  for (let i = 0; i < 2; i++) {
    const result = run(input)
    assert.equal(result.status, 0, result.stderr)
    const { directory }: { directory: string } = JSON.parse(result.stdout)
    assert.ok(directory.startsWith(join(tmp, 'taro-repro-')))
    paths.add(directory)
    for (const [name, source] of Object.entries(preview.files)) {
      assert.equal(readFileSync(join(directory, name), 'utf8'), source)
    }
    assert.deepEqual(readdirSync(directory).sort(), ['babel.config.js', 'config', 'package.json', 'src'])
  }
  assert.equal(paths.size, 2)
})
