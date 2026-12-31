import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { artifacts, hostTarget } from '../src/artifacts.ts'
import { review } from '../src/checks.ts'
import { evaluate, questions } from '../src/evaluation.ts'
import { impact } from '../src/impact.ts'
import { downstreamPlan } from '../src/instructions.ts'
import { evidenceReport, issueReport } from '../src/intake.ts'

test('native target matches the Linux ARM binding loader', () => {
  assert.equal(hostTarget('linux', 'arm'), 'linux-arm-gnueabihf')
  assert.match(hostTarget('linux', 'arm64'), /^linux-arm64-(gnu|musl)$/)
})

const root = new URL('../../../', import.meta.url)
function report (mode: string, input?: string) {
  const args = ['.agents/maintenance/src/report.ts', mode]
  if (input !== undefined) args.push('-')
  return JSON.parse(execFileSync(process.execPath, args, { cwd: root, input, encoding: 'utf8' }))
}

test('find the shortest production path, stop at development edges and handle cycles', () => {
  const projects: Parameters<typeof impact>[1] = [
    { dir: 'a', pkg: { name: 'a', dependencies: { c: '*' } } },
    { dir: 'b', pkg: { name: 'b', dependencies: { a: '*' } } },
    { dir: 'c', pkg: { name: 'c', optionalDependencies: { b: '*' }, devDependencies: { a: '*' } } },
    { dir: 'd', pkg: { name: 'd', devDependencies: { a: '*' } } },
    { dir: 'e', pkg: { name: 'e', dependencies: { d: '*' } } },
    { dir: 'f', pkg: { name: 'f', peerDependencies: { c: '*' } } }
  ]
  const result = impact(['a/file', 'a/second', 'root'], projects)
  assert.deepEqual(result.changed, ['a'])
  assert.deepEqual(result.unowned, ['root'])
  assert.deepEqual(result.consumers.map(({ name, via, depth }) => [name, via, depth]), [
    ['b', 'a', 1], ['d', 'a', 1], ['c', 'b', 2], ['f', 'c', 3]
  ])
  assert.throws(() => impact(['a/../x'], projects))
})

test('real shared packages recommend each consuming runner once', () => {
  const path = 'packages/shared/src/index.ts'
  const summary = report('plan', path).downstream
  assert.ok(summary.total >= summary.direct.length)
  assert.ok(summary.direct.includes('@tarojs/rspack-runner'))
  assert.ok(summary.packageSuites.includes('pnpm --filter @tarojs/rspack-runner run test:ci'))
  const plan: ReturnType<typeof downstreamPlan> = report('impact', path + '\0packages/taro-helper/src/index.ts\0')
  assert.deepEqual(plan.changed, ['@tarojs/helper', '@tarojs/shared'])
  for (const name of ['rspack', 'vite', 'webpack5']) {
    assert.equal(plan.packageSuites.filter(cmd => cmd.includes('@tarojs/' + name + '-runner ')).length, 1)
  }
  assert.deepEqual(downstreamPlan(['README.md']).packageSuites, [])
})

test('separate missing, empty, older, invalid and mismatched outputs in a temporary fixture', t => {
  const dir = mkdtempSync(join(tmpdir(), 'taro-artifacts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function put (file: string, data: string | Buffer) {
    const path = join(dir, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
    return path
  }
  const old = put('packages/taro-cli/dist/cli.js', 'throw new Error("never load")')
  utimesSync(old, 1, 1)
  put('packages/taro-cli/src/cli.ts', 'updated')
  put('packages/taro-rspack-runner/dist/index.h5.js', '')
  const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])
  put('packages/taro-helper/swc/swc_plugin_compile_mode.wasm', wasm)
  put('packages/taro-helper/swc-backup/swc_plugin_compile_mode.wasm', wasm)
  put('packages/taro-helper/swc/swc_plugin_define_config.wasm', 'invalid')
  const native = put('crates/native_binding/taro.test.node', 'local')
  utimesSync(native, 1, 1)
  put('crates/taro_init/src/creator.rs', 'newer')
  const status = () => Object.fromEntries(artifacts(dir, 'test').outputs.map(item => [item.path, item.status]))
  const first = status()
  assert.equal(first['packages/taro-cli/dist/cli.js'], 'source-newer')
  assert.equal(first['packages/taro-rspack-runner/dist/index.h5.js'], 'empty')
  assert.equal(first['packages/taro-rspack-runner/dist/index.mini.js'], 'missing')
  assert.equal(first['packages/taro-helper/swc/swc_plugin_compile_mode.wasm'], 'present')
  assert.equal(first['packages/taro-helper/swc/swc_plugin_define_config.wasm'], 'invalid-wasm')
  assert.equal(first['crates/native_binding/taro.test.node'], 'source-newer')
  put('target/wasm32-wasip1/release/swc_plugin_compile_mode.wasm', 'other')
  assert.equal(status()['packages/taro-helper/swc/swc_plugin_compile_mode.wasm'], 'different')
  const local: ReturnType<typeof artifacts> = report('artifacts')
  assert.ok(local.checked > 0)
  assert.deepEqual(Object.keys(local.missingVitePeers), ['react', 'vue3'])
  for (const [framework, names] of Object.entries(local.missingVitePeers)) {
    const pkg = JSON.parse(readFileSync(new URL('packages/taro-framework-' + framework + '/package.json', root), 'utf8'))
    for (const name of names) assert.ok(Object.hasOwn(pkg.peerDependencies, name))
  }
})

