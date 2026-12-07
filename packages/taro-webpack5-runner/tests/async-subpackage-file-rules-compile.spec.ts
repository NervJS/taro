import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { afterAll, describe, expect, test } from 'vitest'

import AsyncSubPackagePlugin from '../src/plugins/AsyncSubPackagePlugin'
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
