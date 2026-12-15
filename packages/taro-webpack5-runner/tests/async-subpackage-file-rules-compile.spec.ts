import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { afterAll, describe, expect, test, vi } from 'vitest'

import AsyncSubPackagePlugin from '../src/plugins/AsyncSubPackagePlugin'
import BuildNativePlugin from '../src/plugins/BuildNativePlugin'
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
    const { assets, errors, warnings } = await compileCrossAsync([
      { test: /^src\/pages\/page1\//, root: 'async1' },
      { test: /^src\/pages\/page2\//, root: 'async2' },
      { minChunks: 2, minSize: 1024 * 1024, root: 'async-shared' },
    ])
    expect(errors).toEqual([])
    expect(warnings).toEqual([])
    // 未达 minSize 阈值，不生成 async-shared，模块各自保留在 async1 / async2
    expect(assets['async-shared/index.js']).toBeUndefined()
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
    expect(jsAssets(res1B.assets, 'REGULAR_A1_MARK').every(name => name.startsWith('async1/'))).toBe(true)
    expect(jsAssets(res1B.assets, 'REGULAR_A2_MARK').every(name => name.startsWith('async2/'))).toBe(true)
    expect(jsAssets(res1B.assets, 'UNKNOWN_SHARED_MARK').every(name => name.startsWith('async-shared/'))).toBe(true)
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
})