const body = [
  '### Taro 版本', 'v4', '### 使用框架', 'React', '### 相关平台', '- [x] H5', '- [ ] 微信小程序',
  '### 问题描述', 'Vite watch fails', '### 复现链接', 'https://private.invalid/repro',
  '### 复现步骤', 'Edit the theme twice', '### 环境信息', '```bash', 'Node: 22.12.0', '@tarojs/cli: 4.3.3', '```'
].join('\r\n')

test('inspect the rendered issue locally without echoing private inputs or mistaking the area for a compiler', () => {
  const full = report('issue', body)
  assert.deepEqual(full.missing, [])
  assert.ok(!JSON.stringify(full).includes('private'))
  const mini = body.replace('[ ]', '[X]').replace('Vite ', '').replace('@tarojs/cli: 4.3.3', '### 小程序基础库版本\n2.3.4')
  assert.deepEqual(issueReport(mini + '\n### 相关领域\nWebpack runner').missing, ['version', 'compiler', 'baseLibrary'])
  const empty = body.replace('React', '_No response_').replace('Edit the theme twice', '<!-- hidden -->').replace('[x]', '[ ]')
  assert.deepEqual(issueReport(empty).missing, ['framework', 'platform', 'steps'])
})

const evidence = {
  case: 'replace an existing class',
  command: 'run case',
  environment: 'Node 22, runtime',
  assertion: 'tokens stay unique',
  control: 'replace with a new token',
  before: { revision: 'base', status: 'assertion-failed', observed: 'two copies', control: 'passed' },
  after: { revision: 'head', status: 'passed', observed: 'one copy', control: 'passed' }
}

test('inspect paired evidence and reject failed collection, missing controls or incompatible runs', () => {
  assert.deepEqual(report('evidence', JSON.stringify(evidence)), { complete: true, gaps: [] })
  const before = { ...evidence.before, status: 'collection-failed', control: 'skipped', command: 'different' }
  const after = { ...evidence.after, revision: 'base', observed: 'TBD' }
  const incomplete = evidenceReport({ ...evidence, before, after })
  assert.equal(incomplete.complete, false)
  assert.deepEqual(incomplete.gaps, ['before.command', 'before.status', 'before.control', 'after.observed', 'distinct revisions'])
  const pr = { number: 1, title: 'Fix token', base: 'main', body: '', files: ['README.md'], issues: [] }
  assert.equal(review({ pr }).evidence, null)
  assert.deepEqual(review({ pr: { ...pr, evidence } }).evidence, { complete: true, gaps: [] })
  assert.equal(evidenceReport({ after: evidence.after }).complete, false)
})

test('publish symptoms without answers and score real files, causes and tests independently', () => {
  const prompts = report('cases')
  assert.deepEqual(prompts, questions())
  for (const prompt of prompts) assert.deepEqual(Object.keys(prompt), ['id', 'symptom', 'causes'])
  const cases: [string, string, number, string][] = [
    ['watch-assets', 'taro-runner-utils/src/bundler/miniPlugin.ts', 2, 'packages/taro-rspack-runner/tests/mini-e2e.spec.ts'],
    ['native-entry', 'taro-webpack5-runner/src/plugins/MiniPlugin.ts', 1, 'packages/taro-webpack5-runner/tests/mini-plugin-common-chunks.spec.ts'],
    ['mini-styles', 'taro-vite-runner/src/defaultConfig/defaultConfig.mini.ts', 3, 'packages/taro-vite-runner/tests/mini/postcss.spec.ts'],
    ['hot-context', 'taro-framework-react/src/runtime/react-meta.ts', 2, 'tests/__tests__/react-meta-isolation.spec.ts'],
    ['empty-tokens', 'taro-runtime/src/dom/class-list.ts', 1, 'packages/taro-runtime/tests/class.spec.ts'],
    ['existing-token', 'taro-runtime/src/dom/class-list.ts', 3, 'packages/taro-runtime/tests/class.spec.ts']
  ]
  const answers = cases.map(([id, file, cause, test]) => ({ id, source: 'packages/' + file, cause, test }))
  for (const answer of answers) {
    assert.ok(existsSync(new URL(answer.source, root)), answer.source)
    assert.ok(existsSync(new URL(answer.test, root)), answer.test)
  }
  assert.equal(report('evaluate', JSON.stringify(answers)).passed, prompts.length)
  const partial = evaluate([{ ...answers[0], cause: 1 }])
  assert.equal(partial.answered, 1)
  assert.equal(partial.passed, 0)
  assert.equal(partial.total, prompts.length)
  assert.deepEqual(partial.results[0].correct, { source: true, cause: false, test: true })
  assert.throws(() => evaluate([answers[0], answers[0]]))
  assert.throws(() => evaluate([{ id: 'unknown' }]))
})
