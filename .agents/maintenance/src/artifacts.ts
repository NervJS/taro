import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { missingPlugins } from '../../skills/taro-runner-compatibility/scripts/vite-peers.ts'
import { loadFastGlob } from './workspace-deps.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))

export type ArtifactOutput = {
  path: string
  status: 'present' | 'missing' | 'empty' | 'invalid-wasm' | 'no-reference' | 'different' | 'source-newer'
  reference?: string
  newer?: string
  platformPackageResolvable?: boolean
}

export function hostTarget (platform = process.platform, arch = process.arch) {
  const host = platform + '-' + arch
  if (host === 'linux-arm') return 'linux-arm-gnueabihf'
  if (platform === 'linux') {
    const report = process.report.getReport()
    const header = 'header' in report && report.header
    const glibc = header && typeof header === 'object' && 'glibcVersionRuntime' in header && header.glibcVersionRuntime
    return host + (glibc ? '-gnu' : '-musl')
  }
  return platform === 'win32' ? host + '-msvc' : host
}

// Check local outputs without importing JS, loading native code or running builds.
export function artifacts (cwd = root, target = hostTarget()) {
  const outputs: ArtifactOutput[] = []
  const stat = (file: string) => statSync(join(cwd, file), { throwIfNoEntry: false })
  const bytes = (file: string) => readFileSync(join(cwd, file))
  function inspect (path: string, sources: string[], reference?: string) {
    const file = stat(path)
    const result: ArtifactOutput = { path, status: 'present' }
    outputs.push(result)
    if (!file?.isFile()) result.status = 'missing'
    else if (!file.size) result.status = 'empty'
    else if (path.endsWith('.wasm') && !WebAssembly.validate(bytes(path))) result.status = 'invalid-wasm'
    else if (reference && !stat(reference)?.isFile()) result.status = 'no-reference'
    else if (reference && !bytes(path).equals(bytes(reference))) result.status = 'different'
    else {
      const newer = sources.find(source => {
        const input = stat(source)
        return input && input.mtimeMs > file.mtimeMs
      })
      if (newer) {
        result.status = 'source-newer'
        result.newer = newer
      }
    }
    if (reference) result.reference = reference
    return result
  }

  const entries: Record<string, string[]> = {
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
  const glob = loadFastGlob()
  const inputs = (patterns: string[]) => glob.sync(patterns, {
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
      if (!(error instanceof Error && 'code' in error && error.code === 'MODULE_NOT_FOUND')) throw error
      binding.platformPackageResolvable = false
    }
  }
  const packages = join(cwd, 'packages')
  const missingVitePeers = { react: missingPlugins(packages, 'react'), vue3: missingPlugins(packages, 'vue3') }
  return { target, checked: outputs.length, attention: outputs.filter(item => item.status !== 'present').length, missingVitePeers, outputs }
}
