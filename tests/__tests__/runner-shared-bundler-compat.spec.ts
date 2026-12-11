import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { BundlerModule, createBundlerModule } from '@tarojs/runner-utils/bundler/config/BundlerModule'
import { BundlerPlugin, createBundlerPlugin } from '@tarojs/runner-utils/bundler/config/BundlerPlugin'
import { getH5DevServerOptions } from '@tarojs/runner-utils/bundler/devServer'
import { runH5Build } from '@tarojs/runner-utils/bundler/runner'
import MiniSplitChunksPlugin from '@tarojs/webpack5-runner/dist/plugins/MiniSplitChunksPlugin'
import { WebpackModule } from '@tarojs/webpack5-runner/dist/webpack/WebpackModule'
import WebpackPlugin from '@tarojs/webpack5-runner/dist/webpack/WebpackPlugin'
import { AsyncSeriesHook, SyncHook } from 'tapable'

const webpack = jest.requireActual('webpack')
const repoRoot = path.resolve(__dirname, '../..')
const tscScript = require.resolve('typescript/bin/tsc', { paths: [repoRoot] })
const runnerUtilsRoot = path.resolve(repoRoot, 'packages/taro-runner-utils')
const webpack5RunnerRoot = path.resolve(repoRoot, 'packages/taro-webpack5-runner')

function expectTscOk (cwd: string, args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [tscScript, ...args], { cwd, encoding: 'utf8' })
  expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: '', stderr: '' })
}

