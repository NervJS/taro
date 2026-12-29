import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { templates } from '../../skills/taro-runner-compatibility/scripts/mini-targets.ts'
import { privacy } from './handoffs.ts'

const options = {
  framework: ['react', 'vue3'],
  compiler: ['webpack5', 'vite', 'rspack'],
  target: Object.keys(templates),
  symptom: ['entry', 'watch', 'subpackages']
} as const

type Settings = {
  [Key in keyof typeof options]: Key extends 'target' ? keyof typeof templates : typeof options[Key][number]
}

function manifest ({ framework, compiler, target }: Settings) {
  const { version }: { version: string } = JSON.parse(readFileSync(new URL('../../../packages/taro-cli/package.json', import.meta.url), 'utf8'))
  const dependencies: Record<string, string> = {
    '@babel/runtime': '^7.24.4',
    '@tarojs/components': version,
    '@tarojs/helper': version,
    '@tarojs/runtime': version,
    '@tarojs/shared': version,
    '@tarojs/taro': version,
    ['@tarojs/plugin-framework-' + framework]: version,
    ['@tarojs/plugin-platform-' + target]: version
  }
  const devDependencies: Record<string, string> = {
    '@babel/core': '^7.24.4',
    '@babel/plugin-transform-class-properties': '7.25.9',
    '@tarojs/cli': version,
    ['@tarojs/' + compiler + '-runner']: version,
    'babel-preset-taro': version,
    postcss: '^8.5.6'
  }
  if (framework === 'react') {
    Object.assign(dependencies, { react: '^18', 'react-dom': '^18', '@tarojs/react': version })
    Object.assign(devDependencies, { '@babel/preset-react': '^7.24.1', 'react-refresh': '^0.14.0' })
  } else {
    dependencies.vue = '^3'
    Object.assign(devDependencies, { '@vue/compiler-sfc': '^3', '@vue/babel-plugin-jsx': '^1.2.2' })
    if (compiler !== 'vite') devDependencies['vue-loader'] = '^17.4.2'
  }
  if (compiler === 'webpack5') Object.assign(devDependencies, { webpack: '5.104.1', '@tarojs/taro-loader': version })
  if (compiler === 'vite') {
    devDependencies.vite = '^4.2.0'
    Object.assign(devDependencies, framework === 'vue3'
      ? { '@vitejs/plugin-vue': '^4.6.2', '@vitejs/plugin-vue-jsx': '^3.1.0' }
      : { '@vitejs/plugin-react': '^4.3.0', '@babel/plugin-proposal-decorators': '^7.24.1' })
  }
  return { name: 'taro-repro', private: true, dependencies, devDependencies }
}

function validate (input: Record<string, unknown>): asserts input is Settings {
  assert.ok(input && typeof input === 'object' && Object.keys(input).every(key => Object.hasOwn(options, key)),
    'Supply only framework, compiler, target and symptom')
  for (const [key, values] of Object.entries(options)) {
    assert.ok(values.some(value => value === input[key]), 'Expected ' + key + ' from ' + values.join(', '))
  }
}

// Only trusted fixture sources enter the project. Never interpolate issue prose.
export function reproReport (input: Record<string, unknown>) {
  validate(input)
  const { framework, compiler, target, symptom } = input
  const subpackages = symptom === 'subpackages'
  assert.ok(!subpackages || framework === 'react', 'The subpackages fixture requires React')
  const fixture = 'tests/__tests__/fixtures/' + (subpackages ? 'subpackages' : framework)
  const page = 'src/pages/index/index.' + (framework === 'react' ? 'jsx' : 'vue')
  const paths = ['babel.config.js', 'src/app.config.js', 'src/app.js', 'src/app.css', 'src/pages/index/index.config.js', page]
  if (subpackages) {
    paths.push('src/packageA/common.js', 'src/packageA/detail/index.css')
    for (const name of ['detail', 'my']) paths.push('src/packageA/' + name + '/index.config.js', 'src/packageA/' + name + '/index.jsx')
  } else {
    paths.push('src/pages/index/index.css')
  }
  const config = { projectName: 'taro-repro', framework, compiler, sourceRoot: 'src', outputRoot: 'dist' }
  const files: Record<string, string> = {
    'package.json': JSON.stringify(manifest(input), null, 2) + '\n',
    'config/index.js': 'module.exports = ' + JSON.stringify(config, null, 2) + '\n'
  }
  for (const path of paths) files[path] = readFileSync(new URL('../../../' + fixture + '/' + path, import.meta.url), 'utf8')
  // These two literal navigation URLs are public routes in the reviewed split fixture.
  const preview = { ...files }
  if (subpackages) preview[page] = preview[page].replace(/url: '\/packageA\/(detail|my)\/index'/g, 'public-route')
  assert.ok(privacy(preview).clear, 'Review sensitive fixture fields before exporting')
  const build = 'pnpm exec taro build --type ' + target
  const check = {
    entry: 'Inspect app.json pages, pages/index/index.js and the page template .' + templates[target] + ' under dist.',
    watch: 'After each rebuild, check dist/pages/index/index.js for the latest marker and stop the watcher.',
    subpackages: 'Inspect app.json and both packageA page scripts. Navigate to detail and my on the target.'
  }
  const control = {
    entry: 'Keep a successful unchanged build before reducing the reported change to one input.',
    watch: 'Compare the second rebuild with a fresh build of the same final source.',
    subpackages: 'Compare with the entry fixture using the same compiler and target.'
  }
  return {
    fixture,
    command: symptom === 'watch' ? build + ' --watch' : build,
    edit: symptom === 'watch' ? 'After the initial build, replace Hello world in ' + page + ' with marker-one, then marker-two.' : null,
    check: check[symptom],
    control: control[symptom],
    files
  }
}

// Explicit CLI only. The caller cannot select a destination or supply file names.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    assert.ok(process.argv.length === 3 && process.argv[2] === '--export', 'Expected --export and JSON on stdin')
    const { files, ...plan } = reproReport(JSON.parse(readFileSync(0, 'utf8')))
    const directory = mkdtempSync(join(tmpdir(), 'taro-repro-'))
    try {
      for (const [name, source] of Object.entries(files)) {
        const file = join(directory, name)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, source, { flag: 'wx' })
      }
      process.stdout.write(JSON.stringify({ directory, ...plan }, null, 2) + '\n')
    } catch (error) {
      rmSync(directory, { recursive: true, force: true })
      throw error
    }
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Expected valid JSON' : error instanceof Error ? error.message : 'Export failed')
    process.exitCode = 1
  }
}
