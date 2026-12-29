import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { META_TYPE } from '@tarojs/helper'
import { guardSplitChunksCacheGroups } from '@tarojs/runner-utils/bundler/asyncSubPackagePlugin'
import { afterAll, describe, expect, test, vi } from 'vitest'

import AsyncSubPackagePlugin from '../src/plugins/AsyncSubPackagePlugin'
import BuildNativePlugin from '../src/plugins/BuildNativePlugin'
import TaroMiniPlugin from '../src/plugins/MiniPlugin'
import MiniSplitChunksPlugin from '../src/plugins/MiniSplitChunksPlugin'
import { normalizeAsyncSubPackageRules } from '../src/utils/asyncSubPackageConfig'

const runnerRequire = createRequire(path.resolve(__dirname, '../package.json'))
const webpack = runnerRequire('webpack')
const MiniCssExtractPlugin = runnerRequire('mini-css-extract-plugin')
const { SyncHook } = runnerRequire('tapable')
const testsRequire = createRequire(path.resolve(__dirname, '../../../tests/package.json'))
const { createFsFromVolume, Volume } = testsRequire('memfs')

const tempDirs: string[] = []

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

function createFixture (nestedPage = false, devOnlyHelperImport = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-async-file-'))
  tempDirs.push(dir)
  const write = (relative: string, content: string) => {
    const file = path.join(dir, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }

  const sub1Page = nestedPage ? 'pages/sub1/detail/index' : 'pages/sub1/index'
  const only1Request = nestedPage ? '../only1' : './only1'
  const heavyRequest = nestedPage ? '../../../components/heavy/index' : '../../components/heavy/index'
  write(`${sub1Page}.js`, `export function load () { return Promise.all([import('${only1Request}'), import('${heavyRequest}')]) }\n`)
  write('pages/sub2/index.js', `export function load () { return Promise.all([import('./only2'), import('../../components/heavy/index')]) }\n`)
  write('pages/sub1/only1.js', `import './only1.css'\nexport const MARK = 'only1'\nexport default 'only1'\n`)
  write('pages/sub1/only1.css', '.only1 { color: red; }\n')
  const devImport = devOnlyHelperImport ? `import { helperValue } from '../../components/heavy/helper'\nif (process.env.NODE_ENV !== 'production') console.log(helperValue)\n` : ''
  write('pages/sub2/only2.js', `${devImport}import './only2.css'\nexport const MARK = 'only2'\nexport default 'only2'\n`)
  write('pages/sub2/only2.css', '.only2 { color: green; }\n')
  write('components/heavy/index.js', `import { helperValue } from './helper'\nimport './index.css'\nexport const MARK = 'heavy'\nexport const HELPER = helperValue\nexport default 'heavy'\n`)
  write('components/heavy/helper.js', `export const helperValue = 'heavy-helper'\n`)
  write('components/heavy/index.css', '.heavy { color: black; }\n')
  return dir
}

function createRules () {
  return normalizeAsyncSubPackageRules([
    { test: 'pages/sub1/only1', root: 'pages/sub1-async' },
    { test: 'pages/sub2/only2', root: 'pages/sub2-async' },
    { test: 'components/heavy/index', root: 'pages/shared-async' },
  ])
}

function compile (only1Root = 'pages/sub1-async', nestedPage = false, only2Root = 'pages/sub2-async', options: { mainPage?: boolean, devOnlyHelperImport?: boolean } = {}): Promise<{ assets: Record<string, string>, errors: string[], appJson: any }> {
  const fixtureDir = createFixture(nestedPage, options.devOnlyHelperImport)
  const sub1Page = nestedPage ? 'pages/sub1/detail/index' : 'pages/sub1/index'
  const cacheGroups: any = {
    common: { chunks: 'all', minChunks: 2, name: 'common' },
  }
  const appConfig = {
    pages: options.mainPage ? [sub1Page] : [],
    subPackages: [
      ...(options.mainPage ? [] : [{ root: 'pages/sub1', pages: [nestedPage ? 'detail/index' : 'index'] }]),
      { root: 'pages/sub2', pages: ['index'] },
    ],
  }

  return new Promise((resolve, reject) => {
    const compiler = webpack({
      context: fixtureDir,
      mode: options.devOnlyHelperImport ? 'production' : 'development',
      target: 'web',
      cache: false,
      devtool: false,
      entry: {
        [sub1Page]: path.join(fixtureDir, `${sub1Page}.js`),
        'pages/sub2/index': path.join(fixtureDir, 'pages/sub2/index.js'),
      },
      output: {
        path: path.join(fixtureDir, 'output'),
        filename: '[name].js',
        chunkFilename: '[name].js',
      },
      optimization: {
        emitOnErrors: true,
        minimize: false,
        splitChunks: {
          chunks: 'all',
          minSize: 0,
          cacheGroups,
        },
      },
      module: {
        rules: [{
          test: /\.css$/,
          use: [MiniCssExtractPlugin.loader, runnerRequire.resolve('css-loader')],
        }],
      },
      plugins: [new MiniCssExtractPlugin({ filename: '[name].wxss' })],
    })
    compiler.outputFileSystem = createFsFromVolume(new Volume())
    compiler.hooks.thisCompilation.tap('BusinessPageAssets', (compilation: any) => {
      compilation.hooks.processAssets.tap({ name: 'BusinessPageAssets', stage: 0 }, () => {
        const { RawSource } = webpack.sources
        compilation.emitAsset(`${sub1Page}.json`, new RawSource('{"navigationBarTitleText":"Business page"}'))
        compilation.emitAsset(`${sub1Page}.wxml`, new RawSource('<view>Business page</view>'))
      })
    })

    const filesConfig: any = { app: { content: { ...appConfig } } }
    const miniPlugin: any = {
      appConfig,
      appEntry: path.join(fixtureDir, 'app.js'),
      filesConfig,
      options: {
        sourceDir: fixtureDir,
        fileType: { style: '.wxss', templ: '.wxml', config: '.json' },
        combination: { config: {} },
      },
      hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
      getConfigFilePath: () => path.join(fixtureDir, 'app.json'),
      getConfigPath: () => 'app.json',
    }

    const plugin = new AsyncSubPackagePlugin(miniPlugin)
    const rules = createRules()
    rules[0].roots = [only1Root]
    rules[1].roots = [only2Root]
    plugin.updateAsyncRules(rules)
    plugin.updateAsyncRuntimeRoots([
      { sourceRoot: '', asyncRoot: 'pages/sub1-async' },
      { sourceRoot: '', asyncRoot: 'pages/sub2-async' },
      { sourceRoot: '', asyncRoot: 'pages/shared-async' },
    ])
    plugin.apply(compiler)
    compiler.hooks.compilation.tap('AsyncRootRegistrationFixture', (compilation: any) => {
      compilation.hooks.processAssets.tap({ name: 'AsyncRootRegistrationFixture', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL }, () => {
        miniPlugin.hooks.afterGenerateFiles.call(compilation)
      })
    })

    compiler.run((error, stats) => {
      if (error) return reject(error)
      const errors = stats.hasErrors()
        ? stats.toJson({ all: false, errors: true }).errors!.map(item => item.message)
        : []
      const assets: Record<string, string> = {}
      for (const asset of stats.compilation.getAssets()) {
        assets[asset.name] = compiler.outputFileSystem.readFileSync(path.join(fixtureDir, 'output', asset.name), 'utf-8')
      }
      const appJson = JSON.parse(filesConfig.app.content ? JSON.stringify(filesConfig.app.content) : '{}')
      compiler.close(closeError => closeError ? reject(closeError) : resolve({ assets, errors, appJson }))
    })
  })
}

function jsAssets (assets: Record<string, string>, marker: string): string[] {
  return Object.keys(assets).filter(name => name.endsWith('.js') && assets[name].includes(marker))
}

describe('async subpackage file rules', () => {
  test('rejects an async placeholder that would replace an existing business page', async () => {
    const { assets, errors } = await compile('pages/sub1')
    expect(errors.some(error => error.includes('pages/sub1/index.js'))).toBe(true)
    expect(assets['pages/sub1/index.js']).toContain('webpackBootstrap')
    expect(assets['pages/sub1/index.json']).toBe('{"navigationBarTitleText":"Business page"}')
    expect(assets['pages/sub1/index.wxml']).toBe('<view>Business page</view>')
  })

  test('rejects a rule targeting a business root with a nested page', async () => {
    const { assets, errors, appJson } = await compile('pages/sub1', true)
    expect(errors.some(error => error.includes('pages/sub1') && error.includes('业务分包'))).toBe(true)
    expect(assets['pages/sub1/index.js']).toBeUndefined()
    expect(assets['pages/sub1/detail/index.js']).toContain('webpackBootstrap')
    expect(appJson.subPackages.find((item: any) => item.root === 'pages/sub1').pages).toEqual(['detail/index'])
  })

  test.each(['pages/sub1', 'pages'])('rejects an async root containing a main package page: %s', async (root) => {
    const { assets, errors, appJson } = await compile(root, true, 'pages/sub2-async', { mainPage: true })
    const page = 'pages/sub1/detail/index'
    expect(errors.some(error => error.includes(root) && error.includes(page) && error.includes('主包页面'))).toBe(true)
    expect(appJson.pages).toEqual([page])
    expect(appJson.subPackages.some((item: any) => item.root === root)).toBe(false)
    expect(assets[`${root}/index.js`]).toBeUndefined()
    expect(assets[`${page}.js`]).toContain('webpackBootstrap')
  })

  test.each(['pages/sub10', 'pages/sub1/lazy'])('allows an async root not containing the main package page: %s', async (root) => {
    const { assets, errors, appJson } = await compile(root, true, 'pages/sub2-async', { mainPage: true })
    expect(errors).toEqual([])
    expect(appJson.pages).toEqual(['pages/sub1/detail/index'])
    expect(appJson.subPackages.find((item: any) => item.root === root).pages).toEqual(['index'])
    expect(assets[`${root}/index.js`]).toContain('require(')
  })

  test.each([
    { root: 'pages/sub1/lazy', otherRoot: 'pages/sub2-async', conflictRoot: 'pages/sub1' },
    { root: 'pages', otherRoot: 'pages/sub2-async', conflictRoot: 'pages/sub1' },
    { root: 'pages/feature-async', otherRoot: 'pages/feature-async/lazy', conflictRoot: 'pages/feature-async/lazy' },
  ])('rejects nested subpackage roots: $root and $conflictRoot', async ({ root, otherRoot, conflictRoot }) => {
    const { assets, errors } = await compile(root, false, otherRoot)
    expect(errors.some(error => error.includes(root) && error.includes(conflictRoot) && error.includes('嵌套'))).toBe(true)
    expect(assets[`${root}/index.js`]).toBeUndefined()
    expect(assets[`${otherRoot}/index.js`]).toBeUndefined()
    expect(assets['pages/sub1/index.js']).toContain('webpackBootstrap')
  })

  test.each([
    { root: 'pages/sub10/lazy', otherRoot: 'pages/sub2-async' },
    { root: 'pages/feature-async', otherRoot: 'pages/feature-async2' },
    { root: 'pages/shared-async', otherRoot: 'pages/shared-async' },
  ])('allows non-nested or shared async roots: $root and $otherRoot', async ({ root, otherRoot }) => {
    const { assets, errors, appJson } = await compile(root, false, otherRoot)
    expect(errors).toEqual([])
    expect(assets[`${root}/index.js`]).toContain('require(')
    expect(assets[`${otherRoot}/index.js`]).toContain('require(')
    const roots = appJson.subPackages.map((item: any) => item.root)
    expect(roots.filter((item: string) => item === root)).toHaveLength(1)
    expect(roots.filter((item: string) => item === otherRoot)).toHaveLength(1)
  })

  test.each([true, false])('rejects nested active async roots before registration (hasScripts=%s)', (hasScripts) => {
    const plugin = new AsyncSubPackagePlugin({ appConfig: {}, options: { fileType: {} } } as any)
    plugin.updateAsyncRules(normalizeAsyncSubPackageRules([
      { test: 'first', root: 'async-a' },
      { test: 'second', root: 'async-a/lazy' },
    ]))
    ;(plugin as any).usedAsyncRoots = new Set(['async-a', 'async-a/lazy'])
    const { RawSource } = webpack.sources
    const compilation = {
      assets: (hasScripts ? { 'async-a/first.js': new RawSource('first'), 'async-a/lazy/second.js': new RawSource('second') } : {}) as Record<string, any>,
      errors: [] as Error[],
    }
    ;(plugin as any).createAsyncRootEntries(compilation, RawSource)
    expect(compilation.errors[0]?.message).toMatch(/async-a.*async-a\/lazy.*嵌套/)
    expect(compilation.assets['async-a/index.js']).toBeUndefined()
    expect(compilation.assets['async-a/lazy/index.js']).toBeUndefined()
  })

  test('distinguishes generated registrations from later business declarations of the same root', () => {
    const miniPlugin: any = {
      appConfig: { subPackages: [] },
      appEntry: '/fixture/app.js',
      options: { fileType: {} },
      hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
      getConfigFilePath: () => '/fixture/app.json',
    }
    const plugin = new AsyncSubPackagePlugin(miniPlugin)
    const rules = normalizeAsyncSubPackageRules([{ test: 'feature', root: 'async-a' }])
    plugin.updateAsyncRules(rules)
    plugin.apply()
    const { RawSource } = webpack.sources
    const createCompilation = () => ({
      assets: { 'async-a/chunk.js': new RawSource('chunk') } as Record<string, any>,
      errors: [] as Error[],
    })
    for (let round = 0; round < 2; round++) {
      plugin.updateAsyncRules(rules)
      ;(plugin as any).usedAsyncRoots.add('async-a')
      const compilation = createCompilation()
      // 真实构建先登记分包，再生成占位入口；下一轮可能复用这些配置对象。
      miniPlugin.hooks.afterGenerateFiles.call(compilation)
      ;(plugin as any).createAsyncRootEntries(compilation, RawSource)
      expect(compilation.errors).toEqual([])
      expect(compilation.assets['async-a/index.js'].source()).toBe("require('./chunk.js')")
      expect(miniPlugin.appConfig.subPackages).toEqual([{ root: 'async-a', pages: ['index'], independent: false }])
    }
    miniPlugin.appConfig = { subPackages: [{ root: 'async-a', pages: ['detail/index'] }] }
    const compilation = createCompilation()
    miniPlugin.hooks.afterGenerateFiles.call(compilation)
    ;(plugin as any).createAsyncRootEntries(compilation, RawSource)
    expect(compilation.errors[0]?.message).toMatch(/async-a.*业务分包/)
    expect(compilation.assets['async-a/index.js']).toBeUndefined()
  })

  test.each(['.js', '.json', '.wxml'])('preserves all entries when a placeholder %s path is occupied', (extension) => {
    const plugin = new AsyncSubPackagePlugin({ options: { fileType: {} } } as any)
    plugin.updateAsyncRootMap(new Map([['a', 'async-a'], ['b', 'async-b']]))
    const { RawSource } = webpack.sources
    const occupiedPath = `async-b/index${extension}`
    const original = new RawSource('business asset')
    const compilation = {
      assets: { 'async-a/chunk.js': new RawSource('a'), 'async-b/chunk.js': new RawSource('b'), [occupiedPath]: original },
      errors: [] as Error[],
    }
    ;(plugin as any).createAsyncRootEntries(compilation, RawSource)
    expect(compilation.errors[0]?.message).toContain(occupiedPath)
    expect(compilation.assets[occupiedPath]).toBe(original)
    expect(compilation.assets['async-a/index.js']).toBeUndefined()
  })

  test('ignores the fallback issuer of an import removed from the production build', async () => {
    const { assets, errors } = await compile('pages/sub1-async', false, 'pages/sub2-async', { devOnlyHelperImport: true })
    expect(errors).toEqual([])
    const helper = jsAssets(assets, 'heavy-helper')
    expect(helper.length).toBeGreaterThan(0)
    expect(helper.every(name => name.startsWith('pages/shared-async/'))).toBe(true)
  })

  test('routes each file rule to its own asyncRoot', async () => {
    const { assets, errors } = await compile()
    expect(errors).toEqual([])

    const only1 = jsAssets(assets, `MARK = 'only1'`)
    const only2 = jsAssets(assets, `MARK = 'only2'`)
    const heavy = jsAssets(assets, `MARK = 'heavy'`)
    const helper = jsAssets(assets, `helperValue = 'heavy-helper'`)

    expect(only1.length).toBeGreaterThan(0)
    expect(only2.length).toBeGreaterThan(0)
    expect(heavy.length).toBeGreaterThan(0)
    expect(helper.length).toBeGreaterThan(0)

    expect(only1.every(name => name.startsWith('pages/sub1-async/'))).toBe(true)
    expect(only2.every(name => name.startsWith('pages/sub2-async/'))).toBe(true)
    expect(heavy.every(name => name.startsWith('pages/shared-async/'))).toBe(true)
    expect(helper.every(name => name.startsWith('pages/shared-async/'))).toBe(true)
  }, 60000)

  test('registers only the used async roots and relocates styles to consumers', async () => {
    const { assets, appJson } = await compile()

    const roots = (appJson.subPackages || []).map((item: any) => item.root)
    expect(roots).toContain('pages/sub1-async')
    expect(roots).toContain('pages/sub2-async')
    expect(roots).toContain('pages/shared-async')

    expect(assets['pages/sub1/index.wxss']).toContain('.only1')
    expect(assets['pages/sub1/index.wxss']).toContain('.heavy')
    expect(assets['pages/sub2/index.wxss']).toContain('.only2')
    expect(assets['pages/sub2/index.wxss']).toContain('.heavy')
  }, 60000)
})

describe('async subpackage file rules container isolation', () => {
  function createContainerFixture () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-async-container-'))
    tempDirs.push(dir)
    const write = (relative: string, content: string) => {
      const file = path.join(dir, relative)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, content)
    }

    write('pages/sub1/index.js', `export function load () { return import('./container') }\n`)
    write('pages/sub1/container.js', `import '../../components/heavy/index'\nimport '../../components/light/index'\nexport const MARK = 'container'\nexport default 'container'\n`)
    write('components/heavy/index.js', `import { helperValue } from './helper'\nimport './index.css'\nexport const MARK = 'heavy'\nexport const HELPER = helperValue\nexport default 'heavy'\n`)
    write('components/heavy/helper.js', `export const helperValue = 'heavy-helper'\n`)
    write('components/heavy/index.css', '.heavy { color: black; }\n')
    write('components/light/index.js', `import './index.css'\nexport const MARK = 'light'\nexport default 'light'\n`)
    write('components/light/index.css', '.light { color: white; }\n')
    return dir
  }

  function compileContainer (): Promise<{ assets: Record<string, string>, errors: string[] }> {
    const fixtureDir = createContainerFixture()
    const cacheGroups: any = { common: { chunks: 'all', minChunks: 2, name: 'common' } }
    const appConfig = { pages: [], subPackages: [{ root: 'pages/sub1', pages: ['index'] }] }

    return new Promise((resolve, reject) => {
      const compiler = webpack({
        context: fixtureDir,
        mode: 'development',
        target: 'web',
        cache: false,
        devtool: false,
        entry: { 'pages/sub1/index': path.join(fixtureDir, 'pages/sub1/index.js') },
        output: { path: path.join(fixtureDir, 'output'), filename: '[name].js', chunkFilename: '[name].js' },
        optimization: { minimize: false, splitChunks: { chunks: 'all', minSize: 0, cacheGroups } },
        module: { rules: [{ test: /\.css$/, use: [MiniCssExtractPlugin.loader, runnerRequire.resolve('css-loader')] }] },
        plugins: [new MiniCssExtractPlugin({ filename: '[name].wxss' })],
      })
      compiler.outputFileSystem = createFsFromVolume(new Volume())

      const filesConfig: any = { app: { content: { ...appConfig } } }
      const miniPlugin: any = {
        appConfig,
        appEntry: path.join(fixtureDir, 'app.js'),
        filesConfig,
        options: {
          sourceDir: fixtureDir,
          fileType: { style: '.wxss', templ: '.wxml', config: '.json' },
          combination: { config: {} },
        },
        hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
        getConfigFilePath: () => path.join(fixtureDir, 'app.json'),
        getConfigPath: () => 'app.json',
      }

      const plugin = new AsyncSubPackagePlugin(miniPlugin)
      plugin.updateAsyncRules(normalizeAsyncSubPackageRules([
        { test: 'components/heavy/index', root: 'pages/heavy-async' },
      ]))
      plugin.updateAsyncRuntimeRoots([{ sourceRoot: '', asyncRoot: 'pages/heavy-async' }])
      plugin.apply(compiler)

      compiler.run((error, stats) => {
        if (error) return reject(error)
        const errors = stats.hasErrors() ? stats.toJson({ all: false, errors: true }).errors!.map(i => i.message) : []
        const assets: Record<string, string> = {}
        for (const asset of stats.compilation.getAssets()) {
          assets[asset.name] = compiler.outputFileSystem.readFileSync(path.join(fixtureDir, 'output', asset.name), 'utf-8')
        }
        compiler.close(closeError => closeError ? reject(closeError) : resolve({ assets, errors }))
      })
    })
  }

  test('fails loudly instead of silently misplacing an un-ruled light sibling', async () => {
    const { errors } = await compileContainer()
    expect(errors.join('\n')).toMatch(/无法安全拆分/)
    expect(errors.join('\n')).toMatch(/light/)
  }, 60000)
})

