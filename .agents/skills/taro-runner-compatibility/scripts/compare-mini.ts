import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { reproReport } from '../../../maintenance/src/repro.ts'
import { templates } from './mini-targets.ts'
import { missingPlugins } from './vite-peers.ts'

const packages = resolve('packages')
const fixtures = resolve('tests/__tests__/fixtures')
const cli = join(packages, 'taro-cli/bin/taro')
const frameworks = ['react', 'vue3'] as const
const compilers = ['webpack5', 'vite', 'rspack'] as const
const isTarget = (value: string): value is keyof typeof templates => Object.hasOwn(templates, value)
const target = process.argv[2] ?? 'weapp'
assert.ok(isTarget(target), 'Expected one of ' + Object.keys(templates).join(', '))
const extension = templates[target]

function record (value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// Replay only the same reviewed inputs as the exporter, never a supplied directory.
function readReplay () {
  if (process.argv[3] !== '--repro') return null
  const input: unknown = JSON.parse(readFileSync(0, 'utf8'))
  assert.ok(record(input), 'Expected replay settings')
  const { files } = reproReport(input)
  assert.equal(input.target, target)
  return { files, framework: input.framework, compiler: input.compiler, symptom: input.symptom }
}
const replay = readReplay()

function build (framework: typeof frameworks[number], compiler: typeof compilers[number]) {
  // Keep the fixture under tests so Babel and framework peers resolve as in the runner suites.
  const app = mkdtempSync(join(fixtures, '.tmp-runner-comparison-'))
  try {
    if (replay) {
      for (const [file, source] of Object.entries(replay.files)) {
        mkdirSync(join(app, file, '..'), { recursive: true })
        writeFileSync(join(app, file), source, { flag: 'wx' })
      }
    } else {
      cpSync(join(fixtures, framework, 'src'), join(app, 'src'), { recursive: true })
      copyFileSync(join(fixtures, framework, 'babel.config.js'), join(app, 'babel.config.js'))
      writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'runner-comparison', private: true }))
      mkdirSync(join(app, 'config'))
      const config = { projectName: 'runner-comparison', framework, compiler, sourceRoot: 'src', outputRoot: 'dist' }
      writeFileSync(join(app, 'config/index.js'), 'module.exports = ' + JSON.stringify(config))
    }

    const modules = join(app, 'node_modules')
    // Keep the CommonJS entry under node_modules so Vite processes it as an installed package.
    const taro = join(modules, '@tarojs/taro')
    mkdirSync(taro, { recursive: true })
    for (const file of ['index.js', 'package.json']) {
      copyFileSync(join(packages, 'taro', file), join(taro, file))
    }
    const link = (source: string, name: string) => symlinkSync(realpathSync(source), join(modules, name), 'junction')
    for (const dir of ['taro-' + compiler + '-runner', 'taro-framework-' + framework, 'taro-platform-' + target,
      'taro-components', 'taro-runtime', 'shared', 'taro-api', 'taro-react']) {
      const source = join(packages, dir)
      const { name }: { name: string } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
      link(source, name)
    }
    if (framework === 'vue3') {
      link(join(packages, 'taro-framework-vue3/node_modules/vue'), 'vue')
      link(resolve('tests/node_modules/vue-loader'), 'vue-loader')
    }
    if (framework === 'react' && compiler === 'vite') {
      mkdirSync(join(modules, '@babel'))
      for (const name of ['@babel/plugin-proposal-decorators', '@babel/plugin-transform-class-properties']) {
        link(join(packages, 'babel-preset-taro/node_modules', name), name)
      }
    }

    const observer = fileURLToPath(new URL('./loaded-runner.cjs', import.meta.url))
    execFileSync(process.execPath, ['--require', observer, cli, 'build', '--type', target], {
      cwd: app,
      env: { ...process.env, TARO_OBSERVED_CLI: cli, NODE_ENV: 'production', npm_config_offline: 'true' },
      stdio: 'inherit'
    })
    const loaded: unknown = JSON.parse(readFileSync(join(app, '.loaded-runners.json'), 'utf8'))
    assert.deepEqual(loaded, ['@tarojs/' + compiler + '-runner'], 'Cannot identify the selected runner')
    process.stdout.write(`LOADED ${target} ${framework} ${compiler} ${loaded[0]}\n`)
    const dist = join(app, 'dist')
    const manifest: unknown = JSON.parse(readFileSync(join(dist, 'app.json'), 'utf8'))
    assert.ok(record(manifest))
    assert.deepEqual(manifest.pages, ['pages/index/index'])
    for (const file of ['app.js', 'pages/index/index.js', 'pages/index/index.' + extension]) {
      assert.ok(statSync(join(dist, file)).size > 0, file + ' is empty')
    }
    if (replay?.symptom === 'subpackages') {
      const groups = manifest.subPackages ?? manifest.subpackages
      assert.ok(Array.isArray(groups) && groups.some(group => record(group) && group.root === 'packageA'))
      for (const page of ['detail', 'my']) assert.ok(statSync(join(dist, 'packageA', page, 'index.js')).size)
    }
  } finally {
    rmSync(app, { recursive: true, force: true, maxRetries: 3 })
  }
}

for (const framework of frameworks) {
  for (const compiler of compilers) {
    if (replay && (framework !== replay.framework || compiler !== replay.compiler)) continue
    try {
      if (compiler === 'vite') {
        const missing = missingPlugins(packages, framework)
        if (missing.length) {
          console.warn('SKIP', target, framework, compiler, 'missing', missing.join(', '))
          continue
        }
      }
      build(framework, compiler)
      process.stdout.write(`PASS ${target} ${framework} ${compiler}\n`)
    } catch (error) {
      console.error('FAIL', target, framework, compiler, error instanceof Error ? error.message : 'Build failed')
      process.exitCode = 1
    }
  }
}
