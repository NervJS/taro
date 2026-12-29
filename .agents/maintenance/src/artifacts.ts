import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { missingPlugins } from '../../skills/taro-runner-compatibility/scripts/vite-peers.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const glob = createRequire(new URL('../../../packages/project-graph/package.json', import.meta.url))('fast-glob')

export function hostTarget (platform = process.platform, arch = process.arch) {
  const host = platform + '-' + arch
  if (host === 'linux-arm') return 'linux-arm-gnueabihf'
  if (platform === 'linux') return host + ((process.report.getReport() as any).header.glibcVersionRuntime ? '-gnu' : '-musl')
  return platform === 'win32' ? host + '-msvc' : host
}

// Check local outputs without importing JS, loading native code or running builds.
export function artifacts (cwd = root, target = hostTarget()) {
  const outputs = []
  const stat = file => statSync(join(cwd, file), { throwIfNoEntry: false })
  const bytes = file => readFileSync(join(cwd, file))
  function inspect (path, sources, reference?: any) {
    const file = stat(path)
    const result: Record<string, any> = { path, status: 'present' }
    outputs.push(result)
    if (!file?.isFile()) result.status = 'missing'
    else if (!file.size) result.status = 'empty'
    else if (path.endsWith('.wasm') && !WebAssembly.validate(bytes(path))) result.status = 'invalid-wasm'
    else if (reference && !stat(reference)?.isFile()) result.status = 'no-reference'
    else if (reference && !bytes(path).equals(bytes(reference))) result.status = 'different'
    else {
      const newer = sources.find(source => stat(source)?.mtimeMs > file.mtimeMs)
      if (newer) Object.assign(result, { status: 'source-newer', newer })
    }
    if (reference) result.reference = reference
    return result
  }

  const entries = {
    'project-graph': ['cli.js'],
    'taro-cli': ['cli.js'],
    'taro-helper': ['index.js'],
    'taro-service': ['index.js'],
    shared: ['index.cjs.js'],
    'taro-runner-utils': ['index.js', 'bundler/miniPlugin.js'],
    'taro-platform-h5': ['definition.json'],
    'taro-rspack-runner': ['index.mini.js', 'index.h5.js', 'utils/context.js'],
    'taro-webpack5-runner': ['index.mini.js', 'index.h5.js'],
    'taro-vite-runner': ['index.mini.js', 'index.h5.js']
  }
  for (const adapter of ['framework-react', 'framework-vue3', 'platform-weapp', 'platform-jd',
    'platform-qq', 'platform-alipay', 'platform-swan', 'platform-tt']) {
    entries['taro-' + adapter] = ['index.js']
  }
  const inputs = patterns => glob.sync(patterns, {
    cwd, followSymbolicLinks: false, ignore: ['**/__tests__/**', '**/node_modules/**']
  }).sort()
  for (const [name, files] of Object.entries(entries)) {
    const dir = 'packages/' + name
    const sources = inputs([dir + '/src/**/*.{ts,tsx,js,jsx,json}', dir + '/tsconfig.json', dir + '/package.json'])
    for (const file of files) inspect(dir + '/dist/' + file, sources)
  }
  for (const name of ['comp', 'comp-new-blended', 'custom-wrapper']) {
    const runner = 'packages/taro-rspack-runner/'
    inspect(runner + 'dist/template/' + name + '.js', [], runner + 'src/template/' + name + '.ts')
  }
  for (const name of ['compile_mode', 'compile_mode_pre_process', 'define_config']) {
    const crate = 'swc_plugin_' + name
    const file = crate + '.wasm'
    const built = 'target/wasm32-wasip1/release/' + file
    const reference = stat(built) ? built : 'packages/taro-helper/swc-backup/' + file
    inspect('packages/taro-helper/swc/' + file, inputs(['crates/' + crate + '/{src/**/*.rs,Cargo.toml}']), reference)
  }
  const native = 'crates/native_binding/'
  const binary = native + 'taro.' + target + '.node'
  const binding = inspect(binary, inputs(['crates/{native_binding,taro_init}/{src/**/*.rs,Cargo.toml,build.rs}', 'Cargo.lock']))
  if (binding.status === 'missing') {
    try {
      createRequire(join(cwd, native, 'binding.js')).resolve('@tarojs/binding-' + target)
      binding.platformPackageResolvable = true
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error
      binding.platformPackageResolvable = false
    }
  }
  const missingVitePeers = Object.fromEntries(['react', 'vue3'].map(framework =>
    [framework, missingPlugins(join(cwd, 'packages'), framework)]))
  return { target, checked: outputs.length, attention: outputs.filter(item => item.status !== 'present').length, missingVitePeers, outputs }
}