function withTempDir (prefix: string, fn: (dir: string) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  try {
    fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe('shared bundler compatibility', () => {
  test('WebpackModule and WebpackPlugin keep class exports and destructured static calls', () => {
    const { getLoader, getCSSLoader, getExtractCSSLoader } = WebpackModule
    const { getProviderPlugin, getDefinePlugin } = WebpackPlugin

    expect(new WebpackModule()).toBeInstanceOf(WebpackModule)
    expect(new WebpackPlugin()).toBeInstanceOf(WebpackPlugin)
    expect(getLoader('css-loader', { importLoaders: 2 })).toEqual({
      loader: expect.stringContaining('css-loader'),
      options: { importLoaders: 2 },
    })
    expect(getCSSLoader({ modules: true }).options).toEqual({ importLoaders: 1, modules: true })
    expect(getExtractCSSLoader().loader).toBeDefined()
    expect(getProviderPlugin({ React: 'react' })).toEqual(WebpackPlugin.getProviderPlugin({ React: 'react' }))
    expect(getDefinePlugin([{ A: '1' }])).toEqual(WebpackPlugin.getDefinePlugin([{ A: '1' }]))

    withTempDir('taro-webpack-class-type-', tmpDir => {
      const scopeDir = path.join(tmpDir, 'node_modules', '@tarojs')
      fs.mkdirSync(scopeDir, { recursive: true })
      fs.symlinkSync(webpack5RunnerRoot, path.join(scopeDir, 'webpack5-runner'), 'junction')
      fs.symlinkSync(runnerUtilsRoot, path.join(scopeDir, 'runner-utils'), 'junction')

      const file = path.join(tmpDir, 'consumer.ts')
      fs.writeFileSync(file, [
        "import type { WebpackModule as DistMod } from '@tarojs/webpack5-runner/dist/webpack/WebpackModule'",
        "import type DistPlugin from '@tarojs/webpack5-runner/dist/webpack/WebpackPlugin'",
        "import type { WebpackModule as SrcMod } from '@tarojs/webpack5-runner/src/webpack/WebpackModule'",
        "import type SrcPlugin from '@tarojs/webpack5-runner/src/webpack/WebpackPlugin'",
        'export const accept = (a: DistMod, b: DistPlugin, c: SrcMod, d: SrcPlugin) => [a, b, c, d]',
      ].join('\n'))

      expectTscOk(tmpDir, [
        '--noEmit', '--skipLibCheck', '--allowJs', '--esModuleInterop',
        '--target', 'ES2015', '--module', 'CommonJS', '--moduleResolution', 'node', file,
      ])
    })
  })

  test('@tarojs/runner-utils published package resolves runtime and types', () => {
    withTempDir('taro-runner-utils-pkg-', tmpDir => {
      const pkgDir = path.join(tmpDir, 'node_modules', '@tarojs', 'runner-utils')
      fs.mkdirSync(pkgDir, { recursive: true })
      fs.copyFileSync(path.join(runnerUtilsRoot, 'package.json'), path.join(pkgDir, 'package.json'))
      fs.cpSync(path.join(runnerUtilsRoot, 'dist'), path.join(pkgDir, 'dist'), { recursive: true })

      // 模板由各 runner 自带（getTemplateDir 为抽象方法），共享层不发布模板
      expect(fs.existsSync(path.join(pkgDir, 'dist', 'template'))).toBe(false)

      const env = { ...process.env }
      delete env.NODE_PATH
      const nodeRes = spawnSync(process.execPath, ['-e', [
        "const path = require('node:path')",
        "const dir = path.resolve('node_modules/@tarojs/runner-utils')",
        'const expected = {',
        "  '@tarojs/runner-utils': 'dist/index.js',",
        "  '@tarojs/runner-utils/package.json': 'package.json',",
        "  '@tarojs/runner-utils/bundler/config/BundlerModule': 'dist/bundler/config/BundlerModule.js',",
        "  '@tarojs/runner-utils/bundler/config/BundlerModule.js': 'dist/bundler/config/BundlerModule.js',",
        "  '@tarojs/runner-utils/bundler/config/BundlerModule.d.ts': 'dist/bundler/config/BundlerModule.d.ts',",
        '}',
        'for (const [spec, rel] of Object.entries(expected)) {',
        "  const actual = path.relative(dir, require.resolve(spec)).replace(/\\\\/g, '/')",
        "  if (actual !== rel) throw new Error(spec + ' -> ' + actual)",
        '}',
      ].join('\n')], { cwd: tmpDir, env, encoding: 'utf8' })
      expect({ status: nodeRes.status, stderr: nodeRes.stderr }).toEqual({ status: 0, stderr: '' })

      const checkFile = path.join(tmpDir, 'check.ts')
      fs.writeFileSync(checkFile, [
        "import * as rootPkg from '@tarojs/runner-utils'",
        "import { BundlerModule as RuntimeModule } from '@tarojs/runner-utils/bundler/config/BundlerModule'",
        "import { BundlerPlugin as RuntimePlugin } from '@tarojs/runner-utils/bundler/config/BundlerPlugin'",
        "import type { BundlerModule as M1 } from '@tarojs/runner-utils/bundler/config/BundlerModule'",
        "import type { BundlerModule as M2 } from '@tarojs/runner-utils/bundler/config/BundlerModule.js'",
        "import type { BundlerModule as M3 } from '@tarojs/runner-utils/bundler/config/BundlerModule.d.ts'",
        'export const runtimeCheck = [RuntimeModule, RuntimePlugin, RuntimeModule.getLoader, RuntimePlugin.getPlugin]',
        'export type Check = [typeof rootPkg, M1, M2, M3]',
      ].join('\n'))

      for (const [mod, res] of [['CommonJS', 'node'], ['NodeNext', 'NodeNext'], ['ESNext', 'bundler']]) {
        expectTscOk(tmpDir, ['--noEmit', '--skipLibCheck', '--module', mod, '--moduleResolution', res, checkFile])
      }
    })
  })

  test('MiniSplitChunksPlugin honors subclass getSubpackageConfig and isExcludeModule overrides', () => {
    class CustomMiniSplitChunksPlugin extends MiniSplitChunksPlugin {
      getSubpackageConfig () {
        return [
          { root: 'packageA/', pages: ['detail/index'] },
          { root: 'packageB', pages: ['list/index'] },
          { root: 'packageIndie', pages: ['index'], independent: true },
        ]
      }

      isExcludeModule (module: any): boolean {
        return Boolean(module?.resource?.includes('excluded-helper'))
      }
    }

    const plugin = new CustomMiniSplitChunksPlugin({
      combination: { config: {} } as any,
      fileType: { style: '.wxss', config: '.json', script: '.js', templ: '.wxml', xs: '.wxs' },
    })
    const thisCompilation = new SyncHook(['compilation'])
    const optimizeChunks = new SyncHook(['chunks'])
    const superApplySpy = jest
      .spyOn(Object.getPrototypeOf(MiniSplitChunksPlugin.prototype), 'apply')
      .mockImplementation(() => {})

    try {
      plugin.apply({
        webpack,
        context: repoRoot,
        options: { entry: {}, output: { path: path.join(repoRoot, 'dist') }, mode: 'production', optimization: {} },
        hooks: { thisCompilation },
      } as any)

      expect(plugin.subRoots).toEqual(['packageA', 'packageB'])

      const chunkA = { name: 'packageA/detail/index' }
      const chunkB = { name: 'packageB/list/index' }
      const sharedMod = { resource: '/src/shared-helper.js', _identifier: 's', identifier: () => 's' }
      const excludedMod = { resource: '/src/excluded-helper.js', _identifier: 'e', identifier: () => 'e' }
      const chunkGraph = {
        getOrderedChunkModulesIterable: () => [sharedMod, excludedMod],
        getModuleChunks: () => [chunkA, chunkB],
        getModuleChunksIterable: () => [chunkA],
      }

      thisCompilation.call({
        chunkGraph,
        entries: new Map(),
        hooks: { optimizeChunks, afterOptimizeChunks: new SyncHook(['chunks']), processAssets: new AsyncSeriesHook(['assets']) },
      })
      optimizeChunks.call([chunkA, chunkB])

      expect(Array.from(plugin.subCommonDeps.values()).map(d => d.resource)).toEqual(['/src/shared-helper.js'])
      const vendors = plugin.getSubPackageVendorsCacheGroup()
      expect(vendors.packageA.test(excludedMod, { chunkGraph })).toBe(false)
      expect(vendors.packageA.test(sharedMod, { chunkGraph })).toBe(true)
    } finally {
      superApplySpy.mockRestore()
    }
  })

  test('MiniSplitChunksPlugin honors subclass getAppEntry and getConfigFilePath overrides', () => {
    withTempDir('taro-mini-split-chunks-hooks-', tmpDir => {
      const customEntry = path.join(tmpDir, 'custom-app.ts')
      const customEntryConfig = path.join(tmpDir, 'custom-app.config.js')
      const customConfigPath = path.join(tmpDir, 'override.config.json')

      fs.writeFileSync(customEntryConfig, `module.exports = ${JSON.stringify({
        subPackages: [
          { root: 'pkgFromEntry/', pages: ['a/index'] },
          { root: 'pkgIndie', pages: ['index'], independent: true },
        ],
      })}`)
      fs.writeFileSync(customConfigPath, JSON.stringify({
        subpackages: [
          { root: 'pkgFromConfig/', pages: ['b/index'] },
        ],
      }))

      class CustomEntryPlugin extends MiniSplitChunksPlugin {
        getAppEntry () {
          return customEntry
        }
      }

      class CustomConfigPathPlugin extends MiniSplitChunksPlugin {
        getConfigFilePath () {
          return customConfigPath
        }
      }

      const fileType = { style: '.wxss', config: '.json', script: '.js', templ: '.wxml', xs: '.wxs' }
      const entryPlugin = new CustomEntryPlugin({ combination: { config: {} } as any, fileType })
      const configPlugin = new CustomConfigPathPlugin({ combination: { config: {} } as any, fileType })
      const superApplySpy = jest
        .spyOn(Object.getPrototypeOf(MiniSplitChunksPlugin.prototype), 'apply')
        .mockImplementation(() => {})

      try {
        entryPlugin.apply({
          webpack,
          context: tmpDir,
          options: { entry: {}, output: { path: path.join(tmpDir, 'dist') }, mode: 'production', optimization: {} },
          hooks: { thisCompilation: new SyncHook(['compilation']) },
        } as any)
        expect(entryPlugin.subRoots).toEqual(['pkgFromEntry'])

        configPlugin.apply({
          webpack,
          context: tmpDir,
          options: { entry: () => ({}), output: { path: path.join(tmpDir, 'dist') }, mode: 'production', optimization: {} },
          hooks: { thisCompilation: new SyncHook(['compilation']) },
        } as any)
        expect(configPlugin.subRoots).toEqual(['pkgFromConfig'])
      } finally {
        superApplySpy.mockRestore()
      }
    })
  })

  test('exports BundlerModule and BundlerPlugin as runtime classes', () => {
    expect(typeof BundlerModule).toBe('function')
    expect(typeof BundlerModule.getLoader).toBe('function')
    expect(typeof BundlerPlugin).toBe('function')
    expect(typeof BundlerPlugin.getPlugin).toBe('function')
  })

  test('supports legacy options in createBundlerModule and createBundlerPlugin', () => {
    const FakeExtractPlugin = { loader: '/fake/extract-loader.js' }
    const FakeCopyPlugin = class FakeCopy {}
    const FakeBarPlugin = class FakeBar {}
    const FakeDefinePlugin = class FakeDefine {}

    const CustomModule = createBundlerModule({
      resolveLoader: id => `/resolved/${id}`,
      loadModule: id => (id === 'mini-css-extract-plugin' ? FakeExtractPlugin : {}),
    })
    expect(CustomModule.getLoader('css-loader').loader).toBe('/resolved/css-loader')
    expect(CustomModule.getExtractCSSLoader()).toEqual({ loader: '/fake/extract-loader.js' })

    const CustomPlugin = createBundlerPlugin({
      bundler: { DefinePlugin: FakeDefinePlugin, ProvidePlugin: FakeDefinePlugin },
      loadModule: id => {
        if (id === 'copy-webpack-plugin') return FakeCopyPlugin
        if (id === 'mini-css-extract-plugin') return FakeExtractPlugin
        return {}
      },
      webpackBarPluginClass: FakeBarPlugin,
    })
    expect(CustomPlugin.getMiniCssExtractPlugin({}).plugin).toBe(FakeExtractPlugin)
    expect(CustomPlugin.getWebpackBarPlugin({}).plugin).toBe(FakeBarPlugin)
    expect(CustomPlugin.getDefinePlugin([{ A: '1' }]).plugin).toBe(FakeDefinePlugin)
  })

  test('supports legacy boolean 3rd argument in getH5DevServerOptions', async () => {
    const appPath = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-runner-utils-compat-'))
    try {
      fs.mkdirSync(path.join(appPath, 'src'), { recursive: true })
      fs.writeFileSync(path.join(appPath, 'src', 'app.config.js'), 'export default { pages: [] }\n')

      const opts = await getH5DevServerOptions(appPath, {
        sourceRoot: 'src',
        outputRoot: 'dist',
        publicPath: '/',
        devServer: {
          host: '127.0.0.1',
          port: 10087,
          https: true,
        },
      } as any, true)

      expect(opts.server).toBe('https')
      expect(opts.https).toBeUndefined()
    } finally {
      fs.rmSync(appPath, { recursive: true, force: true })
    }
  })

  test('allows calling runH5Build in watch mode without adapter and defaults to webpack https option', async () => {
    const appPath = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-runner-utils-compat-'))
    try {
      fs.mkdirSync(path.join(appPath, 'src'), { recursive: true })
      fs.writeFileSync(path.join(appPath, 'src', 'app.config.js'), 'export default { pages: [] }\n')

      let capturedDevServerOptions: Record<string, any> | undefined
      const createCompiler = jest.fn(() => ({
        hooks: {
          emit: { tapAsync: jest.fn() },
          done: { tap: jest.fn() },
          failed: { tap: jest.fn() },
          beforeCompile: { tap: jest.fn() },
          invalid: { tap: jest.fn() },
        },
      }))
      const startCallback = jest.fn((cb: () => void) => cb())
      const createDevServer = jest.fn((devServerOptions: Record<string, any>) => {
        capturedDevServerOptions = devServerOptions
        return { startCallback }
      })

      await runH5Build({
        appPath,
        config: {
          isWatch: true,
          entry: { app: ['./src/app.ts'] },
          sourceRoot: 'src',
          outputRoot: 'dist',
          publicPath: '/',
          devServer: {
            host: '127.0.0.1',
            port: 10086,
            open: false,
          },
        } as any,
        bundlerConfig: {
          output: { path: path.join(appPath, 'dist'), publicPath: '/' },
          devServer: {},
        },
        isBuildNativeComp: false,
        createCompiler,
        createDevServer,
      })

      expect(createCompiler).toHaveBeenCalledTimes(1)
      expect(createDevServer).toHaveBeenCalledTimes(1)
      expect(startCallback).toHaveBeenCalledTimes(1)
      expect(capturedDevServerOptions?.https).toBe(false)
      expect(capturedDevServerOptions?.server).toBeUndefined()
    } finally {
      fs.rmSync(appPath, { recursive: true, force: true })
    }
  })
})
