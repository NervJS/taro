import * as fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

import test from 'ava'
import { register } from 'ts-node'

import binding from '../binding.js'

const packagesDir = fileURLToPath(new URL('../../../packages/', import.meta.url))
// Binding tests run before the workspace packages are built.
const typescript = register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', esModuleInterop: true } })
const { updateConfig } = createRequire(import.meta.url)(join(packagesDir, 'taro-plugin-generator/src/generators/tailwindcss/config.ts'))

class TsconfigPathsPlugin {}
class UnifiedWebpackPluginV5 {}

async function renderConfig (t, tailwind = false) {
  const root = await fs.mkdtemp(join(tmpdir(), 'taro-ts-paths-'))
  t.teardown(() => fs.rm(root, { recursive: true, force: true }))
  const creator = new binding.Creator(join(packagesDir, 'taro-cli'), root)
  const options = {
    projectName: 'demo',
    template: 'default',
    framework: binding.FrameworkType.React,
    compiler: binding.CompilerType.Webpack5,
    typescript: true,
    platforms: ['weapp', 'h5']
  }
  await creator.createFileFromTemplate('default', 'config/index.js', 'config/index.ts', options)
  await creator.createFileFromTemplate('default', 'tsconfig.json', 'tsconfig.json', options)
  const configPath = join(root, 'config/index.ts')
  if (tailwind) {
    await updateConfig({ compilerType: 'webpack5', ctx: { helper: { fs }, paths: { configPath } } })
  }

  const modules = {
    '@tarojs/cli': { defineConfig: config => config },
    'tsconfig-paths-webpack-plugin': TsconfigPathsPlugin,
    'weapp-tailwindcss/webpack': { UnifiedWebpackPluginV5 },
    './dev': {},
    './prod': {}
  }
  const load = name => {
    if (!Object.hasOwn(modules, name)) throw new Error(`Unexpected config import: ${name}`)
    return modules[name]
  }
  load.resolve = createRequire(configPath).resolve
  const exports = {}
  const source = await fs.readFile(configPath, 'utf8')
  runInNewContext(typescript.compile(source, configPath), { exports, require: load, process: { env: {} } })
  return { config: await exports.default(Object.assign, {}), tsconfig: await fs.realpath(join(root, 'tsconfig.json')) }
}

function checkWebpackPaths (t, webpackChain) {
  const plugins = new Map()
  const resolve = { plugin: name => ({ use: plugin => plugins.set(name, plugin) }) }
  webpackChain({ resolve, merge: options => plugins.set('tailwind', options.plugin.install.plugin) })
  t.is(plugins.get('tsconfig-paths'), TsconfigPathsPlugin)
  return plugins
}

test('Webpack 5 registers tsconfig paths for mini and H5', async t => {
  const { config } = await renderConfig(t)
  checkWebpackPaths(t, config.mini.webpackChain)
  checkWebpackPaths(t, config.h5.webpackChain)
})

test('Rspack uses the generated tsconfig for mini and H5 without resolve.plugin', async t => {
  const { config, tsconfig } = await renderConfig(t)
  for (const target of [config.mini, config.h5]) {
    const resolve = new Map()
    target.webpackChain({ resolve })
    // require.resolve can retain the Windows temp directory's 8.3 short name.
    t.is(await fs.realpath(resolve.get('tsConfig')), tsconfig)
  }
})

test('enabling Tailwind CSS preserves the mini Webpack 5 paths plugin', async t => {
  const { config } = await renderConfig(t, true)
  const plugins = checkWebpackPaths(t, config.mini.webpackChain)
  t.is(plugins.get('tailwind'), UnifiedWebpackPluginV5)
})