describe('async subpackage node_modules, shared vendor & component consumer', () => {
  function createCartScenarioFixture () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-async-cart-'))
    tempDirs.push(dir)
    const write = (relative: string, content: string) => {
      const file = path.join(dir, relative)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, content)
    }

    // 模拟双侧共用三方库 @example/checkbox 与纯异步三方组件 @example/cart-popup
    write('node_modules/@example/checkbox/package.json', '{"name":"@example/checkbox","main":"index.js"}\n')
    write('node_modules/@example/checkbox/index.js', `export const Checkbox = 'EXAMPLE_CHECKBOX_MARK'\n`)
    write('node_modules/@example/cart-popup/package.json', '{"name":"@example/cart-popup","main":"index.js"}\n')
    write('node_modules/@example/cart-popup/index.js', `import './popup.css'\nexport const CartPopup = 'EXAMPLE_CART_POPUP_MARK'\nexport default CartPopup\n`)
    write('node_modules/@example/cart-popup/popup.css', '.example-cart-popup { color: blue; }\n')

    // src 目录（对齐推荐模式：pages: [], components: ['pages/cart/index'], asyncSubPackages 指向并列 pages/cart-async）
    write('src/pages/cart/index.js', [
      `import { Checkbox } from '@example/checkbox'`,
      `export const USED = Checkbox`,
      `export function openPopup () { return Promise.all([import('../../components/popups/promo'), import('@example/cart-popup')]) }`,
    ].join('\n'))
    write('src/components/popups/promo.js', [
      `import { Checkbox } from '@example/checkbox'`,
      `import './promo.css'`,
      `export const Promo = 'PROMO_POPUP_MARK' + Checkbox`,
      `export default Promo`,
    ].join('\n'))
    write('src/components/popups/promo.css', '.cart-promo { background: #fff; }\n')
    return dir
  }

  function compileCartScenario (asyncRoot = 'pages/cart-async', options: { isBuildNativeComp?: boolean } = {}): Promise<{ assets: Record<string, string>, errors: string[], appJson: any }> {
    const fixtureDir = createCartScenarioFixture()
    const sourceDir = path.join(fixtureDir, 'src')

    const cacheGroups: any = {
      common: { chunks: 'all', minChunks: 2, name: 'common', priority: 1 },
      vendors: {
        chunks: 'all',
        minChunks: 2,
        name: 'vendors',
        priority: 10,
        test: (module: any) => /[\\/]node_modules[\\/]/.test(module?.resource || ''),
      },
    }

    const appConfig: any = {
      pages: [],
      components: ['pages/cart/index'],
      subPackages: [],
    }

    return new Promise((resolve, reject) => {
      const compiler = webpack({
        context: fixtureDir,
        mode: 'development',
        target: 'web',
        cache: false,
        devtool: false,
        entry: {
          'pages/cart/index': path.join(sourceDir, 'pages/cart/index.js'),
        },
        output: {
          path: path.join(fixtureDir, 'output'),
          filename: '[name].js',
          chunkFilename: '[name].js',
        },
        optimization: {
          emitOnErrors: true,
          minimize: false,
          runtimeChunk: { name: 'runtime' },
          splitChunks: {
            chunks: 'all',
            minSize: 0,
            cacheGroups,
          },
        },
        module: {
          rules: [{
            test: /\.css$/,
            use: [MiniCssExtractPlugin.loader, runnerRequire.resolve('css-loader')],
          }],
        },
        plugins: [new MiniCssExtractPlugin({ filename: '[name].wxss' })],
      })
      compiler.outputFileSystem = createFsFromVolume(new Volume())

      const filesConfig: any = { app: { content: { ...appConfig } } }
      const miniPlugin: any = {
        appConfig,
        appEntry: path.join(sourceDir, 'app.js'),
        filesConfig,
        options: {
          sourceDir,
          fileType: { style: '.wxss', templ: '.wxml', config: '.json' },
          combination: {
            isBuildNativeComp: Boolean(options.isBuildNativeComp),
            config: { isBuildNativeComp: Boolean(options.isBuildNativeComp) },
          },
        },
        hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
        getConfigFilePath: () => path.join(sourceDir, 'app.json'),
        getConfigPath: () => 'app.json',
      }

      const plugin = new AsyncSubPackagePlugin(miniPlugin)
      plugin.updateAsyncRules(normalizeAsyncSubPackageRules([
        {
          test: [/^src\/components\/popups\//, /^node_modules\/@example\/cart-popup\//],
          root: asyncRoot,
        },
      ]))
      plugin.updateAsyncRuntimeRoots([{ sourceRoot: '', asyncRoot }])
      plugin.apply(compiler)

      compiler.hooks.compilation.tap('CartAsyncRegistration', (compilation: any) => {
        compilation.hooks.processAssets.tap({ name: 'CartAsyncRegistration', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL }, () => {
          miniPlugin.hooks.afterGenerateFiles.call(compilation)
        })
      })

      compiler.run((error, stats) => {
        if (error) return reject(error)
        const errors = stats.hasErrors()
          ? stats.toJson({ all: false, errors: true }).errors!.map(item => item.message)
          : []
        const assets: Record<string, string> = {}
        for (const asset of stats.compilation.getAssets()) {
          assets[asset.name] = compiler.outputFileSystem.readFileSync(path.join(fixtureDir, 'output', asset.name), 'utf-8')
        }
        const appJson = JSON.parse(filesConfig.app.content ? JSON.stringify(filesConfig.app.content) : '{}')
        compiler.close(closeError => closeError ? reject(closeError) : resolve({ assets, errors, appJson }))
      })
    })
  }

  test('keeps dual-used vendor in sync bundle, routes node_modules rule to async subpackage, and relocates styles for component entries', async () => {
    const { assets, errors, appJson } = await compileCartScenario('pages/cart-async')
    expect(errors).toEqual([])

    // 1. 双侧共用三方库 @example/checkbox 不报错，且只打一份在同步包内（不出现在 pages/cart-async）
    const checkboxAssets = jsAssets(assets, 'EXAMPLE_CHECKBOX_MARK')
    expect(checkboxAssets.length).toBe(1)
    expect(checkboxAssets[0].startsWith('pages/cart-async/')).toBe(false)

    // 2. 命中 test: /^node_modules\/@example\/cart-popup\// 与 /^src\/components\/popups\// 的纯异步模块均进入异步分包
    const popupAssets = jsAssets(assets, 'EXAMPLE_CART_POPUP_MARK')
    const promoAssets = jsAssets(assets, 'PROMO_POPUP_MARK')
    expect(popupAssets.length).toBeGreaterThan(0)
    expect(promoAssets.length).toBeGreaterThan(0)
    expect(popupAssets.every(name => name.startsWith('pages/cart-async/'))).toBe(true)
    expect(promoAssets.every(name => name.startsWith('pages/cart-async/'))).toBe(true)

    // 3. 购物车主页作为 appConfig.components 入口时，异步分包样式正确回填至组件 wxss
    expect(assets['pages/cart/index.wxss']).toContain('.cart-promo')
    expect(assets['pages/cart/index.wxss']).toContain('.example-cart-popup')

    // 4. app.json 注册异步分包
    expect(appJson.subPackages.some((item: any) => item.root === 'pages/cart-async')).toBe(true)
  }, 60000)

  test('supports leading ../ sibling asyncRoot for host subpackage integration without nesting', async () => {
    const { assets, errors, appJson } = await compileCartScenario('../cart-async')
    expect(errors).toEqual([])

    // 1. 异步 chunk 与占位入口直接输出到 ../cart-async（与 outputRoot 并列，不嵌套）
    const popupAssets = jsAssets(assets, 'EXAMPLE_CART_POPUP_MARK')
    const promoAssets = jsAssets(assets, 'PROMO_POPUP_MARK')
    expect(popupAssets.length).toBeGreaterThan(0)
    expect(promoAssets.length).toBeGreaterThan(0)
    expect(popupAssets.every(name => name.startsWith('../cart-async/'))).toBe(true)
    expect(promoAssets.every(name => name.startsWith('../cart-async/'))).toBe(true)
    expect(assets['../cart-async/index.js']).toContain('require(')

    // 2. runtime.js 生成 ../cart-async 相对路径，供宿主分包内 runtime 直接 require.async
    expect(assets['runtime.js']).toContain('"../cart-async"')

    // 3. 样式仍正确回填到购物车 component 的 wxss
    expect(assets['pages/cart/index.wxss']).toContain('.cart-promo')
    expect(assets['pages/cart/index.wxss']).toContain('.example-cart-popup')

    // 4. 外部 ../ 路径不写入 dist/app.json 的 subPackages（由宿主 wxapp app.json 登记）
    expect(appJson.subPackages.some((item: any) => item.root === '../cart-async')).toBe(false)
  }, 60000)

  test('skips emitting app.json under native-components + --new-blended mode while keeping sibling async subpackage outputs', async () => {
    const { assets, errors } = await compileCartScenario('../cart-async', { isBuildNativeComp: true })
    expect(errors).toEqual([])
    expect(assets['app.json']).toBeUndefined()
    expect(assets['../cart-async/index.js']).toContain('require(')
    expect(assets['runtime.js']).toContain('"../cart-async"')
    expect(assets['pages/cart/index.wxss']).toContain('.cart-promo')
    expect(assets['pages/cart/index.wxss']).toContain('.example-cart-popup')
  }, 60000)

  test.each([
    [undefined, '../cart/shared-async-v1'],
    ['', '../cart/shared-async-v1'],
    ['../provider/index.js', '../provider'],
  ])('rejects a chunk root resolving to the shared entry (%s, %s)', (request, root) => {
    const plugin = Object.create(TaroMiniPlugin.prototype)
    const config = { sharedRuntime: true, sharedRuntimeAsyncRequest: request, sharedRuntimeEmitAsyncProvider: false }
    plugin.options = { combination: { config, outputDir: path.resolve('dist/cart') } }
    plugin.appConfig = { asyncSubPackages: [{ test: 'components/Panel', root }] }
    plugin.asyncSubPackagePlugin = {
      updateAsyncRootMap: vi.fn(), updateAsyncRules: vi.fn(), updateAsyncRuntimeRoots: vi.fn(), apply: vi.fn(),
    }
    expect(() => plugin.applyAsyncSubPackagePlugin({})).toThrow('会覆盖共享运行时入口')
    expect(plugin.asyncSubPackagePlugin.apply).not.toHaveBeenCalled()
  })

  test('resolves the injected native runtime through the project alias', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-native-alias-'))
    tempDirs.push(dir)
    const runtimePath = 'platform-runtime'
    fs.mkdirSync(path.join(dir, 'node_modules'))
    fs.writeFileSync(path.join(dir, 'node_modules/platform-runtime.js'), 'globalThis.builtin = true')
    fs.writeFileSync(path.join(dir, 'custom.js'), 'globalThis.custom = true')
    fs.writeFileSync(path.join(dir, 'runtime.js'), 'export const Current = {}')
    fs.writeFileSync(path.join(dir, 'entry.js'), "import '@tarojs/runtime'")
    const plugin = Object.create(BuildNativePlugin.prototype)
    plugin.context = dir
    plugin.options = { runtimePath }
    const compiler = webpack({
      context: dir,
      entry: './entry.js',
      mode: 'none',
      output: { path: path.join(dir, 'dist'), filename: 'entry.js' },
      resolve: { alias: { '@tarojs/runtime$': path.join(dir, 'runtime.js'), 'platform-runtime$': path.join(dir, 'custom.js') } },
    })
    plugin.addLoader(compiler)
    try {
      await new Promise<void>((resolve, reject) => compiler.run((error, stats) => {
        if (error) return reject(error)
        if (stats.hasErrors()) return reject(new Error(stats.toString('errors-only')))
        resolve()
      }))
      const bundle = fs.readFileSync(path.join(dir, 'dist/entry.js'), 'utf8')
      expect(bundle).toContain('globalThis.custom')
      expect(bundle).not.toContain('globalThis.builtin')
    } finally {
      await new Promise<void>((resolve, reject) => compiler.close(error => error ? reject(error) : resolve()))
    }
  })

  test.each([true, false])('BuildNativePlugin registers addLoadChunksPlugin only once (newBlended=%s)', (newBlended) => {
    const noopHook = () => ({ tap: () => {}, tapAsync: () => {} })
    const compiler: any = {
      context: '/tmp',
      options: { entry: { app: '/tmp/app.js' } },
      hooks: {
        run: noopHook(),
        watchRun: noopHook(),
        make: noopHook(),
        compilation: noopHook(),
        afterEmit: noopHook(),
        thisCompilation: noopHook(),
      },
    }
    const plugin = new BuildNativePlugin({
      commonChunks: ['runtime', 'vendors'],
      constantsReplaceList: {},
      pxTransformConfig: {},
      hot: false,
      newBlended,
      combination: {
        sourceDir: '/tmp/src',
        config: {
          template: { isSupportRecursive: false },
        },
      } as any,
    })
    const spy = vi.spyOn(plugin, 'addLoadChunksPlugin').mockImplementation(() => {})
    plugin.apply(compiler)
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe('async subpackage shared rules (minChunks / minSize)', () => {
  function createCrossAsyncFixture () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-async-shared-'))
    tempDirs.push(dir)
    const write = (relative: string, content: string) => {
      const file = path.join(dir, relative)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, content)
    }

    // 1. 纯异步跨分包共享三方库（async1 与 async2 共用，同步页不引用）
    write('node_modules/@example/shared-vendor/package.json', '{"name":"@example/shared-vendor","main":"index.js"}\n')
    write('node_modules/@example/shared-vendor/index.js', `export const SharedVendor = 'SHARED_VENDOR_MARK'\n`)

    // 2. 同步+异步双侧共用三方库（page1 同步引用 + async1/async2 异步引用 -> 必须留在同步 vendors）
    write('node_modules/@example/dual-vendor/package.json', '{"name":"@example/dual-vendor","main":"index.js"}\n')
    write('node_modules/@example/dual-vendor/index.js', `export const DualVendor = 'DUAL_VENDOR_MARK'\n`)

    // 3. 同步+异步双侧共用源码（page1 同步引用 + async1/async2 异步引用 -> 必须留在同步 common）
    write('src/shared/dual-src.js', `export const DualSrc = 'DUAL_SRC_MARK'\n`)

    // 4. 纯异步跨分包共享源码 + 样式（async1 与 async2 共用）
    write('src/shared/cross-util.js', [
      `import './cross-util.css'`,
      `export const CrossUtil = 'CROSS_SRC_UTIL_MARK'`,
    ].join('\n'))
    write('src/shared/cross-util.css', `.cross-shared-style { color: purple; }\n`)

    // 5. 仅 async1 内部多个 import() 共用的 helper（只属于 1 个异步分包 -> 必须留在 async1，不得被拆入 async-shared）
    write('src/shared/only-async1-helper.js', `export const OnlyAsync1Helper = 'ONLY_ASYNC1_HELPER_MARK'\n`)

    // 6. 业务分包页面与异步入口
    write('src/pages/page1/index.js', [
      `import { DualVendor } from '@example/dual-vendor'`,
      `import { DualSrc } from '../../shared/dual-src'`,
      `export const SYNC_USED = DualVendor + DualSrc`,
      `export function load () { return Promise.all([import('./lazy-a'), import('./lazy-b')]) }`,
    ].join('\n'))
    write('src/pages/page1/lazy-a.js', [
      `import { SharedVendor } from '@example/shared-vendor'`,
      `import { DualVendor } from '@example/dual-vendor'`,
      `import { DualSrc } from '../../shared/dual-src'`,
      `import { CrossUtil } from '../../shared/cross-util'`,
      `import { OnlyAsync1Helper } from '../../shared/only-async1-helper'`,
      `export const LAZY_A = 'LAZY_A_MARK' + SharedVendor + DualVendor + DualSrc + CrossUtil + OnlyAsync1Helper`,
    ].join('\n'))
    write('src/pages/page1/lazy-b.js', [
      `import { OnlyAsync1Helper } from '../../shared/only-async1-helper'`,
      `export const LAZY_B = 'LAZY_B_MARK' + OnlyAsync1Helper`,
    ].join('\n'))

    write('src/pages/page2/index.js', [
      `export function load () { return import('./lazy-c') }`,
    ].join('\n'))
    write('src/pages/page2/lazy-c.js', [
      `import { SharedVendor } from '@example/shared-vendor'`,
      `import { DualVendor } from '@example/dual-vendor'`,
      `import { DualSrc } from '../../shared/dual-src'`,
      `import { CrossUtil } from '../../shared/cross-util'`,
      `export const LAZY_C = 'LAZY_C_MARK' + SharedVendor + DualVendor + DualSrc + CrossUtil`,
    ].join('\n'))
    return dir
  }

  function compileCrossAsync (
    ruleInputs: any[],
    options: { skipCrossSrc?: boolean } = {}
  ): Promise<{ assets: Record<string, string>, errors: string[], warnings: string[], appJson: any }> {
    const fixtureDir = createCrossAsyncFixture()
    const sourceDir = path.join(fixtureDir, 'src')

    if (options.skipCrossSrc) {
      // 用于仅验证 node_modules 跨异步分包重复打包告警（不触发 src 跨分包未受管报错）
      const lazyA = path.join(sourceDir, 'pages/page1/lazy-a.js')
      const lazyC = path.join(sourceDir, 'pages/page2/lazy-c.js')
      for (const file of [lazyA, lazyC]) {
        const content = fs.readFileSync(file, 'utf-8')
          .replace(`import { CrossUtil } from '../../shared/cross-util'\n`, '')
          .replace(' + CrossUtil', '')
        fs.writeFileSync(file, content)
      }
    }

    const cacheGroups: any = {
      default: false,
      defaultVendors: false,
      common: { chunks: 'all', minChunks: 2, name: 'common', priority: 1 },
      vendors: {
        chunks: 'all',
        minChunks: 2,
        name: 'vendors',
        priority: 10,
        test: (module: any) => /[\\/]node_modules[\\/]/.test(module?.resource || ''),
      },
    }

    const appConfig: any = {
      pages: [],
      subPackages: [
        { root: 'pages/page1', pages: ['index'] },
        { root: 'pages/page2', pages: ['index'] },
      ],
    }

    return new Promise((resolve, reject) => {
      const compiler = webpack({
        context: fixtureDir,
        mode: 'development',
        target: 'web',
        cache: false,
        devtool: false,
        entry: {
          'pages/page1/index': path.join(sourceDir, 'pages/page1/index.js'),
          'pages/page2/index': path.join(sourceDir, 'pages/page2/index.js'),
        },
        output: {
          path: path.join(fixtureDir, 'output'),
          filename: '[name].js',
          chunkFilename: '[name].js',
        },
        optimization: {
          emitOnErrors: true,
          minimize: false,
          runtimeChunk: { name: 'runtime' },
          splitChunks: {
            chunks: 'all',
            minSize: 0,
            cacheGroups,
          },
        },
        module: {
          rules: [{
            test: /\.css$/,
            use: [MiniCssExtractPlugin.loader, runnerRequire.resolve('css-loader')],
          }],
        },
        plugins: [new MiniCssExtractPlugin({ filename: '[name].wxss' })],
      })
      compiler.outputFileSystem = createFsFromVolume(new Volume())

      const filesConfig: any = { app: { content: { ...appConfig } } }
      const miniPlugin: any = {
        appConfig,
        appEntry: path.join(sourceDir, 'app.js'),
        filesConfig,
        options: {
          sourceDir,
          fileType: { style: '.wxss', templ: '.wxml', config: '.json' },
          combination: { config: {} },
        },
        hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
        getConfigFilePath: () => path.join(sourceDir, 'app.json'),
        getConfigPath: () => 'app.json',
      }

      const rules = normalizeAsyncSubPackageRules(ruleInputs)
      const plugin = new AsyncSubPackagePlugin(miniPlugin)
      plugin.updateAsyncRules(rules)
      plugin.updateAsyncRuntimeRoots(
        rules.flatMap(rule => rule.roots.map(asyncRoot => ({ sourceRoot: '', asyncRoot })))
      )
      plugin.apply(compiler)

      compiler.hooks.compilation.tap('CrossAsyncRegistration', (compilation: any) => {
        compilation.hooks.processAssets.tap({ name: 'CrossAsyncRegistration', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL }, () => {
          miniPlugin.hooks.afterGenerateFiles.call(compilation)
        })
      })

      compiler.run((error, stats) => {
        if (error) return reject(error)
        const json = stats.toJson({ all: false, errors: true, warnings: true })
        const errors = (json.errors || []).map(item => item.message)
        const warnings = (json.warnings || []).map(item => item.message)
        const assets: Record<string, string> = {}
        for (const asset of stats.compilation.getAssets()) {
          assets[asset.name] = compiler.outputFileSystem.readFileSync(path.join(fixtureDir, 'output', asset.name), 'utf-8')
        }
        const appJson = JSON.parse(filesConfig.app.content ? JSON.stringify(filesConfig.app.content) : '{}')
        compiler.close(closeError => closeError ? reject(closeError) : resolve({ assets, errors, warnings, appJson }))
      })
    })
  }

  test('extracts cross-async src and node_modules once into async-shared, keeps same-root & dual-used modules intact', async () => {
    const { assets, errors, warnings, appJson } = await compileCrossAsync([
      { test: /^src\/pages\/page1\//, root: 'async1' },
      { test: /^src\/pages\/page2\//, root: 'async2' },
      { minChunks: 2, root: 'async-shared' },
    ])
    expect(errors).toEqual([])
    expect(warnings).toEqual([])

    // 1. 跨异步分包共享的 src 与 node_modules 均仅打包 1 份，且落在 async-shared/
    const crossSrc = jsAssets(assets, 'CROSS_SRC_UTIL_MARK')
    const sharedVendor = jsAssets(assets, 'SHARED_VENDOR_MARK')
    expect(crossSrc).toHaveLength(1)
    expect(crossSrc[0].startsWith('async-shared/')).toBe(true)
    expect(sharedVendor).toHaveLength(1)
    expect(sharedVendor[0].startsWith('async-shared/')).toBe(true)

    // 2. 仅 async1 内部两个 import() 共用的 helper 仍留在 async1/，不被误拆进 async-shared/
    const onlyAsync1 = jsAssets(assets, 'ONLY_ASYNC1_HELPER_MARK')
    expect(onlyAsync1.length).toBeGreaterThan(0)
    expect(onlyAsync1.every(name => name.startsWith('async1/'))).toBe(true)

    // 3. 同步 + 异步双侧共用的 vendors 与 src 仍留在同步包，不被 minChunks 抢走
    const dualVendor = jsAssets(assets, 'DUAL_VENDOR_MARK')
    const dualSrc = jsAssets(assets, 'DUAL_SRC_MARK')
    expect(dualVendor).toHaveLength(1)
    expect(dualVendor[0].startsWith('async')).toBe(false)
    expect(dualSrc).toHaveLength(1)
    expect(dualSrc[0].startsWith('async')).toBe(false)

    // 4. 共享异步模块的样式正确回填到 page1 与 page2，并从 async-shared 移除
    expect(assets['pages/page1/index.wxss']).toContain('.cross-shared-style')
    expect(assets['pages/page2/index.wxss']).toContain('.cross-shared-style')
    expect(Object.keys(assets).some(name => name.startsWith('async-shared/') && name.endsWith('.wxss'))).toBe(false)

    // 5. app.json 注册 async-shared 且生成占位入口
    expect(appJson.subPackages.some((item: any) => item.root === 'async-shared')).toBe(true)
    expect(assets['async-shared/index.js']).toContain('require(')
  }, 60000)

  test('supports splitting shared async modules into separate vendor and common roots via test + minChunks', async () => {
    const { assets, errors } = await compileCrossAsync([
      { test: /^src\/pages\/page1\//, root: 'async1' },
      { test: /^src\/pages\/page2\//, root: 'async2' },
      { test: /^node_modules\//, minChunks: 2, root: 'async-vendors', priority: 10 },
      { minChunks: 2, root: 'async-common', priority: 0 },
    ])
    expect(errors).toEqual([])

    const sharedVendor = jsAssets(assets, 'SHARED_VENDOR_MARK')
    const crossSrc = jsAssets(assets, 'CROSS_SRC_UTIL_MARK')
    expect(sharedVendor).toHaveLength(1)
    expect(sharedVendor[0].startsWith('async-vendors/')).toBe(true)
    expect(crossSrc).toHaveLength(1)
    expect(crossSrc[0].startsWith('async-common/')).toBe(true)
  }, 60000)

  test('supports external leading ../ sibling root on minChunks shared rule', async () => {
    const { assets, errors, appJson } = await compileCrossAsync([
      { test: /^src\/pages\/page1\//, root: '../async1' },
      { test: /^src\/pages\/page2\//, root: '../async2' },
      { minChunks: 2, root: '../async-shared' },
    ])
    expect(errors).toEqual([])

    const crossSrc = jsAssets(assets, 'CROSS_SRC_UTIL_MARK')
    const sharedVendor = jsAssets(assets, 'SHARED_VENDOR_MARK')
    expect(crossSrc).toHaveLength(1)
    expect(crossSrc[0].startsWith('../async-shared/')).toBe(true)
    expect(sharedVendor).toHaveLength(1)
    expect(sharedVendor[0].startsWith('../async-shared/')).toBe(true)
    expect(assets['../async-shared/index.js']).toContain('require(')
    expect(assets['runtime.js']).toContain('"../async-shared"')
    expect(appJson.subPackages.some((item: any) => item.root === '../async-shared')).toBe(false)
  }, 60000)

  test('emits a warning when node_modules is duplicated across async subpackages without a shared rule', async () => {
    const { assets, errors, warnings } = await compileCrossAsync([
      { test: /^src\/pages\/page1\//, root: 'async1' },
      { test: /^src\/pages\/page2\//, root: 'async2' },
    ], { skipCrossSrc: true })
    expect(errors).toEqual([])
    expect(jsAssets(assets, 'SHARED_VENDOR_MARK')).toHaveLength(2)
    expect(warnings.some(msg => msg.includes('@example/shared-vendor') && msg.includes('minChunks: 2'))).toBe(true)
  }, 60000)

  test('keeps small cross-async modules inlined without error when below shared rule minSize', async () => {
    const { assets, errors, warnings, appJson } = await compileCrossAsync([
      { test: /^src\/pages\/page1\//, root: 'async1' },
      { test: /^src\/pages\/page2\//, root: 'async2' },
      { minChunks: 2, minSize: 1024 * 1024, root: 'async-shared' },
    ])
    expect(errors).toEqual([])
    expect(warnings).toEqual([])
    // 未达 minSize 阈值，不生成 async-shared 也不注册幽灵分包，模块各自保留在 async1 / async2
    expect(assets['async-shared/index.js']).toBeUndefined()
    expect(appJson.subPackages.some((item: any) => item.root === 'async-shared')).toBe(false)
    expect(jsAssets(assets, 'CROSS_SRC_UTIL_MARK')).toHaveLength(2)
    expect(jsAssets(assets, 'SHARED_VENDOR_MARK')).toHaveLength(2)
  }, 60000)

  test('extracts cross-async JSON modules and splits oversized shared pool across multiple roots via maxSize', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-async-json-maxsize-'))
    tempDirs.push(dir)
    const write = (relative: string, content: string) => {
      const file = path.join(dir, relative)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, content)
    }

    const pad = 'X'.repeat(600)
    write('src/shared/cities.json', JSON.stringify({ mark: 'SHARED_JSON_DATA_MARK', payload: pad }))
    write('src/shared/heavy-a.js', `export const HEAVY_A = 'HEAVY_SHARED_A_MARK_${pad}'\n`)
    write('src/shared/heavy-b.js', `export const HEAVY_B = 'HEAVY_SHARED_B_MARK_${pad}'\n`)

    write('src/pages/page1/index.js', `export function load () { return import('./lazy1') }\n`)
    write('src/pages/page1/lazy1.js', [
      `import cities from '../../shared/cities.json'`,
      `import { HEAVY_A } from '../../shared/heavy-a'`,
      `import { HEAVY_B } from '../../shared/heavy-b'`,
      `export const L1 = cities.mark + HEAVY_A + HEAVY_B`,
    ].join('\n'))

    write('src/pages/page2/index.js', `export function load () { return import('./lazy2') }\n`)
    write('src/pages/page2/lazy2.js', [
      `import cities from '../../shared/cities.json'`,
      `import { HEAVY_A } from '../../shared/heavy-a'`,
      `import { HEAVY_B } from '../../shared/heavy-b'`,
      `export const L2 = cities.mark + HEAVY_A + HEAVY_B`,
    ].join('\n'))

    const sourceDir = path.join(dir, 'src')
    const appConfig: any = {
      pages: [],
      subPackages: [
        { root: 'pages/page1', pages: ['index'] },
        { root: 'pages/page2', pages: ['index'] },
      ],
    }

    const result = await new Promise<{ assets: Record<string, string>, errors: string[], appJson: any }>((resolve, reject) => {
      const compiler = webpack({
        context: dir,
        mode: 'development',
        target: 'web',
        cache: false,
        devtool: false,
        entry: {
          'pages/page1/index': path.join(sourceDir, 'pages/page1/index.js'),
          'pages/page2/index': path.join(sourceDir, 'pages/page2/index.js'),
        },
        output: {
          path: path.join(dir, 'output'),
          filename: '[name].js',
          chunkFilename: '[name].js',
        },
        optimization: {
          emitOnErrors: true,
          minimize: false,
          runtimeChunk: { name: 'runtime' },
          splitChunks: {
            chunks: 'all',
            minSize: 0,
            cacheGroups: {
              default: false,
              defaultVendors: false,
              common: { chunks: 'all', minChunks: 2, name: 'common', priority: 1 },
            },
          },
        },
      })
      compiler.outputFileSystem = createFsFromVolume(new Volume())

      const filesConfig: any = { app: { content: { ...appConfig } } }
      const miniPlugin: any = {
        appConfig,
        appEntry: path.join(sourceDir, 'app.js'),
        filesConfig,
        options: {
          sourceDir,
          fileType: { style: '.wxss', templ: '.wxml', config: '.json' },
          combination: { config: {} },
        },
        hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
        getConfigFilePath: () => path.join(sourceDir, 'app.json'),
        getConfigPath: () => 'app.json',
      }

      const rules = normalizeAsyncSubPackageRules([
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        // 总共享体积约 2KB，单包预算 1000B，需要 SplitChunksPlugin 按 maxSize 切分后再装箱到两个候选分包
        { minChunks: 2, root: ['async-shared-1', 'async-shared-2', 'async-shared-3'], maxSize: 1000 },
      ])
      const plugin = new AsyncSubPackagePlugin(miniPlugin)
      plugin.updateAsyncRules(rules)
      plugin.updateAsyncRuntimeRoots(
        rules.flatMap(rule => rule.roots.map(asyncRoot => ({ sourceRoot: '', asyncRoot })))
      )
      plugin.apply(compiler)

      compiler.hooks.compilation.tap('JsonMaxSizeRegistration', (compilation: any) => {
        compilation.hooks.processAssets.tap({ name: 'JsonMaxSizeRegistration', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL }, () => {
          miniPlugin.hooks.afterGenerateFiles.call(compilation)
        })
      })

      compiler.run((error, stats) => {
        if (error) return reject(error)
        const errors = (stats.toJson({ all: false, errors: true }).errors || []).map(item => item.message)
        const assets: Record<string, string> = {}
        for (const asset of stats.compilation.getAssets()) {
          assets[asset.name] = compiler.outputFileSystem.readFileSync(path.join(dir, 'output', asset.name), 'utf-8')
        }
        const appJson = JSON.parse(filesConfig.app.content ? JSON.stringify(filesConfig.app.content) : '{}')
        compiler.close(closeError => closeError ? reject(closeError) : resolve({ assets, errors, appJson }))
      })
    })

    expect(result.errors).toEqual([])
    const jsonAssets = jsAssets(result.assets, 'SHARED_JSON_DATA_MARK')
    const heavyAAssets = jsAssets(result.assets, 'HEAVY_SHARED_A_MARK_')
    const heavyBAssets = jsAssets(result.assets, 'HEAVY_SHARED_B_MARK_')
    expect(jsonAssets).toHaveLength(1)
    expect(heavyAAssets).toHaveLength(1)
    expect(heavyBAssets).toHaveLength(1)
    expect(jsonAssets[0]).toMatch(/^async-shared-[123]\//)
    expect(heavyAAssets[0]).toMatch(/^async-shared-[123]\//)
    expect(heavyBAssets[0]).toMatch(/^async-shared-[123]\//)
    // 超出单包 1000B 预算后应拆到多个共享分包目录
    const usedSharedRoots = new Set([jsonAssets[0], heavyAAssets[0], heavyBAssets[0]].map(name => name.split('/')[0]))
    expect(usedSharedRoots.size).toBeGreaterThanOrEqual(2)
    for (const root of usedSharedRoots) {
      expect(result.appJson.subPackages.some((item: any) => item.root === root)).toBe(true)
    }
    const registeredSharedRoots = result.appJson.subPackages
      .map((item: any) => item.root)
      .filter((root: string) => root.startsWith('async-shared-'))
    expect(registeredSharedRoots.length).toBeGreaterThanOrEqual(2)
    for (const root of registeredSharedRoots) {
      expect(result.assets[`${root}/index.js`]).toContain('require(')
      expect(Object.keys(result.assets).some(name => name.startsWith(`${root}/`) && name.endsWith('.js') && name !== `${root}/index.js`)).toBe(true)
    }
  }, 60000)

  test('routes direct page import() of unmatched components via consumer-root minChunks >= 2 and minChunks: 1 fallback', async () => {
    function compileDirectImportScenario (ruleInputs: any[]): Promise<{ assets: Record<string, string>, errors: string[], appJson: any }> {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-async-direct-fallback-'))
      tempDirs.push(dir)
      const write = (relative: string, content: string) => {
        const file = path.join(dir, relative)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, content)
      }

      // 1. 常规规则命中的私有异步模块
      write('src/pages/page1/async/a1.js', `export const A1 = 'REGULAR_A1_MARK'\n`)
      write('src/pages/page2/async/a2.js', `export const A2 = 'REGULAR_A2_MARK'\n`)

      // 2. 跨不同业务分包页面直接 import() 的未知组件（1A：消费分包根数 = 2 -> 进 async-shared）
      write('src/components/unknown-shared/index.js', [
        `import './index.css'`,
        `export const UnknownShared = 'UNKNOWN_SHARED_MARK'`,
      ].join('\n'))
      write('src/components/unknown-shared/index.css', `.unknown-shared { color: teal; }\n`)

      // 3. 同一业务分包（pages/page1）下两个页面直接 import() 的未知组件（消费分包根数 = 1 -> 不进 async-shared，可由 minChunks: 1 兜底）
      write('src/components/same-subpkg-unknown/index.js', [
        `import './index.css'`,
        `export const SameSubpkgUnknown = 'SAME_SUBPKG_UNKNOWN_MARK'`,
      ].join('\n'))
      write('src/components/same-subpkg-unknown/index.css', `.same-subpkg-unknown { color: orange; }\n`)

      // 4. 仅单个页面直接 import() 的未知组件（可由 minChunks: 1 兜底）
      write('src/components/unknown-one/index.js', `export const UnknownOne = 'UNKNOWN_ONE_MARK'\n`)

      // 5. 被 minChunks: 1 exclude 排除的模块（保留在默认输出，不进 async-fallback）
      write('src/components/stay-in-main/index.js', `export const StayInMain = 'STAY_IN_MAIN_MARK'\n`)

      write('src/pages/page1/index.js', [
        `export function load () {`,
        `  return Promise.all([`,
        `    import('./async/a1'),`,
        `    import('../../components/unknown-shared/index'),`,
        `    import('../../components/same-subpkg-unknown/index'),`,
        `    import('../../components/unknown-one/index'),`,
        `    import('../../components/stay-in-main/index'),`,
        `  ])`,
        `}`,
      ].join('\n'))
      write('src/pages/page1/detail.js', [
        `export function load () { return import('../../components/same-subpkg-unknown/index') }`,
      ].join('\n'))
      write('src/pages/page2/index.js', [
        `export function load () {`,
        `  return Promise.all([`,
        `    import('./async/a2'),`,
        `    import('../../components/unknown-shared/index'),`,
        `  ])`,
        `}`,
      ].join('\n'))

      const sourceDir = path.join(dir, 'src')
      const appConfig: any = {
        pages: [],
        subPackages: [
          { root: 'pages/page1', pages: ['index', 'detail'] },
          { root: 'pages/page2', pages: ['index'] },
        ],
      }

      return new Promise((resolve, reject) => {
        const compiler = webpack({
          context: dir,
          mode: 'development',
          target: 'web',
          cache: false,
          devtool: false,
          entry: {
            'pages/page1/index': path.join(sourceDir, 'pages/page1/index.js'),
            'pages/page1/detail': path.join(sourceDir, 'pages/page1/detail.js'),
            'pages/page2/index': path.join(sourceDir, 'pages/page2/index.js'),
          },
          output: {
            path: path.join(dir, 'output'),
            filename: '[name].js',
            chunkFilename: '[name].js',
          },
          optimization: {
            emitOnErrors: true,
            minimize: false,
            runtimeChunk: { name: 'runtime' },
            splitChunks: {
              chunks: 'all',
              minSize: 0,
              cacheGroups: {
                default: false,
                defaultVendors: false,
                common: { chunks: 'all', minChunks: 2, name: 'common', priority: 1 },
              },
            },
          },
          module: {
            rules: [{
              test: /\.css$/,
              use: [MiniCssExtractPlugin.loader, runnerRequire.resolve('css-loader')],
            }],
          },
          plugins: [new MiniCssExtractPlugin({ filename: '[name].wxss' })],
        })
        compiler.outputFileSystem = createFsFromVolume(new Volume())

        const filesConfig: any = { app: { content: { ...appConfig } } }
        const miniPlugin: any = {
          appConfig,
          appEntry: path.join(sourceDir, 'app.js'),
          filesConfig,
          options: {
            sourceDir,
            fileType: { style: '.wxss', templ: '.wxml', config: '.json' },
            combination: { config: {} },
          },
          hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
          getConfigFilePath: () => path.join(sourceDir, 'app.json'),
          getConfigPath: () => 'app.json',
        }

        const rules = normalizeAsyncSubPackageRules(ruleInputs)
        const plugin = new AsyncSubPackagePlugin(miniPlugin)
        plugin.updateAsyncRules(rules)
        plugin.updateAsyncRuntimeRoots(
          rules.flatMap(rule => rule.roots.map(asyncRoot => ({ sourceRoot: '', asyncRoot })))
        )
        plugin.apply(compiler)

        compiler.hooks.compilation.tap('DirectFallbackRegistration', (compilation: any) => {
          compilation.hooks.processAssets.tap({ name: 'DirectFallbackRegistration', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL }, () => {
            miniPlugin.hooks.afterGenerateFiles.call(compilation)
          })
        })

        compiler.run((error, stats) => {
          if (error) return reject(error)
          const errors = (stats.toJson({ all: false, errors: true }).errors || []).map(item => item.message)
          const assets: Record<string, string> = {}
          for (const asset of stats.compilation.getAssets()) {
            assets[asset.name] = compiler.outputFileSystem.readFileSync(path.join(dir, 'output', asset.name), 'utf-8')
          }
          const appJson = JSON.parse(filesConfig.app.content ? JSON.stringify(filesConfig.app.content) : '{}')
          compiler.close(closeError => closeError ? reject(closeError) : resolve({ assets, errors, appJson }))
        })
      })
    }

    // 1A：仅配置窄常规规则 + minChunks: 2
    const res1A = await compileDirectImportScenario([
      { test: /^src\/pages\/page1\/async\//, root: 'async1' },
      { test: /^src\/pages\/page2\/async\//, root: 'async2' },
      { minChunks: 2, root: 'async-shared' },
    ])
    expect(res1A.errors).toEqual([])
    const shared1A = jsAssets(res1A.assets, 'UNKNOWN_SHARED_MARK')
    expect(shared1A).toHaveLength(1)
    expect(shared1A[0].startsWith('async-shared/')).toBe(true)
    expect(res1A.assets['pages/page1/index.wxss']).toContain('.unknown-shared')
    expect(res1A.assets['pages/page2/index.wxss']).toContain('.unknown-shared')
    // 同业务分包两页共用（pages/page1/index + pages/page1/detail）消费分包根数为 1，不得进 async-shared
    const sameSubpkg1A = jsAssets(res1A.assets, 'SAME_SUBPKG_UNKNOWN_MARK')
    expect(sameSubpkg1A.length).toBeGreaterThan(0)
    expect(sameSubpkg1A.every(name => !name.startsWith('async-shared/'))).toBe(true)

    // 1B：追加 minChunks: 1 兜底规则（含 exclude）
    const res1B = await compileDirectImportScenario([
      { test: /^src\/pages\/page1\/async\//, root: 'async1' },
      { test: /^src\/pages\/page2\/async\//, root: 'async2' },
      { minChunks: 2, root: 'async-shared' },
      { minChunks: 1, exclude: /^src\/components\/stay-in-main\//, root: 'async-fallback' },
    ])
    expect(res1B.errors).toEqual([])
    // 常规规则与 minChunks: 2 不受 minChunks: 1 劫持
    const regularA1 = jsAssets(res1B.assets, 'REGULAR_A1_MARK')
    const regularA2 = jsAssets(res1B.assets, 'REGULAR_A2_MARK')
    const unknownShared1B = jsAssets(res1B.assets, 'UNKNOWN_SHARED_MARK')
    expect(regularA1.length).toBeGreaterThan(0)
    expect(regularA2.length).toBeGreaterThan(0)
    expect(unknownShared1B.length).toBeGreaterThan(0)
    expect(regularA1.every(name => name.startsWith('async1/'))).toBe(true)
    expect(regularA2.every(name => name.startsWith('async2/'))).toBe(true)
    expect(unknownShared1B.every(name => name.startsWith('async-shared/'))).toBe(true)
    // 同分包未知组件与单页未知组件被 minChunks: 1 兜底到 async-fallback，样式正确回填
    const sameSubpkg1B = jsAssets(res1B.assets, 'SAME_SUBPKG_UNKNOWN_MARK')
    const unknownOne1B = jsAssets(res1B.assets, 'UNKNOWN_ONE_MARK')
    expect(sameSubpkg1B).toHaveLength(1)
    expect(sameSubpkg1B[0].startsWith('async-fallback/')).toBe(true)
    expect(unknownOne1B).toHaveLength(1)
    expect(unknownOne1B[0].startsWith('async-fallback/')).toBe(true)
    expect(res1B.assets['pages/page1/index.wxss']).toContain('.same-subpkg-unknown')
    expect(res1B.assets['pages/page1/detail.wxss']).toContain('.same-subpkg-unknown')
    expect(res1B.appJson.subPackages.some((item: any) => item.root === 'async-fallback')).toBe(true)
    // exclude 排除的模块不进 async-fallback
    const stayInMain1B = jsAssets(res1B.assets, 'STAY_IN_MAIN_MARK')
    expect(stayInMain1B).toHaveLength(1)
    expect(stayInMain1B[0].startsWith('async-fallback/')).toBe(false)
  }, 60000)

  function compileInlineScenario (params: {
    files: Record<string, string>
    entries: Record<string, string>
    appConfig: any
    ruleInputs: any[]
    mode?: 'development' | 'production'
    minimize?: boolean
    splitChunks?: any
    extraCacheGroups?: Record<string, any> | ((ctx: { dir: string, sourceDir: string }) => Record<string, any>)
    extraModuleRules?: any[]
    preGuardCacheGroups?: boolean
    applyPluginInRun?: boolean
    extraPlugins?: (ctx: { dir: string, sourceDir: string, appConfig: any, miniPlugin: any }) => any[]
    outputRoot?: string
  }): Promise<{ assets: Record<string, string>, errors: string[], warnings: string[], appJson: any }> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-async-reg-'))
    tempDirs.push(dir)
    for (const [relative, content] of Object.entries(params.files)) {
      const file = path.join(dir, relative)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, content)
    }
    const sourceDir = path.join(dir, 'src')
    const entryMap: Record<string, string> = {}
    for (const [name, rel] of Object.entries(params.entries)) {
      entryMap[name] = path.join(sourceDir, rel)
    }

    const appConfig = JSON.parse(JSON.stringify(params.appConfig))
    const filesConfig: any = { app: { content: JSON.parse(JSON.stringify(params.appConfig)) } }
    const miniPlugin: any = {
      appConfig,
      appEntry: path.join(sourceDir, 'app.js'),
      filesConfig,
      options: {
        sourceDir,
        fileType: { style: '.wxss', templ: '.wxml', config: '.json' },
        combination: params.outputRoot
          ? {
            appPath: dir,
            outputRoot: params.outputRoot,
            outputDir: path.join(dir, params.outputRoot),
            config: {},
          }
          : { config: {} },
      },
      hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
      getConfigFilePath: () => path.join(sourceDir, 'app.json'),
      getConfigPath: () => 'app.json',
    }

    const resolvedExtraCacheGroups = typeof params.extraCacheGroups === 'function'
      ? params.extraCacheGroups({ dir, sourceDir })
      : (params.extraCacheGroups || {})

    const splitChunksOption = params.splitChunks === false
      ? false
      : {
        chunks: 'all',
        minSize: 0,
        cacheGroups: typeof resolvedExtraCacheGroups === 'function'
          ? resolvedExtraCacheGroups
          : {
            default: false,
            defaultVendors: false,
            common: { chunks: 'all', minChunks: 2, name: 'common', priority: 1 },
            vendors: {
              chunks: 'all',
              minChunks: 2,
              name: 'vendors',
              priority: 10,
              test: (module: any) => /[\\/]node_modules[\\/]/.test(module?.resource || ''),
            },
            ...resolvedExtraCacheGroups,
          },
        ...(params.splitChunks || {}),
      }

    const rules = normalizeAsyncSubPackageRules(params.ruleInputs)
    const plugin = new AsyncSubPackagePlugin(miniPlugin)
    plugin.updateAsyncRules(rules)
    plugin.updateAsyncRuntimeRoots(
      rules.flatMap(rule => rule.roots.map(asyncRoot => ({ sourceRoot: '', asyncRoot })))
    )
    const preGuardPlugin = params.preGuardCacheGroups
      ? {
        apply (c: any) {
          guardSplitChunksCacheGroups(c, (module: any, context: any) =>
            plugin.shouldExcludeFromSyncSplitChunks(module, context)
          )
        },
      }
      : null
    const extraPlugins = params.extraPlugins ? params.extraPlugins({ dir, sourceDir, appConfig, miniPlugin }) : []

    return new Promise((resolve, reject) => {
      const compiler = webpack({
        context: dir,
        mode: params.mode || 'development',
        target: 'web',
        cache: false,
        devtool: false,
        entry: entryMap,
        output: {
          path: path.join(dir, 'output'),
          filename: '[name].js',
          chunkFilename: '[name].js',
        },
        optimization: {
          emitOnErrors: true,
          minimize: params.minimize ?? false,
          runtimeChunk: { name: 'runtime' },
          splitChunks: splitChunksOption,
        },
        module: {
          rules: [
            {
              test: /\.css$/,
              use: [MiniCssExtractPlugin.loader, runnerRequire.resolve('css-loader')],
            },
            ...(params.extraModuleRules || []),
          ],
        },
        plugins: [
          ...(preGuardPlugin ? [preGuardPlugin] : []),
          ...extraPlugins,
          new MiniCssExtractPlugin({ filename: '[name].wxss' }),
        ],
      })
      compiler.outputFileSystem = createFsFromVolume(new Volume())

      if (params.applyPluginInRun) {
        compiler.hooks.run.tap('ApplyAsyncInRun', c => {
          plugin.apply(c)
        })
      } else {
        plugin.apply(compiler)
      }

      compiler.hooks.compilation.tap('InlineScenarioReg', (compilation: any) => {
        compilation.hooks.processAssets.tap({ name: 'InlineScenarioReg', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL }, () => {
          miniPlugin.hooks.afterGenerateFiles.call(compilation)
        })
      })

      compiler.run((error, stats) => {
        if (error) return reject(error)
        const json = stats.toJson({ all: false, errors: true, warnings: true })
        const errors = (json.errors || []).map(item => item.message)
        const warnings = (json.warnings || []).map(item => item.message)
        const assets: Record<string, string> = {}
        for (const asset of stats.compilation.getAssets()) {
          assets[asset.name] = compiler.outputFileSystem.readFileSync(path.join(dir, 'output', asset.name), 'utf-8')
        }
        const appJson = JSON.parse(filesConfig.app.content ? JSON.stringify(filesConfig.app.content) : '{}')
        compiler.close(closeError => closeError ? reject(closeError) : resolve({ assets, errors, warnings, appJson }))
      })
    })
  }

  test.each([1, 2])('returns private CSS to consumers when minChunks=%i leaves it outside the assigned chunk', async minChunks => {
    const result = await compileInlineScenario({
      mode: 'production',
      files: {
        'src/pages/a/index.js': "import('../../Panel')",
        'src/pages/b/index.js': "import('../../Panel')",
        'src/Panel.js': "import './Panel.css'; console.log('PANEL_MARK')",
        'src/Panel.css': '.panel-private { color: red }',
      },
      entries: { 'pages/a/index': 'pages/a/index.js', 'pages/b/index': 'pages/b/index.js' },
      appConfig: { pages: [], subPackages: ['pages/a', 'pages/b'].map(root => ({ root, pages: ['index'] })) },
      ruleInputs: [{ test: 'Panel', minChunks, minSize: minChunks === 1 ? 5000 : 0, root: 'async-panel' }],
    })
    expect(result.errors).toEqual([])
    expect(jsAssets(result.assets, 'PANEL_MARK').some(name => name.startsWith('async-panel/'))).toBe(minChunks === 2)
    for (const page of ['a', 'b']) expect(result.assets[`pages/${page}/index.wxss`]).toContain('.panel-private')
  })

  test('does not register ghost subPackages for CSS-only chunks under minSize or production maxSize', async () => {
    // 1. 纯样式共享模块命中 minSize 规则：不登记幽灵 async-shared，同时样式正确回填
    const cssOnlyRes = await compileInlineScenario({
      files: {
        'src/shared/only-style.css': `.only-shared-css { color: red; }\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import '../../shared/only-style.css'\nexport const A = 'A_MARK'\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import '../../shared/only-style.css'\nexport const B = 'B_MARK'\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { minChunks: 2, minSize: 1024 * 1024, root: 'async-shared' },
      ],
    })
    expect(cssOnlyRes.errors).toEqual([])
    expect(cssOnlyRes.assets['async-shared/index.js']).toBeUndefined()
    expect(cssOnlyRes.appJson.subPackages.some((item: any) => item.root === 'async-shared')).toBe(false)
    expect(cssOnlyRes.assets['pages/page1/index.wxss']).toContain('.only-shared-css')
    expect(cssOnlyRes.assets['pages/page2/index.wxss']).toContain('.only-shared-css')

    // 2. production 下 JS + 大 CSS 按 maxSize 切分：仅产出实际含 JS 的 async-* 分包，无空目录幽灵分包
    const pad = 'X'.repeat(600)
    const prodMaxSizeRes = await compileInlineScenario({
      mode: 'production',
      files: {
        'src/shared/a.js': `export const A = 'A_${pad}'\n`,
        'src/shared/b.js': `export const B = 'B_${pad}'\n`,
        'src/shared/c.css': `.c-css-mark { content: '${pad}'; }\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { A } from '../../shared/a'\nimport { B } from '../../shared/b'\nimport '../../shared/c.css'\nexport const L1 = A + B\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { A } from '../../shared/a'\nimport { B } from '../../shared/b'\nimport '../../shared/c.css'\nexport const L2 = A + B\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { minChunks: 2, root: ['async-s1', 'async-s2', 'async-s3', 'async-s4'], maxSize: 800 },
      ],
    })
    expect(prodMaxSizeRes.errors).toEqual([])
    const asyncSubPkgs = prodMaxSizeRes.appJson.subPackages.filter((item: any) => item.root.startsWith('async-'))
    expect(asyncSubPkgs.length).toBeGreaterThanOrEqual(1)
    for (const pkg of asyncSubPkgs) {
      expect(prodMaxSizeRes.assets[`${pkg.root}/index.js`]).toContain('require(')
      expect(prodMaxSizeRes.assets[`${pkg.root}/index.json`]).toBe('{}')
      expect(prodMaxSizeRes.assets[`${pkg.root}/index.wxml`]).toBe('<view />')
      expect(Object.keys(prodMaxSizeRes.assets).some(name => name.startsWith(`${pkg.root}/`) && name.endsWith('.js') && name !== `${pkg.root}/index.js`)).toBe(true)
    }
    expect(prodMaxSizeRes.assets['pages/page1/index.wxss']).toContain('.c-css-mark')
    expect(prodMaxSizeRes.assets['pages/page2/index.wxss']).toContain('.c-css-mark')
  }, 60000)

  test('counts mixed regular and unmatched/fallback async consumers for minChunks: 2', async () => {
    const appConfig = { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] }
    const entries = { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' }

    // 1. 常规规则 async1 + 兜底规则 async-fallback 共同引用 src/shared/util.js
    const mixedRes = await compileInlineScenario({
      files: {
        'src/shared/util.js': `export const U = 'SHARED_U_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { U } from '../../shared/util'\nexport const A = 'LAZY_A_MARK' + U\n`,
        'src/pages/page2/index.js': `export function load () { return import('../../components/panel') }\n`,
        'src/components/panel.js': `import { U } from '../shared/util'\nexport const P = 'PANEL_P_MARK' + U\n`,
      },
      entries,
      appConfig,
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { minChunks: 2, root: 'async-shared' },
        { minChunks: 1, root: 'async-fallback' },
      ],
    })
    expect(mixedRes.errors).toEqual([])
    const sharedU = jsAssets(mixedRes.assets, 'SHARED_U_MARK')
    const panelP = jsAssets(mixedRes.assets, 'PANEL_P_MARK')
    const lazyA = jsAssets(mixedRes.assets, 'LAZY_A_MARK')
    expect(sharedU).toHaveLength(1)
    expect(sharedU[0].startsWith('async-shared/')).toBe(true)
    expect(panelP).toHaveLength(1)
    expect(panelP[0].startsWith('async-fallback/')).toBe(true)
    expect(lazyA).toHaveLength(1)
    expect(lazyA[0].startsWith('async1/')).toBe(true)

    // 2. page1（有常规规则）与 page2（无常规规则）直接 import() 同一未匹配组件，进 async-shared 而非 async-fallback
    const directRes = await compileInlineScenario({
      files: {
        'src/components/shared-direct.js': `export const SD = 'SD_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('../../components/shared-direct') }\n`,
        'src/pages/page2/index.js': `export function load () { return import('../../components/shared-direct') }\n`,
      },
      entries,
      appConfig,
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { minChunks: 2, root: 'async-shared' },
        { minChunks: 1, root: 'async-fallback' },
      ],
    })
    expect(directRes.errors).toEqual([])
    const sd = jsAssets(directRes.assets, 'SD_MARK')
    expect(sd).toHaveLength(1)
    expect(sd[0].startsWith('async-shared/')).toBe(true)
  }, 60000)

  test('splits direct multi-page import() across async-vendors and async-common without leaking to main', async () => {
    const res = await compileInlineScenario({
      files: {
        'node_modules/@example/dep/package.json': '{"name":"@example/dep","main":"index.js"}\n',
        'node_modules/@example/dep/index.js': `export const DEP = 'DEP_VENDOR_MARK'\n`,
        'src/components/unknown-shared/index.js': `import { DEP } from '@example/dep'\nexport const US = 'UNKNOWN_SRC_MARK' + DEP\n`,
        'src/pages/page1/index.js': `export function load () { return import('../../components/unknown-shared') }\n`,
        'src/pages/page2/index.js': `export function load () { return import('../../components/unknown-shared') }\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      ruleInputs: [
        { test: /^src\/pages\/page1\/async\//, root: 'async1' },
        { test: /^src\/pages\/page2\/async\//, root: 'async2' },
        { test: /^node_modules\//, minChunks: 2, root: 'async-vendors', priority: 10 },
        { minChunks: 2, root: 'async-common', priority: 0 },
      ],
    })
    expect(res.errors).toEqual([])
    const depAssets = jsAssets(res.assets, 'DEP_VENDOR_MARK')
    const usAssets = jsAssets(res.assets, 'UNKNOWN_SRC_MARK')
    expect(depAssets).toHaveLength(1)
    expect(depAssets[0].startsWith('async-vendors/')).toBe(true)
    expect(usAssets).toHaveLength(1)
    expect(usAssets[0].startsWith('async-common/')).toBe(true)
  }, 60000)

  test('falls back to lower-priority shared rule when high-priority rule minSize is not met', async () => {
    const res = await compileInlineScenario({
      files: {
        'src/shared/cross-util.js': `export const CrossUtil = 'FALLBACK_SHARED_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { CrossUtil } from '../../shared/cross-util'\nexport const A = CrossUtil\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { CrossUtil } from '../../shared/cross-util'\nexport const B = CrossUtil\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { test: /^src\/shared\//, minChunks: 2, minSize: 10000, root: 'async-big', priority: 10 },
        { minChunks: 2, minSize: 0, root: 'async-common', priority: 0 },
      ],
    })
    expect(res.errors).toEqual([])
    const shared = jsAssets(res.assets, 'FALLBACK_SHARED_MARK')
    expect(shared).toHaveLength(1)
    expect(shared[0].startsWith('async-common/')).toBe(true)
    expect(res.appJson.subPackages.some((item: any) => item.root === 'async-big')).toBe(false)
  }, 60000)

  test('protects pure-async modules from built-in taro and custom user splitChunks cacheGroups', async () => {
    const res = await compileInlineScenario({
      files: {
        'node_modules/@tarojs/async-only/package.json': '{"name":"@tarojs/async-only","main":"index.js"}\n',
        'node_modules/@tarojs/async-only/index.js': `export const TaroAsync = 'TARO_ASYNC_ONLY_MARK'\n`,
        'node_modules/@example/custom-lib/package.json': '{"name":"@example/custom-lib","main":"index.js"}\n',
        'node_modules/@example/custom-lib/index.js': `export const CustomLib = 'CUSTOM_LIB_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { TaroAsync } from '@tarojs/async-only'\nimport { CustomLib } from '@example/custom-lib'\nexport const A = TaroAsync + CustomLib\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { TaroAsync } from '@tarojs/async-only'\nimport { CustomLib } from '@example/custom-lib'\nexport const B = TaroAsync + CustomLib\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      extraCacheGroups: {
        taro: {
          name: 'taro',
          test: (module: any) => /[\\/]node_modules[\\/]@tarojs[\\/]/.test(module?.context || module?.resource || ''),
          priority: 100,
          enforce: true,
        },
        customVendor: {
          name: 'custom-vendor',
          chunks: 'all',
          test: /[\\/]node_modules[\\/]@example[\\/]/,
          priority: 90,
          enforce: true,
        },
      },
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { minChunks: 2, root: 'async-shared' },
      ],
    })
    expect(res.errors).toEqual([])
    expect(res.assets['taro.js']).toBeUndefined()
    expect(res.assets['custom-vendor.js']).toBeUndefined()
    const taroAssets = jsAssets(res.assets, 'TARO_ASYNC_ONLY_MARK')
    const customAssets = jsAssets(res.assets, 'CUSTOM_LIB_MARK')
    expect(taroAssets).toHaveLength(1)
    expect(taroAssets[0].startsWith('async-shared/')).toBe(true)
    expect(customAssets).toHaveLength(1)
    expect(customAssets[0].startsWith('async-shared/')).toBe(true)
  }, 60000)

  test('enforces test narrowing (with private CSS) and node_modules exclude on minChunks: 1 fallback rules', async () => {
    // 1. test 收窄匹配根组件时，私有 CSS 自动跟随并回填消费页
    const narrowRes = await compileInlineScenario({
      files: {
        'src/components/FallbackPanel.js': `import './FallbackPanel.css'\nexport const FP = 'FP_NARROW_MARK'\n`,
        'src/components/FallbackPanel.css': `.fp-narrow { color: blue; }\n`,
        'src/pages/page1/index.js': `export function load () { return import('../../components/FallbackPanel') }\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }] },
      ruleInputs: [
        { test: 'components/FallbackPanel', minChunks: 1, root: 'async-fallback' },
      ],
    })
    expect(narrowRes.errors).toEqual([])
    const fpAssets = jsAssets(narrowRes.assets, 'FP_NARROW_MARK')
    expect(fpAssets).toHaveLength(1)
    expect(fpAssets[0].startsWith('async-fallback/')).toBe(true)
    expect(narrowRes.assets['pages/page1/index.wxss']).toContain('.fp-narrow')

    // 2. exclude 命中 chunk 内引用的 node_modules 时排除整个 chunk
    const excludeRes = await compileInlineScenario({
      files: {
        'node_modules/secret/package.json': '{"name":"secret","main":"index.js"}\n',
        'node_modules/secret/index.js': `export const SEC = 'SECRET_VENDOR_MARK'\n`,
        'src/components/Panel.js': `import { SEC } from 'secret'\nexport const P = 'PANEL_EXCLUDED_MARK' + SEC\n`,
        'src/pages/page1/index.js': `export function load () { return import('../../components/Panel') }\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }] },
      ruleInputs: [
        { minChunks: 1, exclude: /^node_modules\/secret\//, root: 'async-fallback' },
      ],
    })
    expect(excludeRes.errors).toEqual([])
    expect(excludeRes.appJson.subPackages.some((item: any) => item.root === 'async-fallback')).toBe(false)
    const panelAssets = jsAssets(excludeRes.assets, 'PANEL_EXCLUDED_MARK')
    const secretAssets = jsAssets(excludeRes.assets, 'SECRET_VENDOR_MARK')
    expect(panelAssets).toHaveLength(1)
    expect(panelAssets[0].startsWith('async-fallback/')).toBe(false)
    expect(secretAssets).toHaveLength(1)
    expect(secretAssets[0].startsWith('async-fallback/')).toBe(false)
  }, 60000)

  test('extracts shared module across nested dynamic import() (async1 -> async2)', async () => {
    const res = await compileInlineScenario({
      files: {
        'src/shared/u.js': `export const U = 'NESTED_U_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { U } from '../../shared/u'\nexport const A = U\nexport function load2 () { return import('../page2/lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { U } from '../../shared/u'\nexport const B = 'NESTED_B_MARK' + U\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { minChunks: 2, root: 'async-shared' },
      ],
    })
    expect(res.errors).toEqual([])
    const uAssets = jsAssets(res.assets, 'NESTED_U_MARK')
    expect(uAssets).toHaveLength(1)
    expect(uAssets[0].startsWith('async-shared/')).toBe(true)
  }, 60000)

  test('extracts shared async modules even when optimization.splitChunks is false', async () => {
    const res = await compileInlineScenario({
      splitChunks: false,
      files: {
        'node_modules/@example/shared-vendor/package.json': '{"name":"@example/shared-vendor","main":"index.js"}\n',
        'node_modules/@example/shared-vendor/index.js': `export const V = 'NO_SPLITCHUNKS_VENDOR_MARK'\n`,
        'src/shared/cross-util.js': `export const U = 'NO_SPLITCHUNKS_SRC_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { V } from '@example/shared-vendor'\nimport { U } from '../../shared/cross-util'\nexport const A = V + U\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { V } from '@example/shared-vendor'\nimport { U } from '../../shared/cross-util'\nexport const B = V + U\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { minChunks: 2, root: 'async-shared' },
      ],
    })
    expect(res.errors).toEqual([])
    const srcAssets = jsAssets(res.assets, 'NO_SPLITCHUNKS_SRC_MARK')
    const vendorAssets = jsAssets(res.assets, 'NO_SPLITCHUNKS_VENDOR_MARK')
    expect(srcAssets).toHaveLength(1)
    expect(srcAssets[0].startsWith('async-shared/')).toBe(true)
    expect(vendorAssets).toHaveLength(1)
    expect(vendorAssets[0].startsWith('async-shared/')).toBe(true)
  }, 60000)

  test('deduplicates equal-priority shared rule conflict error to a single compilation error', async () => {
    const res = await compileInlineScenario({
      files: {
        'src/shared/u.js': `export const U = 'CONFLICT_U_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { U } from '../../shared/u'\nexport const A = U\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { U } from '../../shared/u'\nexport const B = U\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { minChunks: 2, root: 'async-shared-a' },
        { minChunks: 2, root: 'async-shared-b' },
      ],
    })
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]).toContain('目标配置不同')
  }, 60000)

  test('supports production build, watch-mode sharedSplitChunksPlugins refresh, and runtime appConfig stripping', async () => {
    // 1. production 完整场景（minChunks: 2 + minChunks: 1 + JSON + CSS）
    const prodRes = await compileInlineScenario({
      mode: 'production',
      files: {
        'src/shared/data.json': JSON.stringify({ mark: 'PROD_JSON_MARK' }),
        'src/shared/cross.js': `import d from './data.json'\nimport './cross.css'\nexport const C = 'PROD_CROSS_MARK' + d.mark\n`,
        'src/shared/cross.css': `.prod-cross { color: green; }\n`,
        'src/components/fb.js': `import './fb.css'\nexport const FB = 'PROD_FB_MARK'\n`,
        'src/components/fb.css': `.prod-fb { color: pink; }\n`,
        'src/pages/page1/index.js': `export function load () { return Promise.all([import('./async/a1'), import('../../components/fb')]) }\n`,
        'src/pages/page1/async/a1.js': `import { C } from '../../../shared/cross'\nexport const A1 = 'PROD_A1_MARK' + C\n`,
        'src/pages/page2/index.js': `export function load () { return import('./async/a2') }\n`,
        'src/pages/page2/async/a2.js': `import { C } from '../../../shared/cross'\nexport const A2 = 'PROD_A2_MARK' + C\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      ruleInputs: [
        { test: /^src\/pages\/page1\/async\//, root: 'async1' },
        { test: /^src\/pages\/page2\/async\//, root: 'async2' },
        { minChunks: 2, root: 'async-shared' },
        { minChunks: 1, root: 'async-fallback' },
      ],
    })
    expect(prodRes.errors).toEqual([])
    const prodCross = jsAssets(prodRes.assets, 'PROD_CROSS_MARK')
    const prodJson = jsAssets(prodRes.assets, 'PROD_JSON_MARK')
    const prodFb = jsAssets(prodRes.assets, 'PROD_FB_MARK')
    expect(prodCross).toHaveLength(1)
    expect(prodCross[0].startsWith('async-shared/')).toBe(true)
    expect(prodJson).toHaveLength(1)
    expect(prodJson[0].startsWith('async-shared/')).toBe(true)
    expect(prodFb).toHaveLength(1)
    expect(prodFb[0].startsWith('async-fallback/')).toBe(true)
    expect(prodRes.assets['pages/page1/index.wxss']).toContain('.prod-cross')
    expect(prodRes.assets['pages/page2/index.wxss']).toContain('.prod-cross')
    expect(prodRes.assets['pages/page1/index.wxss']).toContain('.prod-fb')
    for (const root of ['async1', 'async2', 'async-shared', 'async-fallback']) {
      expect(prodRes.appJson.subPackages.some((item: any) => item.root === root)).toBe(true)
      expect(prodRes.assets[`${root}/index.js`]).toContain('require(')
    }

    // 2. watch 刷新规则时复用同一个 SplitChunksPlugin 实例并更新其 options
    const plugin = new AsyncSubPackagePlugin({
      options: { sourceDir: '/proj/src', combination: { config: {} } },
      hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
    } as any)
    const noopTap = () => ({ tap: () => {}, for: () => ({ tap: () => {} }) })
    const fakeCompiler: any = {
      webpack,
      options: { optimization: { splitChunks: { cacheGroups: {} } } },
      hooks: {
        compilation: noopTap(),
        thisCompilation: noopTap(),
      },
    }
    plugin.updateAsyncRules(normalizeAsyncSubPackageRules([{ minChunks: 2, root: 'async-shared-v1' }]))
    plugin.apply(fakeCompiler)
    const sharedPlugin = (plugin as any).sharedSplitChunksPlugins.get(fakeCompiler)
    expect(sharedPlugin).toBeDefined()
    const spyApply = vi.spyOn(sharedPlugin, 'apply')
    const prevOptions = sharedPlugin.options

    plugin.updateAsyncRules(normalizeAsyncSubPackageRules([{ minChunks: 2, minSize: 512, root: 'async-shared-v2' }]))
    plugin.apply(fakeCompiler)
    expect(spyApply).not.toHaveBeenCalled()
    expect(sharedPlugin.options).not.toBe(prevOptions)
    expect((plugin as any).sharedSplitChunksPlugins.get(fakeCompiler)).toBe(sharedPlugin)

    // 3. BaseMiniPlugin.getEntryLoaderConfig 剔除 asyncSubPackages，避免 RegExp/Function 透传到运行时配置
    const miniPlugin = new TaroMiniPlugin({
      commonChunks: ['runtime', 'vendors'],
      constantsReplaceList: {},
      pxTransformConfig: {},
      hot: false,
      combination: {
        sourceDir: '/proj/src',
        config: {
          framework: 'react',
          template: { isSupportRecursive: false },
          fileType: { style: '.wxss', config: '.json', script: '.js', templ: '.wxml' },
        },
      } as any,
    })
    miniPlugin.appConfig = {
      pages: ['pages/index/index'],
      asyncSubPackages: [
        { test: /^src\/pages\/sub1\//, root: 'async1' },
        { minChunks: 2, include: (r: string) => r.includes('shared'), root: 'async-shared' },
      ],
    } as any
    const entryLoaderCfg = miniPlugin.getEntryLoaderConfig(META_TYPE.ENTRY, 'app', '/proj/src/app.ts')
    const pageLoaderCfg = miniPlugin.getEntryLoaderConfig(META_TYPE.PAGE, 'pages/index/index', '/proj/src/pages/index/index.tsx')
    expect(entryLoaderCfg?.options.config.asyncSubPackages).toBeUndefined()
    expect(entryLoaderCfg?.options.config.pages).toEqual(['pages/index/index'])
    expect(pageLoaderCfg?.options.appConfig.asyncSubPackages).toBeUndefined()
    expect(pageLoaderCfg?.options.appConfig.pages).toEqual(['pages/index/index'])
    expect((miniPlugin.appConfig as any).asyncSubPackages).toHaveLength(2)
  }, 60000)

  test('preserves chunks:async user cacheGroups and protects string/RegExp/function shorthands when pre-guarded', async () => {
    // 1. 显式 chunks: 'async'（对象或 function 返回）不会被静默禁用
    const asyncGroupRes = await compileInlineScenario({
      preGuardCacheGroups: true,
      applyPluginInRun: true,
      files: {
        'node_modules/@example/async-lib/package.json': '{"name":"@example/async-lib","main":"index.js"}\n',
        'node_modules/@example/async-lib/index.js': `export const AL = 'USER_ASYNC_OBJ_MARK'\n`,
        'node_modules/@example/fn-async/package.json': '{"name":"@example/fn-async","main":"index.js"}\n',
        'node_modules/@example/fn-async/index.js': `export const FA = 'USER_ASYNC_FN_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { AL } from '@example/async-lib'\nimport { FA } from '@example/fn-async'\nexport const A = AL + FA\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { AL } from '@example/async-lib'\nimport { FA } from '@example/fn-async'\nexport const B = AL + FA\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      extraCacheGroups: {
        customAsyncObj: {
          chunks: 'async',
          test: /[\\/]node_modules[\\/]@example[\\/]async-lib[\\/]/,
          minChunks: 2,
          minSize: 0,
          priority: 80,
          name: 'custom-async-obj',
        },
        customAsyncFn: (module: any) => /[\\/]node_modules[\\/]@example[\\/]fn-async[\\/]/.test(module?.resource || '')
          ? { chunks: 'async', minChunks: 2, minSize: 0, priority: 80, name: 'custom-async-fn' }
          : undefined,
      },
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
      ],
    })
    expect(asyncGroupRes.errors).toEqual([])
    expect(asyncGroupRes.assets['custom-async-obj.js']).toContain('USER_ASYNC_OBJ_MARK')
    expect(asyncGroupRes.assets['custom-async-fn.js']).toContain('USER_ASYNC_FN_MARK')

    // 2. 预挂载 guard 后（即使 plugin.apply 在 run 阶段才执行），string / RegExp / function 同步 cacheGroups 均不截胡纯异步模块
    const protectedRes = await compileInlineScenario({
      preGuardCacheGroups: true,
      applyPluginInRun: true,
      files: {
        'node_modules/@example/str-lib/package.json': '{"name":"@example/str-lib","main":"index.js"}\n',
        'node_modules/@example/str-lib/index.js': `export const S = 'STR_SHORTHAND_MARK'\n`,
        'node_modules/@example/re-lib/package.json': '{"name":"@example/re-lib","main":"index.js"}\n',
        'node_modules/@example/re-lib/index.js': `export const R = 'REGEXP_SHORTHAND_MARK'\n`,
        'node_modules/@example/fn-sync/package.json': '{"name":"@example/fn-sync","main":"index.js"}\n',
        'node_modules/@example/fn-sync/index.js': `export const FS = 'FN_SYNC_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { S } from '@example/str-lib'\nimport { R } from '@example/re-lib'\nimport { FS } from '@example/fn-sync'\nexport const A = S + R + FS\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { S } from '@example/str-lib'\nimport { R } from '@example/re-lib'\nimport { FS } from '@example/fn-sync'\nexport const B = S + R + FS\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      extraCacheGroups: ({ dir }) => ({
        strVendor: path.join(dir, 'node_modules/@example/str-lib'),
        reVendor: /[\\/]node_modules[\\/]@example[\\/]re-lib[\\/]/,
        fnSyncVendor: (module: any) => /[\\/]node_modules[\\/]@example[\\/]fn-sync[\\/]/.test(module?.resource || '')
          ? { name: 'fn-sync-vendor', chunks: 'all', minChunks: 2, minSize: 0, priority: 90, enforce: true }
          : undefined,
      }),
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { minChunks: 2, root: 'async-shared' },
      ],
    })
    expect(protectedRes.errors).toEqual([])
    expect(protectedRes.assets['fn-sync-vendor.js']).toBeUndefined()
    for (const mark of ['STR_SHORTHAND_MARK', 'REGEXP_SHORTHAND_MARK', 'FN_SYNC_MARK']) {
      const assets = jsAssets(protectedRes.assets, mark)
      expect(assets).toHaveLength(1)
      expect(assets[0].startsWith('async-shared/')).toBe(true)
    }

    // 3. 依赖 chunk.name 等真实属性的自定义 async chunk filter 与 RegExp 放行，同步型自定义 filter 仍被拦截
    const customFilterRes = await compileInlineScenario({
      preGuardCacheGroups: true,
      applyPluginInRun: true,
      files: {
        'node_modules/@example/fn-filter-async/package.json': '{"name":"@example/fn-filter-async","main":"index.js"}\n',
        'node_modules/@example/fn-filter-async/index.js': `export const FFA = 'CUSTOM_FN_FILTER_ASYNC_MARK'\n`,
        'node_modules/@example/re-filter-async/package.json': '{"name":"@example/re-filter-async","main":"index.js"}\n',
        'node_modules/@example/re-filter-async/index.js': `export const RFA = 'CUSTOM_RE_FILTER_ASYNC_MARK'\n`,
        'node_modules/@example/fn-cg-filter-async/package.json': '{"name":"@example/fn-cg-filter-async","main":"index.js"}\n',
        'node_modules/@example/fn-cg-filter-async/index.js': `export const FCG = 'CUSTOM_FN_CG_FILTER_ASYNC_MARK'\n`,
        'node_modules/@example/sync-filter-lib/package.json': '{"name":"@example/sync-filter-lib","main":"index.js"}\n',
        'node_modules/@example/sync-filter-lib/index.js': `export const SFL = 'CUSTOM_SYNC_FILTER_MARK'\n`,
        'src/pages/sub1/index.js': `export function load () { return Promise.all([import(/* webpackChunkName: "pages/sub1/lazy-a" */ './lazy-a'), import(/* webpackChunkName: "pages/sub1/lazy-b" */ './lazy-b')]) }\n`,
        'src/pages/sub1/lazy-a.js': `import { FFA } from '@example/fn-filter-async'\nimport { RFA } from '@example/re-filter-async'\nimport { FCG } from '@example/fn-cg-filter-async'\nimport { SFL } from '@example/sync-filter-lib'\nexport const A = FFA + RFA + FCG + SFL\n`,
        'src/pages/sub1/lazy-b.js': `import { FFA } from '@example/fn-filter-async'\nimport { RFA } from '@example/re-filter-async'\nimport { FCG } from '@example/fn-cg-filter-async'\nexport const B = FFA + RFA + FCG\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-c') }\n`,
        'src/pages/page2/lazy-c.js': `import { SFL } from '@example/sync-filter-lib'\nexport const C = SFL\n`,
      },
      entries: { 'pages/sub1/index': 'pages/sub1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/sub1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      extraCacheGroups: {
        customFnAsync: {
          chunks: (chunk: any) => Boolean(chunk.name?.startsWith('pages/sub1/lazy')) && !chunk.canBeInitial(),
          test: /[\\/]node_modules[\\/]@example[\\/]fn-filter-async[\\/]/,
          minChunks: 2,
          minSize: 0,
          priority: 85,
          name: 'custom-fn-filter',
        },
        customReAsync: {
          chunks: /^pages\/sub1\/lazy/,
          test: /[\\/]node_modules[\\/]@example[\\/]re-filter-async[\\/]/,
          minChunks: 2,
          minSize: 0,
          priority: 85,
          name: 'custom-re-filter',
        },
        customFnCgAsync: (module: any) => /[\\/]node_modules[\\/]@example[\\/]fn-cg-filter-async[\\/]/.test(module?.resource || '')
          ? {
            chunks: (chunk: any) => Boolean(chunk.name?.startsWith('pages/sub1/lazy')) && !chunk.canBeInitial(),
            minChunks: 2,
            minSize: 0,
            priority: 85,
            name: 'custom-fn-cg-filter',
          }
          : undefined,
        customSyncFn: {
          chunks: (chunk: any) => chunk.name !== 'runtime',
          test: /[\\/]node_modules[\\/]@example[\\/]sync-filter-lib[\\/]/,
          minChunks: 2,
          minSize: 0,
          priority: 95,
          name: 'custom-sync-filter',
        },
      },
      ruleInputs: [
        { test: /^src\/pages\/sub1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { test: /sync-filter-lib/, minChunks: 2, root: 'async-shared' },
      ],
    })
    expect(customFilterRes.errors).toEqual([])
    const fnFilterAssets = jsAssets(customFilterRes.assets, 'CUSTOM_FN_FILTER_ASYNC_MARK')
    const reFilterAssets = jsAssets(customFilterRes.assets, 'CUSTOM_RE_FILTER_ASYNC_MARK')
    const fnCgFilterAssets = jsAssets(customFilterRes.assets, 'CUSTOM_FN_CG_FILTER_ASYNC_MARK')
    expect(fnFilterAssets).toEqual(['async1/async-custom-fn-filter.js'])
    expect(reFilterAssets).toEqual(['async1/async-custom-re-filter.js'])
    expect(fnCgFilterAssets).toEqual(['async1/async-custom-fn-cg-filter.js'])
    expect(customFilterRes.assets['custom-sync-filter.js']).toBeUndefined()
    const syncFilterAssets = jsAssets(customFilterRes.assets, 'CUSTOM_SYNC_FILTER_MARK')
    expect(syncFilterAssets).toHaveLength(1)
    expect(syncFilterAssets[0].startsWith('async-shared/')).toBe(true)

    // 4. 顶层 function 形式 splitChunks.cacheGroups 返回带真实属性访问的 chunksFilter：仅保留异步专用组
    const topLevelFnCompiler: any = {
      options: {
        optimization: {
          splitChunks: {
            chunks: 'all',
            cacheGroups: () => [
              {
                key: 'top-async-only',
                chunksFilter: (chunk: any) => Boolean(chunk.name?.startsWith('pages/sub1/lazy')) && !chunk.canBeInitial(),
              },
              {
                key: 'top-sync-capable',
                chunksFilter: (chunk: any) => chunk.name !== 'runtime',
              },
            ],
          },
        },
      },
    }
    guardSplitChunksCacheGroups(topLevelFnCompiler, () => true)
    const filteredGroups = topLevelFnCompiler.options.optimization.splitChunks.cacheGroups({}, {})
    expect(filteredGroups.map((item: any) => item.key)).toEqual(['top-async-only'])
  }, 60000)

  test('does not let MiniSplitChunksPlugin pull pure-async chunks into sub-vendors or sub-common', async () => {
    const subPackages = [
      { root: 'pages/sub1', pages: ['index'] },
      { root: 'pages/sub2', pages: ['index'] },
    ]
    const appConfig = { pages: [], subPackages }
    const res = await compileInlineScenario({
      preGuardCacheGroups: true,
      files: {
        'src/app.js': `export default {}\n`,
        'src/app.config.js': `module.exports = ${JSON.stringify(appConfig)}\n`,
        'src/shared/pure-async-shared.js': `export const PAS = 'MINI_SPLIT_PURE_ASYNC_MARK'\n`,
        'src/pages/sub1/index.js': `export function load () { return Promise.all([import(/* webpackChunkName: "pages/sub1/lazy-a" */ './async/a'), import(/* webpackChunkName: "pages/sub1/lazy-b" */ './async/b')]) }\n`,
        'src/pages/sub1/async/a.js': `import { PAS } from '../../../shared/pure-async-shared'\nexport const A = PAS\n`,
        'src/pages/sub1/async/b.js': `import { PAS } from '../../../shared/pure-async-shared'\nexport const B = PAS\n`,
        'src/pages/sub2/index.js': `export function load () { return import(/* webpackChunkName: "pages/sub2/lazy-c" */ './async/c') }\n`,
        'src/pages/sub2/async/c.js': `import { PAS } from '../../../shared/pure-async-shared'\nexport const C = PAS\n`,
      },
      entries: {
        app: 'app.js',
        'pages/sub1/index': 'pages/sub1/index.js',
        'pages/sub2/index': 'pages/sub2/index.js',
      },
      appConfig,
      extraPlugins: ({ sourceDir }) => [
        new MiniSplitChunksPlugin({
          fileType: { style: '.wxss', templ: '.wxml', config: '.json', script: '.js', xs: '.wxs' },
          combination: { sourceDir, config: { framework: 'react' } } as any,
        }),
      ],
      ruleInputs: [
        { test: /^src\/pages\/sub1\/async\//, root: 'async1' },
        { test: /^src\/pages\/sub2\/async\//, root: 'async2' },
        { minChunks: 2, root: 'async-shared' },
      ],
    })
    expect(res.errors).toEqual([])
    expect(res.assets['pages/sub1/sub-vendors.js']).toBeUndefined()
    expect(Object.keys(res.assets).some(name => name.startsWith('sub-common/'))).toBe(false)
    const pas = jsAssets(res.assets, 'MINI_SPLIT_PURE_ASYNC_MARK')
    expect(pas).toHaveLength(1)
    expect(pas[0].startsWith('async-shared/')).toBe(true)
  }, 60000)

  test('covers fallback exclude on asset/resource, CSS-only fallback under minSize, and multi-tier fallback', async () => {
    // 1. asset/resource 命中 node_modules exclude 时排除整个 fallback chunk
    const assetExcludeRes = await compileInlineScenario({
      files: {
        'node_modules/secret/package.json': '{"name":"secret","main":"index.js"}\n',
        'node_modules/secret/icon.png': 'PNG_BINARY_PLACEHOLDER',
        'src/components/Panel.js': `import icon from 'secret/icon.png'\nexport const P = 'ASSET_PANEL_MARK:' + icon\n`,
        'src/pages/page1/index.js': `export function load () { return import('../../components/Panel') }\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }] },
      extraModuleRules: [{ test: /\.png$/, type: 'asset/resource' }],
      ruleInputs: [
        { minChunks: 1, exclude: /^node_modules\/secret\//, root: 'async-fallback' },
      ],
    })
    expect(assetExcludeRes.errors).toEqual([])
    expect(assetExcludeRes.appJson.subPackages.some((item: any) => item.root === 'async-fallback')).toBe(false)
    const panelAssets = jsAssets(assetExcludeRes.assets, 'ASSET_PANEL_MARK:')
    expect(panelAssets).toHaveLength(1)
    expect(panelAssets[0].startsWith('async-fallback/')).toBe(false)

    // 2. 纯 CSS（!hasJs）fallback chunk 真正走 resolveFallbackRuleForChunk（无常规规则拦截），
    //    即使配了非零 minSize，也能完成样式回填且不登记幽灵分包；含 JS 的小组件不被拆入 async-fallback
    const cssOnlyFallbackRes = await compileInlineScenario({
      files: {
        'src/components/only-fb.css': `.css-only-fallback { color: magenta; }\n`,
        'src/components/FbComp.js': `import './only-fb.css'\nexport const FBC = 'FB_COMP_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('../../components/FbComp') }\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }] },
      extraCacheGroups: {
        onlyFbCss: {
          chunks: 'async',
          test: /only-fb\.css$/,
          type: 'css/mini-extract',
          minChunks: 1,
          minSize: 0,
          priority: 100,
          enforce: true,
        },
      },
      ruleInputs: [
        { minChunks: 1, minSize: 1024, root: 'async-fallback' },
      ],
    })
    expect(cssOnlyFallbackRes.errors).toEqual([])
    const fbCompAssets = jsAssets(cssOnlyFallbackRes.assets, 'FB_COMP_MARK')
    expect(fbCompAssets).toHaveLength(1)
    expect(fbCompAssets[0].startsWith('async-fallback/')).toBe(false)
    expect(cssOnlyFallbackRes.appJson.subPackages.some((item: any) => item.root === 'async-fallback')).toBe(false)
    expect(cssOnlyFallbackRes.assets['async-fallback/index.js']).toBeUndefined()
    expect(cssOnlyFallbackRes.assets['pages/page1/index.wxss']).toContain('.css-only-fallback')
    expect(Object.keys(cssOnlyFallbackRes.assets).some(name => name.endsWith('.wxss') && name !== 'pages/page1/index.wxss')).toBe(false)

    // 3. 多层 minChunks: 1 + minSize 兜底降级到低优先级规则
    const multiTierFbRes = await compileInlineScenario({
      files: {
        'src/components/small-fb.js': `export const S = 'SMALL_FB_TIER_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return import('../../components/small-fb') }\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }] },
      ruleInputs: [
        { minChunks: 1, minSize: 50000, priority: 10, root: 'fallback-large' },
        { minChunks: 1, priority: 0, root: 'fallback-small' },
      ],
    })
    expect(multiTierFbRes.errors).toEqual([])
    const smallFbAssets = jsAssets(multiTierFbRes.assets, 'SMALL_FB_TIER_MARK')
    expect(smallFbAssets).toHaveLength(1)
    expect(smallFbAssets[0].startsWith('fallback-small/')).toBe(true)
    expect(multiTierFbRes.appJson.subPackages.some((item: any) => item.root === 'fallback-large')).toBe(false)
  }, 60000)

  test('avoids false conflict errors when higher-priority minSize wins and deduplicates conflict errors per rule pair', async () => {
    const entries = { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' }
    const appConfig = { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] }
    const baseRules = [
      { test: /^src\/pages\/page1\//, root: 'async1' },
      { test: /^src\/pages\/page2\//, root: 'async2' },
      { minChunks: 2, minSize: 500, priority: 10, root: 'shared-large' },
      { minChunks: 2, priority: 0, root: 'shared-a' },
      { minChunks: 2, priority: 0, root: 'shared-b' },
    ]

    // 1. 高优先级 minSize 规则命中大模块，底层并列冲突不误报
    const bigRes = await compileInlineScenario({
      files: {
        'src/shared/big.js': `export const BIG = '${'X'.repeat(2000)}'\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { BIG } from '../../shared/big'\nexport const A = 'BIG_MARK' + BIG\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { BIG } from '../../shared/big'\nexport const B = 'BIG_MARK' + BIG\n`,
      },
      entries,
      appConfig,
      ruleInputs: baseRules,
    })
    expect(bigRes.errors).toEqual([])
    const bigAssets = jsAssets(bigRes.assets, 'X'.repeat(100))
    expect(bigAssets).toHaveLength(1)
    expect(bigAssets[0].startsWith('shared-large/')).toBe(true)

    // 2. 小模块未达高优先级 minSize 降级到底层且底层同级冲突时，仍正确报 1 条冲突错误
    const smallRes = await compileInlineScenario({
      files: {
        'src/shared/small.js': `export const SMALL = 'TINY_SHARED'\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { SMALL } from '../../shared/small'\nexport const A = SMALL\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { SMALL } from '../../shared/small'\nexport const B = SMALL\n`,
      },
      entries,
      appConfig,
      ruleInputs: [
        ...baseRules.slice(0, 2),
        { minChunks: 2, minSize: 50000, priority: 10, root: 'shared-large' },
        ...baseRules.slice(3),
      ],
    })
    expect(smallRes.errors).toHaveLength(1)
    expect(smallRes.errors[0]).toContain('目标配置不同')

    // 3. 同一对冲突规则命中多个不同共享模块（u1.js / u2.js）时，按规则对去重只报 1 条
    const dedupRes = await compileInlineScenario({
      files: {
        'src/shared/u1.js': `export const U1 = 'U1'\n`,
        'src/shared/u2.js': `export const U2 = 'U2'\n`,
        'src/pages/page1/index.js': `export function load () { return Promise.all([import('./lazy-a1'), import('./lazy-a2')]) }\n`,
        'src/pages/page1/lazy-a1.js': `import { U1 } from '../../shared/u1'\nexport const A1 = U1\n`,
        'src/pages/page1/lazy-a2.js': `import { U2 } from '../../shared/u2'\nexport const A2 = U2\n`,
        'src/pages/page2/index.js': `export function load () { return Promise.all([import('./lazy-b1'), import('./lazy-b2')]) }\n`,
        'src/pages/page2/lazy-b1.js': `import { U1 } from '../../shared/u1'\nexport const B1 = U1\n`,
        'src/pages/page2/lazy-b2.js': `import { U2 } from '../../shared/u2'\nexport const B2 = U2\n`,
      },
      entries,
      appConfig,
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { minChunks: 2, root: 'shared-a' },
        { minChunks: 2, root: 'shared-b' },
      ],
    })
    expect(dedupRes.errors).toHaveLength(1)
    expect(dedupRes.errors[0]).toContain('目标配置不同')
  }, 60000)

  test('handles Tarjan SCC cycles, real second-run watch refresh, and minimized production runtime mappings', async () => {
    // 1. 循环依赖 SCC 跨异步分包目标计数
    const sccRes = await compileInlineScenario({
      files: {
        'src/shared/cycle-a.js': `import { CB } from './cycle-b'\nexport const CA = 'SCC_CYCLE_A:' + (typeof CB)\n`,
        'src/shared/cycle-b.js': `import { CA } from './cycle-a'\nexport const CB = 'SCC_CYCLE_B:' + (typeof CA)\n`,
        'src/pages/page1/index.js': `export function load () { return import('./lazy-a') }\n`,
        'src/pages/page1/lazy-a.js': `import { CA } from '../../shared/cycle-a'\nexport const A = CA\n`,
        'src/pages/page2/index.js': `export function load () { return import('./lazy-b') }\n`,
        'src/pages/page2/lazy-b.js': `import { CB } from '../../shared/cycle-b'\nexport const B = CB\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      ruleInputs: [
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { minChunks: 2, root: 'async-shared' },
      ],
    })
    expect(sccRes.errors).toEqual([])
    const cycleA = jsAssets(sccRes.assets, 'SCC_CYCLE_A:')
    const cycleB = jsAssets(sccRes.assets, 'SCC_CYCLE_B:')
    expect(cycleA).toHaveLength(1)
    expect(cycleA[0].startsWith('async-shared/')).toBe(true)
    expect(cycleB).toHaveLength(1)
    expect(cycleB[0].startsWith('async-shared/')).toBe(true)

    // 2. production minimize: true 下验证压缩后产物与 runtime.js 路由映射
    const prodMinRes = await compileInlineScenario({
      mode: 'production',
      minimize: true,
      files: {
        'src/shared/cross.js': `export const C = 'MIN_PROD_CROSS_MARK'\n`,
        'src/components/fb.js': `export const FB = 'MIN_PROD_FB_MARK'\n`,
        'src/pages/page1/index.js': `export function load () { return Promise.all([import('./async/a1'), import('../../components/fb')]) }\n`,
        'src/pages/page1/async/a1.js': `import { C } from '../../../shared/cross'\nexport const A1 = C\n`,
        'src/pages/page2/index.js': `export function load () { return import('./async/a2') }\n`,
        'src/pages/page2/async/a2.js': `import { C } from '../../../shared/cross'\nexport const A2 = C\n`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] },
      ruleInputs: [
        { test: /^src\/pages\/page1\/async\//, root: 'async1' },
        { test: /^src\/pages\/page2\/async\//, root: 'async2' },
        { minChunks: 2, root: 'async-shared' },
        { minChunks: 1, root: 'async-fallback' },
      ],
    })
    expect(prodMinRes.errors).toEqual([])
    expect(prodMinRes.assets['runtime.js']).toContain('async-shared')
    expect(prodMinRes.assets['runtime.js']).toContain('async-fallback')
    expect(prodMinRes.assets['runtime.js']).toContain('require.async')

    // 3. 真实第二次 compilation（模拟 watch 刷新规则后再次编译）：规则变更真正生效
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-async-watch-'))
    tempDirs.push(dir)
    const sourceDir = path.join(dir, 'src')
    const write = (rel: string, content: string) => {
      const full = path.join(dir, rel)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, content)
    }
    write('src/shared/u.js', `export const U = 'WATCH_REFRESH_U_MARK'\n`)
    write('src/pages/page1/index.js', `export function load () { return import('./a1') }\n`)
    write('src/pages/page1/a1.js', `import { U } from '../../shared/u'\nexport const A1 = U\n`)
    write('src/pages/page2/index.js', `export function load () { return import('./a2') }\n`)
    write('src/pages/page2/a2.js', `import { U } from '../../shared/u'\nexport const A2 = U\n`)

    const appConfig = { pages: [], subPackages: [{ root: 'pages/page1', pages: ['index'] }, { root: 'pages/page2', pages: ['index'] }] }
    const miniPlugin: any = {
      appConfig: JSON.parse(JSON.stringify(appConfig)),
      appEntry: path.join(sourceDir, 'app.js'),
      filesConfig: { app: { content: JSON.parse(JSON.stringify(appConfig)) } },
      options: { sourceDir, fileType: { style: '.wxss', templ: '.wxml', config: '.json' }, combination: { config: {} } },
      hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
      getConfigFilePath: () => path.join(sourceDir, 'app.json'),
      getConfigPath: () => 'app.json',
    }
    const plugin = new AsyncSubPackagePlugin(miniPlugin)
    const setRules = (sharedRoot: string) => {
      const rules = normalizeAsyncSubPackageRules([
        { test: /^src\/pages\/page1\//, root: 'async1' },
        { test: /^src\/pages\/page2\//, root: 'async2' },
        { minChunks: 2, root: sharedRoot },
      ])
      plugin.updateAsyncRules(rules)
      plugin.updateAsyncRuntimeRoots(rules.flatMap(rule => rule.roots.map(asyncRoot => ({ sourceRoot: '', asyncRoot }))))
    }
    setRules('async-shared-v1')

    const compiler = webpack({
      context: dir,
      mode: 'development',
      target: 'web',
      cache: false,
      devtool: false,
      entry: {
        'pages/page1/index': path.join(sourceDir, 'pages/page1/index.js'),
        'pages/page2/index': path.join(sourceDir, 'pages/page2/index.js'),
      },
      output: { path: path.join(dir, 'output'), filename: '[name].js', chunkFilename: '[name].js' },
      optimization: { emitOnErrors: true, minimize: false, runtimeChunk: { name: 'runtime' }, splitChunks: { chunks: 'all', minSize: 0 } },
    })
    compiler.outputFileSystem = createFsFromVolume(new Volume())
    plugin.apply(compiler)

    const runOnce = () => new Promise<string[]>((resolve, reject) => {
      compiler.run((err, stats) => {
        if (err) return reject(err)
        if (!stats || stats.hasErrors()) return reject(new Error(JSON.stringify(stats?.toJson({ all: false, errors: true }).errors)))
        resolve(stats.compilation.getAssets().map(a => a.name))
      })
    })
    try {
      const run1Assets = await runOnce()
      expect(run1Assets.some(name => name.startsWith('async-shared-v1/'))).toBe(true)

      setRules('async-shared-v2')
      plugin.apply(compiler)
      const run2Assets = await runOnce()
      expect(run2Assets.some(name => name.startsWith('async-shared-v2/'))).toBe(true)
      expect(run2Assets.some(name => name.startsWith('async-shared-v1/'))).toBe(false)
    } finally {
      await new Promise<void>((resolve, reject) => compiler.close(err => err ? reject(err) : resolve()))
    }
  }, 60000)

  test('splits static cross-rule imports across regular rules and fallback chunks without multi-target conflict', async () => {
    const res = await compileInlineScenario({
      files: {
        'src/pages/index/index.js': [
          `export function load () {`,
          `  return Promise.all([`,
          `    import('../list/index'),`,
          `    import('../detail/index'),`,
          `    import('../../components/PayBox/index'),`,
          `  ])`,
          `}`,
        ].join('\n'),
        'src/pages/list/index.js': [
          `import { ListUtil } from '../../utils/listUtil'`,
          `import { triggerPay } from '../detail/payRouterTools'`,
          `import { SharedCard } from '../../components/shared-card'`,
          `import { ListOnly } from '../../components/list-only'`,
          `import './list.css'`,
          `export const LIST = 'LIST_PAGE_MARK' + ListUtil + triggerPay + SharedCard + ListOnly`,
        ].join('\n'),
        'src/pages/list/list.css': `.list-page { color: blue; }\n`,
        'src/pages/detail/index.js': [
          `import { ListUtil } from '../../utils/listUtil'`,
          `import { triggerPay } from './payRouterTools'`,
          `import { SharedCard } from '../../components/shared-card'`,
          `import './detail.css'`,
          `export const DETAIL = 'DETAIL_PAGE_MARK' + ListUtil + triggerPay + SharedCard`,
        ].join('\n'),
        'src/pages/detail/detail.css': `.detail-page { color: green; }\n`,
        'src/pages/detail/payRouterTools.js': `export const triggerPay = 'DETAIL_PAY_ROUTER_MARK'\n`,
        'src/utils/listUtil.js': `export const ListUtil = 'UTILS_LIST_MARK'\n`,
        'src/utils/payUtil.js': `export const PayUtil = 'UTILS_PAY_MARK'\n`,
        'src/components/shared-card.js': `import './shared-card.css'\nexport const SharedCard = 'SHARED_CARD_MARK'\n`,
        'src/components/shared-card.css': `.shared-card { color: purple; }\n`,
        'src/components/list-only.js': `export const ListOnly = 'LIST_ONLY_PRIVATE_MARK'\n`,
        'src/components/PayBox/index.js': [
          `import { PayUtil } from '../../utils/payUtil'`,
          `import { PayBoxHelper } from './helper'`,
          `import './paybox.css'`,
          `export const PayBox = 'PAYBOX_FALLBACK_MARK' + PayUtil + PayBoxHelper`,
        ].join('\n'),
        'src/components/PayBox/helper.js': `export const PayBoxHelper = 'PAYBOX_HELPER_MARK'\n`,
        'src/components/PayBox/paybox.css': `.paybox-fallback { color: orange; }\n`,
      },
      entries: { 'pages/index/index': 'pages/index/index.js' },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /pages\/detail\//, root: '../order_subs/chunk1' },
        { test: /pages\/list\//, root: '../order_subs/chunk2' },
        { test: /utils\//, root: '../order_subs/chunk3' },
        { minChunks: 2, root: '../order_subs/shared_chunk' },
        { minChunks: 1, root: '../order_subs/fallback_chunk' },
      ],
    })

    expect(res.errors).toEqual([])

    const detailAssets = jsAssets(res.assets, 'DETAIL_PAGE_MARK')
    const payRouterAssets = jsAssets(res.assets, 'DETAIL_PAY_ROUTER_MARK')
    const listAssets = jsAssets(res.assets, 'LIST_PAGE_MARK')
    const listOnlyAssets = jsAssets(res.assets, 'LIST_ONLY_PRIVATE_MARK')
    const listUtilAssets = jsAssets(res.assets, 'UTILS_LIST_MARK')
    const payUtilAssets = jsAssets(res.assets, 'UTILS_PAY_MARK')
    const sharedCardAssets = jsAssets(res.assets, 'SHARED_CARD_MARK')
    const payBoxAssets = jsAssets(res.assets, 'PAYBOX_FALLBACK_MARK')
    const payBoxHelperAssets = jsAssets(res.assets, 'PAYBOX_HELPER_MARK')

    expect(detailAssets).toHaveLength(1)
    expect(detailAssets[0].startsWith('../order_subs/chunk1/')).toBe(true)
    expect(payRouterAssets).toHaveLength(1)
    expect(payRouterAssets[0].startsWith('../order_subs/chunk1/')).toBe(true)

    expect(listAssets).toHaveLength(1)
    expect(listAssets[0].startsWith('../order_subs/chunk2/')).toBe(true)
    expect(listOnlyAssets).toHaveLength(1)
    expect(listOnlyAssets[0].startsWith('../order_subs/chunk2/')).toBe(true)

    expect(listUtilAssets).toHaveLength(1)
    expect(listUtilAssets[0].startsWith('../order_subs/chunk3/')).toBe(true)
    expect(payUtilAssets).toHaveLength(1)
    expect(payUtilAssets[0].startsWith('../order_subs/chunk3/')).toBe(true)

    expect(sharedCardAssets).toHaveLength(1)
    expect(sharedCardAssets[0].startsWith('../order_subs/shared_chunk/')).toBe(true)

    expect(payBoxAssets).toHaveLength(1)
    expect(payBoxAssets[0].startsWith('../order_subs/fallback_chunk/')).toBe(true)
    expect(payBoxHelperAssets).toHaveLength(1)
    expect(payBoxHelperAssets[0].startsWith('../order_subs/fallback_chunk/')).toBe(true)

    // 样式全部回填至 pages/index/index.wxss
    expect(res.assets['pages/index/index.wxss']).toContain('.list-page')
    expect(res.assets['pages/index/index.wxss']).toContain('.detail-page')
    expect(res.assets['pages/index/index.wxss']).toContain('.shared-card')
    expect(res.assets['pages/index/index.wxss']).toContain('.paybox-fallback')
  }, 60000)

  test('catches equal-priority regular rule conflicts in SplitChunksPlugin without crashing compilation', async () => {
    const res = await compileInlineScenario({
      files: {
        'src/pages/index/index.js': [
          `export function load () {`,
          `  return Promise.all([import('../../components/conflict/box'), import('../list/index')])`,
          `}`,
        ].join('\n'),
        'src/components/conflict/box.js': [
          `import './box.css'`,
          `export const Box = 'CONFLICT_REGULAR_BOX_MARK'`,
        ].join('\n'),
        'src/components/conflict/box.css': `.conflict-box { color: red; }\n`,
        'src/pages/list/index.js': [
          `import { Box } from '../../components/conflict/box'`,
          `export const List = 'LIST_WITH_CONFLICT:' + Box`,
        ].join('\n'),
      },
      entries: { 'pages/index/index': 'pages/index/index.js' },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /^src\/components\/conflict\//, root: 'async-a', priority: 5 },
        { test: /^src\/components\/conflict\//, root: 'async-b', priority: 5 },
        { test: /^src\/pages\/list\//, root: 'async-list' },
      ],
    })

    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]).toContain('目标配置不同')
    expect(res.errors.join('\n')).not.toMatch(/无法安全拆分/)
  }, 60000)

  test('fails loudly when cross-rule static imports also mix unmanaged project source without shared or fallback rules', async () => {
    // 1. 跨常规规则静态引入 + 共用未归属源码（无 shared / fallback 规则）
    const sharedUnmanagedRes = await compileInlineScenario({
      files: {
        'src/pages/index/index.js': `export function load () { return import('../list/index') }\n`,
        'src/pages/list/index.js': [
          `import { triggerPay } from '../detail/payRouterTools'`,
          `import { Unruled } from '../../components/unruled-shared'`,
          `export const LIST = 'LIST_MARK' + triggerPay + Unruled`,
        ].join('\n'),
        'src/pages/detail/payRouterTools.js': [
          `import { Unruled } from '../../components/unruled-shared'`,
          `export const triggerPay = 'PAY_MARK' + Unruled`,
        ].join('\n'),
        'src/components/unruled-shared.js': `export const Unruled = 'UNRULED_SHARED_MARK'\n`,
      },
      entries: { 'pages/index/index': 'pages/index/index.js' },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /pages\/detail\//, root: 'async-detail' },
        { test: /pages\/list\//, root: 'async-list' },
      ],
    })
    expect(sharedUnmanagedRes.errors.join('\n')).toMatch(/无法安全拆分/)
    expect(sharedUnmanagedRes.errors.join('\n')).toMatch(/unruled-shared/)

    // 2. 未归属异步入口静态引入多个不同常规规则模块（无 fallback 规则）
    const unmanagedWrapperRes = await compileInlineScenario({
      files: {
        'src/pages/index/index.js': `export function load () { return import('../wrapper/index') }\n`,
        'src/pages/wrapper/index.js': [
          `import { DETAIL } from '../detail/index'`,
          `import { LIST } from '../list/index'`,
          `export const WRAPPER = 'WRAPPER_MARK' + DETAIL + LIST`,
        ].join('\n'),
        'src/pages/detail/index.js': `export const DETAIL = 'DETAIL_MARK'\n`,
        'src/pages/list/index.js': `export const LIST = 'LIST_MARK'\n`,
      },
      entries: { 'pages/index/index': 'pages/index/index.js' },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /pages\/detail\//, root: 'async-detail' },
        { test: /pages\/list\//, root: 'async-list' },
      ],
    })
    expect(unmanagedWrapperRes.errors.join('\n')).toMatch(/无法安全拆分/)
  }, 60000)

  test('keeps below-minSize shared modules inlined when combined with cross-rule static splits and fallback rules', async () => {
    const res = await compileInlineScenario({
      files: {
        'src/pages/index/index.js': [
          `export function load () {`,
          `  return Promise.all([`,
          `    import('../detail/index'),`,
          `    import('../list/index'),`,
          `    import('../../components/PayBox/index'),`,
          `  ])`,
          `}`,
        ].join('\n'),
        'src/pages/detail/index.js': [
          `import { Tiny } from '../../components/tiny-shared'`,
          `import { DetailUtil } from '../../utils/u'`,
          `export const DETAIL = 'DETAIL_BELOW_MINSIZE_MARK' + Tiny + DetailUtil`,
        ].join('\n'),
        'src/pages/detail/payRouterTools.js': `export const triggerPay = 'PAY_ROUTER_BELOW_MINSIZE_MARK'\n`,
        'src/pages/list/index.js': [
          `import { Tiny } from '../../components/tiny-shared'`,
          `import { triggerPay } from '../detail/payRouterTools'`,
          `export const LIST = 'LIST_BELOW_MINSIZE_MARK' + Tiny + triggerPay`,
        ].join('\n'),
        'src/components/tiny-shared.js': `export const Tiny = 'TINY_BELOW_MINSIZE_MARK'\n`,
        'src/utils/u.js': `export const DetailUtil = 'DETAIL_UTIL_MARK'\n`,
        'src/utils/payUtil.js': `export const PayUtil = 'PAY_UTIL_MARK'\n`,
        'src/components/PayBox/index.js': [
          `import { PayUtil } from '../../utils/payUtil'`,
          `export const PayBox = 'PAYBOX_BELOW_MINSIZE_MARK' + PayUtil`,
        ].join('\n'),
      },
      entries: { 'pages/index/index': 'pages/index/index.js' },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /pages\/detail\//, root: 'async-detail' },
        { test: /pages\/list\//, root: 'async-list' },
        { test: /utils\//, root: 'async-utils' },
        { minChunks: 2, minSize: 50000, root: 'async-shared' },
        { minChunks: 1, root: 'async-fallback' },
      ],
    })

    expect(res.errors).toEqual([])

    const tinySharedAssets = jsAssets(res.assets, 'TINY_BELOW_MINSIZE_MARK')
    expect(tinySharedAssets).toHaveLength(2)
    expect(tinySharedAssets.every(name => name.startsWith('async-detail/') || name.startsWith('async-list/'))).toBe(true)
    expect(res.appJson.subPackages.some((item: any) => item.root === 'async-shared')).toBe(false)

    const payRouterAssets = jsAssets(res.assets, 'PAY_ROUTER_BELOW_MINSIZE_MARK')
    const payBoxAssets = jsAssets(res.assets, 'PAYBOX_BELOW_MINSIZE_MARK')
    const payUtilAssets = jsAssets(res.assets, 'PAY_UTIL_MARK')
    const detailUtilAssets = jsAssets(res.assets, 'DETAIL_UTIL_MARK')
    expect(payRouterAssets).toHaveLength(1)
    expect(payRouterAssets[0].startsWith('async-detail/')).toBe(true)
    expect(payBoxAssets).toHaveLength(1)
    expect(payBoxAssets[0].startsWith('async-fallback/')).toBe(true)
    expect(payUtilAssets).toHaveLength(1)
    expect(payUtilAssets[0].startsWith('async-utils/')).toBe(true)
    expect(detailUtilAssets).toHaveLength(1)
    expect(detailUtilAssets[0].startsWith('async-utils/')).toBe(true)
  }, 60000)

  test('does not split non-matching fallback chunks when excluded or below fallback minSize', async () => {
    const excludeRes = await compileInlineScenario({
      files: {
        'src/pages/index/index.js': `export function load () { return import('../../stay-excluded/entry') }\n`,
        'src/stay-excluded/entry.js': [
          `import { U } from '../utils/u'`,
          `export const Entry = 'EXCLUDED_ENTRY_MARK' + U`,
        ].join('\n'),
        'src/utils/u.js': `export const U = 'EXCLUDED_UTIL_MARK'\n`,
      },
      entries: { 'pages/index/index': 'pages/index/index.js' },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /utils\//, root: 'async-utils' },
        { minChunks: 1, exclude: /stay-excluded\//, root: 'async-fallback' },
      ],
    })
    expect(excludeRes.errors.join('\n')).toMatch(/无法安全拆分/)

    const minSizeRes = await compileInlineScenario({
      files: {
        'src/pages/index/index.js': `export function load () { return import('../../components/small-fb') }\n`,
        'src/components/small-fb.js': [
          `import { U } from '../utils/u'`,
          `export const Small = 'SMALL_FB_MARK' + U`,
        ].join('\n'),
        'src/utils/u.js': `export const U = 'SMALL_FB_UTIL_MARK'\n`,
      },
      entries: { 'pages/index/index': 'pages/index/index.js' },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /utils\//, root: 'async-utils' },
        { minChunks: 1, minSize: 50000, root: 'async-fallback' },
      ],
    })
    expect(minSizeRes.errors.join('\n')).toMatch(/无法安全拆分/)
  }, 60000)

  test('prevents regular split from misrouting dual-used sync and async modules when splitChunks is false', async () => {
    const res = await compileInlineScenario({
      splitChunks: false,
      files: {
        'src/pages/page1/index.js': [
          `import { DualUtil } from '../../utils/dualUtil'`,
          `export const PAGE1 = DualUtil`,
        ].join('\n'),
        'src/pages/page2/index.js': `export function load () { return import('../list/index') }\n`,
        'src/pages/list/index.js': [
          `import { DualUtil } from '../../utils/dualUtil'`,
          `export const LIST = 'LIST_DUAL_MARK' + DualUtil`,
        ].join('\n'),
        'src/utils/dualUtil.js': `export const DualUtil = 'DUAL_UTIL_MARK'\n`,
      },
      entries: {
        'pages/page1/index': 'pages/page1/index.js',
        'pages/page2/index': 'pages/page2/index.js',
      },
      appConfig: {
        pages: [],
        subPackages: [
          { root: 'pages/page1', pages: ['index'] },
          { root: 'pages/page2', pages: ['index'] },
        ],
      },
      ruleInputs: [
        { test: /pages\/list\//, root: 'async-list' },
        { test: /utils\//, root: 'async-utils' },
      ],
    })

    expect(res.errors.join('\n')).toMatch(/无法安全拆分/)
    expect(res.assets['async-utils/index.js']).toBeUndefined()
  }, 60000)

  test('preserves webpackChunkName, relocates imported-module CSS, supports regular maxSize, production mode, and watch refresh', async () => {
    const bigPadA = 'a'.repeat(420)
    const bigPadB = 'b'.repeat(420)
    const scenarioFiles = {
      'src/pages/index/index.js': [
        `export function load () {`,
        `  return Promise.all([`,
        `    import(/* webpackChunkName: "my-list" */ '../list/index'),`,
        `    import('../detail/index'),`,
        `    import('../../components/PayBox/index'),`,
        `  ])`,
        `}`,
      ].join('\n'),
      'src/pages/list/index.js': [
        `import { BigU1 } from '../../utils/bigUtil1'`,
        `import { triggerPay } from '../detail/payRouterTools'`,
        `import './list.css'`,
        `export const LIST = 'PROD_LIST_MARK' + BigU1 + triggerPay`,
      ].join('\n'),
      'src/pages/list/list.css': `.list-page { color: blue; }\n`,
      'src/pages/detail/index.js': [
        `import { BigU2 } from '../../utils/bigUtil2'`,
        `import { triggerPay } from './payRouterTools'`,
        `export const DETAIL = 'PROD_DETAIL_MARK' + BigU2 + triggerPay`,
      ].join('\n'),
      'src/pages/detail/payRouterTools.js': [
        `import './payRouterTools.css'`,
        `export const triggerPay = 'PAY_ROUTER_CSS_MARK'`,
      ].join('\n'),
      'src/pages/detail/payRouterTools.css': `.pay-router-css { color: cyan; }\n`,
      'src/utils/bigUtil1.js': `export const BigU1 = 'UTILS_BIG_1_MARK_${bigPadA}'\n`,
      'src/utils/bigUtil2.js': `export const BigU2 = 'UTILS_BIG_2_MARK_${bigPadB}'\n`,
      'src/components/PayBox/index.js': [
        `import { BigU2 } from '../../utils/bigUtil2'`,
        `export const PayBox = 'PAYBOX_PROD_MARK' + BigU2`,
      ].join('\n'),
    }
    const scenarioRules = [
      { test: /pages\/detail\//, root: 'async-detail' },
      { test: /pages\/list\//, root: 'async-list' },
      { test: /utils\//, root: ['async-utils-a', 'async-utils-b'], maxSize: 600 },
      { minChunks: 1, root: 'async-fallback' },
    ]

    const devRes = await compileInlineScenario({
      files: scenarioFiles,
      entries: { 'pages/index/index': 'pages/index/index.js' },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: scenarioRules,
    })
    expect(devRes.errors).toEqual([])
    expect(devRes.assets['async-list/async-my-list.js']).toContain('PROD_LIST_MARK')
    expect(devRes.assets['pages/index/index.wxss']).toContain('.pay-router-css')
    expect(devRes.assets['pages/index/index.wxss']).toContain('.list-page')

    const bigU1Assets = jsAssets(devRes.assets, 'UTILS_BIG_1_MARK_')
    const bigU2Assets = jsAssets(devRes.assets, 'UTILS_BIG_2_MARK_')
    expect(bigU1Assets).toHaveLength(1)
    expect(bigU2Assets).toHaveLength(1)
    const utilRoots = new Set([bigU1Assets[0].split('/')[0], bigU2Assets[0].split('/')[0]])
    expect(utilRoots).toEqual(new Set(['async-utils-a', 'async-utils-b']))

    const expectedRoots = ['async-detail', 'async-list', 'async-utils-a', 'async-utils-b', 'async-fallback']
    for (const root of expectedRoots) {
      expect(devRes.appJson.subPackages.some((item: any) => item.root === root)).toBe(true)
      expect(devRes.assets[`${root}/index.js`]).toBeDefined()
      expect(devRes.assets['runtime.js']).toContain(root)
    }

    const prodRes = await compileInlineScenario({
      mode: 'production',
      minimize: true,
      files: scenarioFiles,
      entries: { 'pages/index/index': 'pages/index/index.js' },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: scenarioRules,
    })
    expect(prodRes.errors).toEqual([])
    expect(prodRes.assets['async-list/async-my-list.js']).toBeDefined()
    expect(prodRes.assets['pages/index/index.wxss']).toContain('.pay-router-css')
    expect(prodRes.assets['runtime.js']).toContain('async-detail')
    expect(prodRes.assets['runtime.js']).toContain('async-list')
    for (const root of expectedRoots) {
      expect(prodRes.appJson.subPackages.some((item: any) => item.root === root)).toBe(true)
    }

    // Watch 模式下更新 regular 规则后二次编译，regularSplitChunkCache 与 SplitChunksPlugin 同步刷新
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-async-regular-watch-'))
    tempDirs.push(dir)
    const sourceDir = path.join(dir, 'src')
    const write = (rel: string, content: string) => {
      const full = path.join(dir, rel)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, content)
    }
    write('src/pages/index/index.js', `export function load () { return import('../list/index') }\n`)
    write('src/pages/list/index.js', [
      `import { triggerPay } from '../detail/payRouterTools'`,
      `export const LIST = 'REG_WATCH_LIST_MARK' + triggerPay`,
    ].join('\n'))
    write('src/pages/detail/payRouterTools.js', `export const triggerPay = 'REG_WATCH_DETAIL_MARK'\n`)

    const appConfig = { pages: ['pages/index/index'], subPackages: [] }
    const miniPlugin: any = {
      appConfig: JSON.parse(JSON.stringify(appConfig)),
      appEntry: path.join(sourceDir, 'app.js'),
      filesConfig: { app: { content: JSON.parse(JSON.stringify(appConfig)) } },
      options: { sourceDir, fileType: { style: '.wxss', templ: '.wxml', config: '.json' }, combination: { config: {} } },
      hooks: { afterGenerateFiles: new SyncHook(['compilation']) },
      getConfigFilePath: () => path.join(sourceDir, 'app.json'),
      getConfigPath: () => 'app.json',
    }
    const plugin = new AsyncSubPackagePlugin(miniPlugin)
    const setRules = (detailRoot: string, listRoot: string) => {
      const rules = normalizeAsyncSubPackageRules([
        { test: /^src\/pages\/detail\//, root: detailRoot },
        { test: /^src\/pages\/list\//, root: listRoot },
      ])
      plugin.updateAsyncRules(rules)
      plugin.updateAsyncRuntimeRoots(rules.flatMap(rule => rule.roots.map(asyncRoot => ({ sourceRoot: '', asyncRoot }))))
    }
    setRules('reg-detail-v1', 'reg-list-v1')

    const compiler = webpack({
      context: dir,
      mode: 'development',
      target: 'web',
      cache: false,
      devtool: false,
      entry: { 'pages/index/index': path.join(sourceDir, 'pages/index/index.js') },
      output: { path: path.join(dir, 'output'), filename: '[name].js', chunkFilename: '[name].js' },
      optimization: { emitOnErrors: true, minimize: false, runtimeChunk: { name: 'runtime' }, splitChunks: { chunks: 'all', minSize: 0 } },
    })
    compiler.outputFileSystem = createFsFromVolume(new Volume())
    plugin.apply(compiler)

    const runOnce = () => new Promise<string[]>((resolve, reject) => {
      compiler.run((err, stats) => {
        if (err) return reject(err)
        if (!stats || stats.hasErrors()) return reject(new Error(JSON.stringify(stats?.toJson({ all: false, errors: true }).errors)))
        resolve(stats.compilation.getAssets().map(a => a.name))
      })
    })
    try {
      const run1Assets = await runOnce()
      expect(run1Assets.some(name => name.startsWith('reg-detail-v1/'))).toBe(true)
      expect(run1Assets.some(name => name.startsWith('reg-list-v1/'))).toBe(true)

      setRules('reg-detail-v2', 'reg-list-v2')
      plugin.apply(compiler)
      const run2Assets = await runOnce()
      expect(run2Assets.some(name => name.startsWith('reg-detail-v2/'))).toBe(true)
      expect(run2Assets.some(name => name.startsWith('reg-list-v2/'))).toBe(true)
      expect(run2Assets.some(name => name.startsWith('reg-detail-v1/'))).toBe(false)
      expect(run2Assets.some(name => name.startsWith('reg-list-v1/'))).toBe(false)
    } finally {
      await new Promise<void>((resolve, reject) => compiler.close(err => err ? reject(err) : resolve()))
    }
  }, 60000)

  test('routes unmanaged residual sources to fallback rule even when async chunk root matches a regular rule', async () => {
    // 1. 多常规规则（detail + utils）+ 未归属残余源码 + 兜底规则：全部常规目标抽离，残余落入 fallback（不走 shared）
    const multiRuleRes = await compileInlineScenario({
      files: {
        'src/app.js': `export function boot () { return import('./hocs/extra') }\n`,
        'src/pages/index/index.js': `export function load () { return import('../detail/index') }\n`,
        'src/pages/detail/index.js': [
          `import { utilFn } from '../../utils/helper'`,
          `import { carve } from '../../hocs/with-carve'`,
          `export const detail = () => utilFn() + carve() + 'DETAIL_ROOT_MARKER'`,
        ].join('\n'),
        'src/utils/helper.js': `export const utilFn = () => 'UTIL_HELPER_MARKER'\n`,
        'src/hocs/extra.js': [
          `import { carve } from './with-carve'`,
          `export const extra = () => carve() + 'EXTRA_HOC_MARKER'`,
        ].join('\n'),
        'src/hocs/with-carve.js': `export const carve = () => 'WITH_CARVE_RESIDUAL_MARKER'\n`,
      },
      entries: {
        app: 'app.js',
        'pages/index/index': 'pages/index/index.js',
      },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /pages\/detail\//, root: 'async-detail' },
        { test: /utils\//, root: 'async-utils' },
        { minChunks: 2, root: 'async-shared' },
        { minChunks: 1, root: 'async-fallback' },
      ],
    })

    expect(multiRuleRes.errors).toEqual([])
    const detailAssets = jsAssets(multiRuleRes.assets, 'DETAIL_ROOT_MARKER')
    const utilAssets = jsAssets(multiRuleRes.assets, 'UTIL_HELPER_MARKER')
    const carveAssets = jsAssets(multiRuleRes.assets, 'WITH_CARVE_RESIDUAL_MARKER')
    expect(detailAssets.length).toBeGreaterThan(0)
    expect(detailAssets.every(name => name.startsWith('async-detail/'))).toBe(true)
    expect(utilAssets.length).toBeGreaterThan(0)
    expect(utilAssets.every(name => name.startsWith('async-utils/'))).toBe(true)
    expect(carveAssets.length).toBeGreaterThan(0)
    expect(carveAssets.every(name => name.startsWith('async-fallback/'))).toBe(true)
    expect(Object.keys(multiRuleRes.assets).some(name => name.startsWith('async-shared/'))).toBe(false)

    // 2. 仅单条常规规则（pureRegularTargets.size === 1）+ 未归属残余源码 + 兜底规则
    const singleRuleRes = await compileInlineScenario({
      files: {
        'src/app.js': `export function boot () { return import('./hocs/extra') }\n`,
        'src/pages/index/index.js': `export function load () { return import('../detail/index') }\n`,
        'src/pages/detail/index.js': [
          `import { carve } from '../../hocs/with-carve'`,
          `export const detail = () => carve() + 'SINGLE_DETAIL_ROOT_MARKER'`,
        ].join('\n'),
        'src/hocs/extra.js': [
          `import { carve } from './with-carve'`,
          `export const extra = () => carve() + 'SINGLE_EXTRA_HOC_MARKER'`,
        ].join('\n'),
        'src/hocs/with-carve.js': `export const carve = () => 'SINGLE_WITH_CARVE_MARKER'\n`,
      },
      entries: {
        app: 'app.js',
        'pages/index/index': 'pages/index/index.js',
      },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /pages\/detail\//, root: 'async-detail' },
        { minChunks: 1, root: 'async-fallback' },
      ],
    })

    expect(singleRuleRes.errors).toEqual([])
    const singleDetailAssets = jsAssets(singleRuleRes.assets, 'SINGLE_DETAIL_ROOT_MARKER')
    const singleCarveAssets = jsAssets(singleRuleRes.assets, 'SINGLE_WITH_CARVE_MARKER')
    expect(singleDetailAssets.length).toBeGreaterThan(0)
    expect(singleDetailAssets.every(name => name.startsWith('async-detail/'))).toBe(true)
    expect(singleCarveAssets.length).toBeGreaterThan(0)
    expect(singleCarveAssets.every(name => name.startsWith('async-fallback/'))).toBe(true)

    // 3. 反向场景：锚点命中常规规则 + 未归属残余源码，但兜底规则 exclude 拒绝该残余时必须报错且不拆分
    const rejectedFallbackRes = await compileInlineScenario({
      files: {
        'src/app.js': `export function boot () { return import('./hocs/extra') }\n`,
        'src/pages/index/index.js': `export function load () { return import('../detail/index') }\n`,
        'src/pages/detail/index.js': [
          `import { carve } from '../../hocs/with-carve'`,
          `export const detail = () => carve() + 'REJECTED_DETAIL_MARKER'`,
        ].join('\n'),
        'src/hocs/extra.js': [
          `import { carve } from './with-carve'`,
          `export const extra = () => carve() + 'REJECTED_EXTRA_MARKER'`,
        ].join('\n'),
        'src/hocs/with-carve.js': `export const carve = () => 'REJECTED_CARVE_MARKER'\n`,
      },
      entries: {
        app: 'app.js',
        'pages/index/index': 'pages/index/index.js',
      },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /pages\/detail\//, root: 'async-detail' },
        { minChunks: 1, exclude: /with-carve/, root: 'async-fallback' },
      ],
    })

    expect(rejectedFallbackRes.errors.join('\n')).toMatch(/无法安全拆分/)
    expect(rejectedFallbackRes.errors.join('\n')).toMatch(/with-carve/)
    expect(Object.keys(rejectedFallbackRes.assets).some(name => name.startsWith('async-detail/'))).toBe(false)
    expect(Object.keys(rejectedFallbackRes.assets).some(name => name.startsWith('async-fallback/'))).toBe(false)
  }, 60000)

  test('blocks regular extraction when a shared regular module is also in a chunk whose unmanaged residual does not match fallback', async () => {
    const res = await compileInlineScenario({
      files: {
        'src/app.js': `export function boot () { return import('./hocs/extra') }\n`,
        'src/pages/index/index.js': [
          `export function loadDetail () { return import('../detail/index') }`,
          `export function loadWrapper () { return import('../../wrapper/index') }`,
        ].join('\n'),
        'src/pages/detail/index.js': [
          `import { sharedDetail } from './shared'`,
          `import { carve } from '../../hocs/with-carve'`,
          `export const detail = () => sharedDetail() + carve() + 'CROSS_DETAIL_MARKER'`,
        ].join('\n'),
        'src/pages/detail/shared.js': `export const sharedDetail = () => 'SHARED_DETAIL_MARKER'\n`,
        'src/hocs/extra.js': [
          `import { carve } from './with-carve'`,
          `export const extra = () => carve() + 'CROSS_EXTRA_MARKER'`,
        ].join('\n'),
        'src/hocs/with-carve.js': `export const carve = () => 'CROSS_CARVE_MARKER'\n`,
        'src/wrapper/index.js': [
          `import { sharedDetail } from '../pages/detail/shared'`,
          `import { blocked } from './blocked'`,
          `export const wrapper = () => sharedDetail() + blocked() + 'BLOCKED_WRAPPER_MARKER'`,
        ].join('\n'),
        'src/wrapper/blocked.js': `export const blocked = () => 'BLOCKED_MOD_MARKER'\n`,
      },
      entries: {
        app: 'app.js',
        'pages/index/index': 'pages/index/index.js',
      },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [
        { test: /pages\/detail\//, root: 'async-detail' },
        { minChunks: 1, exclude: /blocked/, root: 'async-fallback' },
      ],
    })

    expect(res.errors.join('\n')).toMatch(/无法安全拆分/)
    expect(jsAssets(res.assets, 'SHARED_DETAIL_MARKER').some(name => name.startsWith('async-detail/'))).toBe(false)
    const wrapperAssets = jsAssets(res.assets, 'BLOCKED_WRAPPER_MARKER')
    expect(wrapperAssets.length).toBeGreaterThan(0)
    expect(wrapperAssets.some(name => res.assets[name].includes('SHARED_DETAIL_MARKER'))).toBe(true)
  }, 60000)

  test.each([
    ['development', 'json', 'src/data.json', '{"marker":"SHARED_DATA_JSON_MARKER"}', `import data from '../data.json'; export const marker = data.marker`, 'SHARED_DATA_JSON_MARKER'],
    ['production', 'json', 'src/data.json', '{"marker":"SHARED_DATA_JSON_MARKER"}', `import data from '../data.json'; export const marker = data.marker`, 'SHARED_DATA_JSON_MARKER'],
    ['development', 'cjs', 'src/shared.cjs', `module.exports = { marker: 'SHARED_CJS_MARKER' }\n`, `const shared = require('../shared.cjs'); export const marker = shared.marker`, 'SHARED_CJS_MARKER'],
    ['production', 'cjs', 'src/shared.cjs', `module.exports = { marker: 'SHARED_CJS_MARKER' }\n`, `const shared = require('../shared.cjs'); export const marker = shared.marker`, 'SHARED_CJS_MARKER'],
    ['development', 'css', 'src/shared.css', `.shared-css-marker { color: red; }\n`, `import '../shared.css'; export const marker = 'SHARED_CSS_MARKER'`, 'shared-css-marker'],
    ['production', 'css', 'src/shared.css', `.shared-css-marker { color: red; }\n`, `import '../shared.css'; export const marker = 'SHARED_CSS_MARKER'`, 'shared-css-marker'],
  ] as const)('keeps shared .%s (%s) buildable via common split when no minChunks rule is configured', async (mode, ext, sharedFile, sharedContent, lazyImport, marker) => {
    const res = await compileInlineScenario({
      mode,
      files: {
        'src/app.js': `export default {}\n`,
        'src/p1/index.js': `export const load = () => import('./lazy')\n`,
        'src/p1/lazy.js': `${lazyImport} + '_P1'\n`,
        'src/p2/index.js': `export const load = () => import('./lazy')\n`,
        'src/p2/lazy.js': `${lazyImport} + '_P2'\n`,
        [sharedFile]: sharedContent,
      },
      entries: {
        app: 'app.js',
        'p1/index': 'p1/index.js',
        'p2/index': 'p2/index.js',
      },
      appConfig: { pages: ['p1/index', 'p2/index'], subPackages: [] },
      ruleInputs: [
        { test: 'p1/lazy', root: 'async1' },
        { test: 'p2/lazy', root: 'async2' },
      ],
    })

    expect(res.errors, `unexpected errors for shared .${ext} (${mode})`).toEqual([])
    expect(Object.keys(res.assets).some(name => name.startsWith('async1/'))).toBe(true)
    expect(Object.keys(res.assets).some(name => name.startsWith('async2/'))).toBe(true)
    const markerAssets = Object.keys(res.assets).filter(name => res.assets[name].includes(marker))
    expect(markerAssets.some(name => name.startsWith('common.'))).toBe(true)
    expect(markerAssets.some(name => name.startsWith('async1/') || name.startsWith('async2/'))).toBe(false)
  }, 60000)

  test.each([
    [
      'cjs',
      {
        'node_modules/pkg/package.json': '{"name":"pkg","main":"index.cjs"}\n',
        'node_modules/pkg/index.cjs': `module.exports = { marker: 'DIRECT_CJS_PKG_MARK' }\n`,
        'src/pages/index/index.js': `export const load = () => import('pkg')\n`,
      },
      { test: /^node_modules\/pkg\//, root: 'async-pkg' },
      'async-pkg',
      'DIRECT_CJS_PKG_MARK',
    ],
    [
      'json',
      {
        'src/data/config.json': '{"marker":"DIRECT_JSON_ENTRY_MARK"}\n',
        'src/pages/index/index.js': `export const load = () => import('../../data/config.json')\n`,
      },
      { test: /^src\/data\//, root: 'async-data' },
      'async-data',
      'DIRECT_JSON_ENTRY_MARK',
    ],
  ] as const)('routes directly dynamically imported .%s module when only regular rule matches it', async (_ext, files, rule, expectedRoot, marker) => {
    const res = await compileInlineScenario({
      mode: 'development',
      files: {
        'src/app.js': `export default {}\n`,
        ...files,
      },
      entries: {
        app: 'app.js',
        'pages/index/index': 'pages/index/index.js',
      },
      appConfig: { pages: ['pages/index/index'], subPackages: [] },
      ruleInputs: [rule],
    })

    expect(res.errors).toEqual([])
    expect(res.appJson.subPackages.some((item: any) => item.root === expectedRoot)).toBe(true)
    const matchedAssets = jsAssets(res.assets, marker)
    expect(matchedAssets.length).toBeGreaterThan(0)
    expect(matchedAssets.every(name => name.startsWith(`${expectedRoot}/`))).toBe(true)
  }, 60000)

  test('keeps statically shared json in common split even when broad regular rule matches src/ without minChunks', async () => {
    const res = await compileInlineScenario({
      mode: 'development',
      files: {
        'src/app.js': `export default {}\n`,
        'src/data.json': '{"marker":"BROAD_RULE_SHARED_JSON_MARK"}\n',
        'src/p1/index.js': `export const load = () => import('./lazy')\n`,
        'src/p1/lazy.js': `import data from '../data.json'; export const marker = data.marker + '_P1'\n`,
        'src/p2/index.js': `export const load = () => import('./lazy')\n`,
        'src/p2/lazy.js': `import data from '../data.json'; export const marker = data.marker + '_P2'\n`,
      },
      entries: {
        app: 'app.js',
        'p1/index': 'p1/index.js',
        'p2/index': 'p2/index.js',
      },
      appConfig: { pages: ['p1/index', 'p2/index'], subPackages: [] },
      ruleInputs: [
        { test: /^src\//, root: 'async-a' },
      ],
    })

    expect(res.errors).toEqual([])
    const markerAssets = Object.keys(res.assets).filter(name => res.assets[name].includes('BROAD_RULE_SHARED_JSON_MARK'))
    expect(markerAssets.some(name => name.startsWith('common.'))).toBe(true)
    expect(markerAssets.some(name => name.startsWith('async-a/'))).toBe(false)
  }, 60000)

  test.each(['cjs', 'json'])('honors a separate regular rule for a static .%s dependency of a lazy entry', async ext => {
    const result = await compileInlineScenario({
      mode: 'production',
      files: {
        'src/pages/home.js': "globalThis.load = () => import('./lazy')",
        'src/pages/lazy.js': "import pkg from 'pkg'; export default pkg.name + 'LAZY_OWNER'",
        'node_modules/pkg/package.json': JSON.stringify({ name: 'pkg', main: 'index.' + ext }),
        ['node_modules/pkg/index.' + ext]: ext === 'cjs'
          ? 'module.exports = { name: "STATIC_PKG" }'
          : '{"name":"STATIC_PKG"}',
      },
      entries: { 'pages/home': 'pages/home.js' },
      appConfig: { pages: ['pages/home'], subPackages: [] },
      ruleInputs: [
        { test: 'pages/lazy', root: 'async-page' },
        { test: /^node_modules\/pkg\//, root: 'async-pkg' },
      ],
    })
    expect(result.errors).toEqual([])
    expect(jsAssets(result.assets, 'LAZY_OWNER')).toEqual([expect.stringMatching(/^async-page\//)])
    expect(jsAssets(result.assets, 'STATIC_PKG')).toEqual([expect.stringMatching(/^async-pkg\//)])
    expect(result.appJson.subPackages.map(item => item.root)).toContain('async-pkg')
  })

  test.each(['cjs', 'json'])('lets a direct .%s import inherit its page rule without minChunks', async ext => {
    const result = await compileInlineScenario({
      files: {
        'src/pages/home.js': "globalThis.load = () => import('../data." + ext + "')",
        ['src/data.' + ext]: ext === 'cjs' ? 'module.exports = "INHERITED_DATA"' : '{"name":"INHERITED_DATA"}',
      },
      entries: { 'pages/home': 'pages/home.js' },
      appConfig: { pages: ['pages/home'], subPackages: [] },
      ruleInputs: [{ test: 'pages/home', root: 'async-page' }],
    })
    expect(result.errors).toEqual([])
    expect(jsAssets(result.assets, 'INHERITED_DATA')).toEqual([expect.stringMatching(/^async-page\//)])
  })

  test('splits a directly dynamically imported npm entry separately from its static npm dependency', async () => {
    const panelPayload = 'PANEL_MARKER_' + 'p'.repeat(3500)
    const result = await compileInlineScenario({
      mode: 'production',
      files: {
        'src/pages/home.js': "globalThis.load = () => import('panel').then(m => m.default)",
        'node_modules/panel/package.json': JSON.stringify({ name: 'panel', main: 'index.js' }),
        'node_modules/panel/index.js': `import value from 'tool'; export default value + ${JSON.stringify(panelPayload)};`,
        'node_modules/tool/package.json': JSON.stringify({ name: 'tool', main: 'index.js' }),
        'node_modules/tool/index.js': "export default 'TOOL_MARKER';",
      },
      entries: { 'pages/home': 'pages/home.js' },
      appConfig: { pages: ['pages/home'], subPackages: [] },
      ruleInputs: [
        { test: /^node_modules\/tool\//, root: ['tools-a', 'tools-b'], maxSize: 1000 },
        { test: /^node_modules\/panel\//, minChunks: 1, root: 'panels' },
      ],
    })

    expect(result.errors).toEqual([])
    expect(jsAssets(result.assets, 'PANEL_MARKER_')).toEqual([expect.stringMatching(/^panels\//)])
    expect(jsAssets(result.assets, 'TOOL_MARKER')).toEqual([expect.stringMatching(/^tools-(a|b)\//)])
  }, 60000)

  test('keeps a third-party dependency shared by sync and async imports out of async fallback subpackages', async () => {
    const sharedPayload = 'SYNC_ASYNC_TOOL_' + 's'.repeat(1200)
    const result = await compileInlineScenario({
      mode: 'production',
      files: {
        'src/pages/home.js': `
          import shared from 'shared-dep'
          globalThis.syncValue = shared
          globalThis.load = () => import('lazy-pkg').then(m => m.default)
        `,
        'node_modules/shared-dep/package.json': JSON.stringify({ name: 'shared-dep', main: 'index.js' }),
        'node_modules/shared-dep/index.js': `export default ${JSON.stringify(sharedPayload)};`,
        'node_modules/lazy-pkg/package.json': JSON.stringify({ name: 'lazy-pkg', main: 'index.js' }),
        'node_modules/lazy-pkg/index.js': "import shared from 'shared-dep'; export default shared + '_LAZY_PKG_MARKER';",
      },
      entries: { 'pages/home': 'pages/home.js' },
      appConfig: { pages: ['pages/home'], subPackages: [] },
      ruleInputs: [
        { test: /^node_modules\/lazy-pkg\//, minChunks: 1, root: 'lazy-pkg-sub' },
      ],
    })

    expect(result.errors).toEqual([])
    expect(jsAssets(result.assets, 'LAZY_PKG_MARKER')).toEqual([expect.stringMatching(/^lazy-pkg-sub\//)])
    const sharedAssets = jsAssets(result.assets, 'SYNC_ASYNC_TOOL_')
    expect(sharedAssets.length).toBeGreaterThan(0)
    expect(sharedAssets.some(name => name.startsWith('lazy-pkg-sub/'))).toBe(false)
  }, 60000)

  test.each([
    { name: 'both-below', size: 1000, expectError: false, expectedPrefix: /^fallback\// },
    { name: 'one-meets', size: 4200, expectError: false, expectedPrefix: /^first\// },
    { name: 'both-meet', size: 7000, expectError: true, expectedPrefix: null },
  ])('checks shared rule priority tie conflicts after minSize filtering ($name)', async ({ name, size, expectError, expectedPrefix }) => {
    const payload = 'SHARED_PANEL_MARKER_' + 'x'.repeat(size)
    const result = await compileInlineScenario({
      mode: 'production',
      files: {
        'src/pages/page1/index.js': "globalThis.load = () => import('./lazy-a.js').then(m => m.default)",
        'src/pages/page2/index.js': "globalThis.load = () => import('./lazy-b.js').then(m => m.default)",
        'src/pages/page1/lazy-a.js': "import panel from '../../components/Panel.js'; export default panel + '_A'",
        'src/pages/page2/lazy-b.js': "import panel from '../../components/Panel.js'; export default panel + '_B'",
        'src/components/Panel.js': `export default ${JSON.stringify(payload)};`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: {
        pages: [],
        subPackages: [
          { root: 'pages/page1', pages: ['index'] },
          { root: 'pages/page2', pages: ['index'] },
        ],
      },
      ruleInputs: [
        { test: /^components\//, minChunks: 2, minSize: 3000, root: 'first' },
        { test: /Panel\.js$/, minChunks: 2, minSize: 6000, root: 'second' },
        { minChunks: 1, root: 'fallback' },
      ],
    })

    if (expectError) {
      expect(result.errors.length).toBeGreaterThan(0)
      expect(result.errors.join('\n')).toMatch(/优先|priority|冲突|conflict|命中多条/i)
    } else {
      expect(result.errors).toEqual([])
      const panelAssets = jsAssets(result.assets, 'SHARED_PANEL_MARKER_')
      expect(panelAssets.length).toBeGreaterThan(0)
      expect(panelAssets.every(name => expectedPrefix!.test(name))).toBe(true)
      if (name === 'one-meets') {
        expect(panelAssets).toHaveLength(1)
      }
    }
  }, 60000)

  test('filters shared rule minSize by matching candidate size instead of whole chunk size', async () => {
    const result = await compileInlineScenario({
      files: {
        'src/pages/page1/index.js': "globalThis.load = () => import('../../shared/M.js').then(m => m.default)",
        'src/pages/page2/index.js': "globalThis.load = () => import('../../shared/M.js').then(m => m.default)",
        'src/shared/M.js': "import big from './N.js'; export default 'SHARED_PANEL_MARKER' + big",
        'src/shared/N.js': `export default ${JSON.stringify('n'.repeat(7000))}`,
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: {
        pages: [],
        subPackages: [
          { root: 'pages/page1', pages: ['index'] },
          { root: 'pages/page2', pages: ['index'] },
        ],
      },
      ruleInputs: [
        { test: /^src\/shared\/M\.js$/, minChunks: 2, minSize: 3000, root: 'first' },
        { test: /^src\/shared\/M\.js$/, minChunks: 2, minSize: 6000, root: 'second' },
        { minChunks: 1, root: 'fallback' },
      ],
    })

    expect(result.errors).toEqual([])
    const panelAssets = jsAssets(result.assets, 'SHARED_PANEL_MARKER')
    expect(panelAssets.length).toBeGreaterThan(0)
    expect(panelAssets.every(name => name.startsWith('fallback/'))).toBe(true)
  }, 60000)

  test('routes below-minSize direct dynamic npm entry to fallback while splitting its regular-rule dependency', async () => {
    const panelPayload = 'PANEL_BELOW_MINSIZE_' + 'p'.repeat(3000)
    const result = await compileInlineScenario({
      mode: 'production',
      files: {
        'src/pages/page1/index.js': "globalThis.load = () => import('panel').then(m => m.default)",
        'src/pages/page2/index.js': "globalThis.load = () => import('panel').then(m => m.default)",
        'node_modules/panel/package.json': JSON.stringify({ name: 'panel', main: 'index.js' }),
        'node_modules/panel/index.js': `import tool from 'tool'; export default tool + ${JSON.stringify(panelPayload)};`,
        'node_modules/tool/package.json': JSON.stringify({ name: 'tool', main: 'index.js' }),
        'node_modules/tool/index.js': "export default 'TOOL_BELOW_MINSIZE_MARKER';",
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: {
        pages: [],
        subPackages: [
          { root: 'pages/page1', pages: ['index'] },
          { root: 'pages/page2', pages: ['index'] },
        ],
      },
      ruleInputs: [
        { test: /^node_modules\/tool\//, root: ['tools-a', 'tools-b'], maxSize: 1000 },
        { test: /^node_modules\/panel\//, minChunks: 2, minSize: 6000, root: 'big' },
        { test: /^node_modules\/panel\//, minChunks: 1, root: 'panels' },
      ],
    })

    expect(result.errors).toEqual([])
    const panelAssets = jsAssets(result.assets, 'PANEL_BELOW_MINSIZE_')
    expect(panelAssets.length).toBeGreaterThan(0)
    expect(panelAssets.every(name => name.startsWith('panels/'))).toBe(true)
    const toolAssets = jsAssets(result.assets, 'TOOL_BELOW_MINSIZE_MARKER')
    expect(toolAssets.length).toBeGreaterThan(0)
    expect(toolAssets.every(name => /^tools-(?:a|b)\//.test(name))).toBe(true)
    expect(result.appJson.subPackages.some((item: any) => item.root === 'big')).toBe(false)
  }, 60000)

  test('routes below-minSize direct dynamic source entry to fallback while splitting its regular-rule dependency', async () => {
    const panelPayload = 'PANEL_SOURCE_BELOW_MINSIZE_' + 'p'.repeat(3000)
    const result = await compileInlineScenario({
      mode: 'production',
      files: {
        'src/pages/page1/index.js': "globalThis.load = () => import('../../panel.js').then(m => m.default)",
        'src/pages/page2/index.js': "globalThis.load = () => import('../../panel.js').then(m => m.default)",
        'src/panel.js': `import tool from './tool.js'; export default tool + ${JSON.stringify(panelPayload)};`,
        'src/tool.js': "export default 'TOOL_SOURCE_BELOW_MINSIZE_MARKER';",
      },
      entries: { 'pages/page1/index': 'pages/page1/index.js', 'pages/page2/index': 'pages/page2/index.js' },
      appConfig: {
        pages: [],
        subPackages: [
          { root: 'pages/page1', pages: ['index'] },
          { root: 'pages/page2', pages: ['index'] },
        ],
      },
      ruleInputs: [
        { test: /^src\/tool\.js$/, root: 'tools', maxSize: 1000 },
        { test: /^src\/panel\.js$/, minChunks: 2, minSize: 6000, root: 'big' },
        { test: /^src\/panel\.js$/, minChunks: 1, root: 'panels' },
      ],
    })

    expect(result.errors).toEqual([])
    const panelAssets = jsAssets(result.assets, 'PANEL_SOURCE_BELOW_MINSIZE_')
    expect(panelAssets.length).toBeGreaterThan(0)
    expect(panelAssets.every(name => name.startsWith('panels/'))).toBe(true)
    const toolAssets = jsAssets(result.assets, 'TOOL_SOURCE_BELOW_MINSIZE_MARKER')
    expect(toolAssets.length).toBeGreaterThan(0)
    expect(toolAssets.every(name => name.startsWith('tools/'))).toBe(true)
    expect(result.appJson.subPackages.some((item: any) => item.root === 'big')).toBe(false)
  }, 60000)

  test('rejects an async subpackage root overlapping a main component entry', async () => {
    const result = await compileInlineScenario({
      files: {
        'src/widgets/cart/card.js': "export function load () { return import('../../panel') }",
        'src/panel.js': "export const PANEL = 'PANEL_COMPONENT_OVERLAP_MARK'",
      },
      entries: { 'widgets/cart/card': 'widgets/cart/card.js' },
      appConfig: {
        pages: [],
        components: ['widgets/cart/card'],
      },
      ruleInputs: [{ test: /^src\/panel\.js$/, root: 'widgets' }],
    })

    expect(result.errors.length).toBeGreaterThan(0)
    expect(result.errors.join('\n')).toMatch(/主包组件.*widgets\/cart\/card|widgets.*widgets\/cart\/card/)
    expect(result.assets['widgets/index.js']).toBeUndefined()
  }, 60000)

  test('placeholder entry only requires non-initial chunks belonging to the async root', () => {
    const plugin = new AsyncSubPackagePlugin({ appConfig: { pages: [], components: [] }, options: { fileType: {} } } as any)
    plugin.updateAsyncRules(normalizeAsyncSubPackageRules([{ test: 'panel', root: 'widgets' }]))
    ;(plugin as any).usedAsyncRoots = new Set(['widgets'])
    const { RawSource } = webpack.sources
    const compilation = {
      assets: {
        'widgets/async-1006.js': new RawSource('async'),
        'widgets/cart/card.js': new RawSource('sync component'),
      } as Record<string, any>,
      chunks: [
        { name: 'widgets/async-1006', files: ['widgets/async-1006.js'], canBeInitial: () => false, hasRuntime: () => false },
        { name: 'widgets/cart/card', files: ['widgets/cart/card.js'], canBeInitial: () => true, hasRuntime: () => false },
      ],
      errors: [] as Error[],
    }
    ;(plugin as any).createAsyncRootEntries(compilation, RawSource)
    expect(compilation.errors).toEqual([])
    expect(compilation.assets['widgets/index.js'].source()).toBe("require('./async-1006.js')")
  })

  test('validates legacy async root map against host artifact directory', () => {
    const appPath = path.resolve('/virtual-taro-host')
    const plugin = new AsyncSubPackagePlugin({
      options: {
        combination: {
          appPath,
          outputRoot: 'dist/cart',
          outputDir: path.join(appPath, 'dist/cart'),
          config: {},
        },
        fileType: {},
      },
    } as any)
    expect(() => plugin.updateAsyncRootMap(new Map([['src/a', '../cart-async']]))).not.toThrow()
    expect(() => plugin.updateAsyncRootMap(new Map([['src/a', '../../outside']]))).toThrow(/超出宿主制品目录/)
  })

  test.each([
    { name: 'sibling', outputRoot: 'dist/cart', root: '../cart-async' },
    { name: 'cross-level', outputRoot: 'dist/pages/cart', root: '../../subpackages/order/cart-async' },
  ])('allows $name async root within host artifact directory', async ({ outputRoot, root }) => {
    const result = await compileInlineScenario({
      files: {
        'src/pages/home/index.js': "export function load () { return import('../../components/panel') }",
        'src/components/panel.js': "export const PANEL = 'ARTIFACT_BOUNDS_MARK'",
      },
      entries: { 'pages/home/index': 'pages/home/index.js' },
      appConfig: { pages: ['pages/home/index'] },
      ruleInputs: [{ test: /^src\/components\/panel/, root }],
      outputRoot,
    })
    expect(result.errors).toEqual([])
    expect(result.assets[`${root}/index.js`]).toContain('require(')
  }, 60000)

  test.each([
    { name: 'too many parents', outputRoot: 'dist/cart', root: '../../outside/cart-async' },
    { name: 'default outputRoot', outputRoot: 'dist', root: '../outside/cart-async' },
  ])('rejects $name async root outside host artifact directory', async ({ outputRoot, root }) => {
    let error: unknown
    try {
      await compileInlineScenario({
        files: {
          'src/pages/home/index.js': "export function load () { return import('../../components/panel') }",
          'src/components/panel.js': "export const PANEL = 'ARTIFACT_BOUNDS_MARK'",
        },
        entries: { 'pages/home/index': 'pages/home/index.js' },
        appConfig: { pages: ['pages/home/index'] },
        ruleInputs: [{ test: /^src\/components\/panel/, root }],
        outputRoot,
      })
    } catch (caught) {
      error = caught
    }
    expect(String(error)).toMatch(/超出宿主制品目录/)
  }, 60000)
})
