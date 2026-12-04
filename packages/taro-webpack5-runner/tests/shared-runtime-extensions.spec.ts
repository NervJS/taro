import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'

import { fs } from '@tarojs/helper'
import * as miniConfig from '@tarojs/runner-utils/bundler/config/MiniCombination'
import { afterEach, describe, expect, it, vi } from 'vitest'
import webpack from 'webpack'

import { buildSharedRuntime } from '../src/shared-runtime/build-shared-runtime'
import { SHARED_ASYNC_ROOT, SHARED_GLOBAL_ASYNC } from '../src/shared-runtime/constants'
import { MiniCombination } from '../src/webpack/MiniCombination'

vi.mock('../src/webpack/MiniBaseConfig', () => ({ MiniBaseConfig: class {} }))

const dirs: string[] = []
afterEach(() => {
  dirs.forEach(dir => fs.removeSync(dir))
  dirs.length = 0
})

describe('shared runtime extensions', () => {
  it.each([[false, false, 'main'], [true, false, 'main'], [false, true, 'main'], [false, false, 'browser'], [false, false, 'module'], [true, false, 'exports']])('shares sync extensions and core instances across packages (hoisted=%s, alias=%s, entry=%s)', async (hoisted, customAlias, entryField) => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-extra-test-'))
    dirs.push(workspace)
    const appPath = path.join(workspace, 'apps/business')
    fs.ensureDirSync(appPath)
    fs.writeFileSync(path.join(appPath, 'babel.config.js'), 'module.exports = {}')
    const nodeModules = path.join(hoisted ? workspace : appPath, 'node_modules')
    const fixtures: Record<string, string> = {
      '@tarojs/shared': 'module.exports={hooks:{count:0,isExist:function(){return false}}};',
      '@tarojs/runtime': 'var s=require("@tarojs/shared");module.exports={Current:{},hooks:s.hooks};',
      '@tarojs/plugin-platform-weapp/dist/runtime': 'var s=require("@tarojs/shared");s.hooks.count++;module.exports={};',
      react: 'module.exports={Component:function(){}};',
      'aliased-react': 'module.exports={Component:function(){},aliased:true};',
      'aliased-react/jsx-runtime': 'module.exports={jsx:function(){}};',
      'aliased-react/jsx-dev-runtime': 'module.exports={jsxDEV:function(){}};',
      'react/jsx-runtime': 'module.exports={jsx:function(){}};',
      'react/jsx-dev-runtime': 'module.exports={jsxDEV:function(){}};',
      '@tarojs/react': 'module.exports={};',
      '@tarojs/plugin-framework-react/dist/runtime': 'module.exports={createReactApp:function(){return {}}};',
      '@tarojs/taro': 'module.exports={showToast:function(){},initPxTransform:function(){}};',
      'react-reconciler': 'module.exports={};',
      scheduler: 'module.exports={};',
      'sync-extra-a': 'var r=require("@tarojs/runtime");r.hooks.extraLoads=(r.hooks.extraLoads||0)+1;module.exports={runtime:r,react:require("react")};',
      'sync-extra-b': 'module.exports={runtime:require("@tarojs/runtime"),react:require("react")};',
      'async-extra': 'module.exports={sync:require("sync-extra-a")};',
      'async-extra-function': 'module.exports=function Extra(value){if(new.target)this.value=value;return value+1};',
      'async-extra-esm': 'exports.__esModule=true;exports.default=function(value){return value+2};',
    }
    for (const [request, source] of Object.entries(fixtures)) {
      const parts = request.split('/')
      const count = request.startsWith('@') ? 2 : 1
      const packageName = parts.slice(0, count).join('/')
      const subpath = parts.slice(count).join('/')
      const packageDir = path.join(nodeModules, packageName)
      fs.outputJSONSync(path.join(packageDir, 'package.json'), { name: packageName, version: '1.0.0', main: 'index.js' })
      fs.outputFileSync(path.join(packageDir, subpath ? subpath + '.js' : 'index.js'), source)
    }
    const reactDir = path.join(nodeModules, 'react')
    if (entryField !== 'main') {
      const metadata = fs.readJSONSync(path.join(reactDir, 'package.json'))
      if (entryField === 'browser') metadata.browser = 'browser.js'
      else if (entryField === 'module') metadata.module = 'browser.js'
      else {
        metadata.exports = {
          '.': { browser: './browser.js', default: './index.js' },
          './jsx-runtime': './jsx-runtime.js',
          './jsx-dev-runtime': './jsx-dev-runtime.js',
        }
      }
      fs.writeJSONSync(path.join(reactDir, 'package.json'), metadata)
      fs.writeFileSync(path.join(reactDir, 'browser.js'), 'module.exports={Component:function(){},browserEntry:true};')
    }
    const tempEntries: string[] = []
    const build = async (name: string, syncExtras: string[]) => {
      const outputDir = path.join(appPath, name)
      await buildSharedRuntime({
        appPath,
        outputDir,
        config: {
          sharedRuntimeSyncExtraPackages: syncExtras,
          sharedRuntimeExtraPackages: ['async-extra', 'async-extra-function', 'async-extra-esm'],
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
            chain.devtool('source-map')
            if (customAlias) chain.resolve.alias.set('react', path.join(nodeModules, 'aliased-react'))
            tempEntries.push(...Object.values(chain.toConfig().entry).flat() as string[])
          },
        },
      } as any)
      return outputDir
    }
    const a = await build('dist-a', ['sync-extra-a'])
    const syncMap = fs.readJSONSync(path.join(a, 'taro-shared-sync.js.map'))
    const bridgeSources = syncMap.sources.map((source: string, index: number) => ({ source, content: syncMap.sourcesContent[index] }))
      .filter((item: any) => /core-\d+\.js/.test(item.source))
    expect(bridgeSources.length).toBeGreaterThan(0)
    expect.soft(bridgeSources.every((item: any) => !item.content.includes(workspace))).toBe(true)
    for (const mapFile of [path.join(a, 'taro-shared-sync.js.map'), path.join(a, SHARED_ASYNC_ROOT, 'async-provider.js.map')]) {
      const map = fs.readJSONSync(mapFile)
      const generated = map.sources.map((source: string, index: number) => ({ source, content: map.sourcesContent[index] }))
        .filter((item: any) => /(?:core-\d+|sync-entry|async-entry)\.js/.test(item.source))
      expect(generated.length).toBeGreaterThan(0)
      expect.soft(generated.every((item: any) => !/require\(["'](?:\/|[A-Za-z]:[\\/])/.test(item.content))).toBe(true)
    }
    const businessEntry = path.join(appPath, 'business.js')
    fs.writeFileSync(businessEntry, `
      import { sync } from 'async-extra'
      import * as namespace from 'async-extra'
      import increment from 'async-extra-function'
      import esmIncrement from 'async-extra-esm'
      const cjsIncrement = require('async-extra-function')
      globalThis.readExtras = () => ({
        sync, namespaceSync: namespace.sync, keys: Object.keys(namespace),
        value: increment(1), esmValue: esmIncrement(1), cjsValue: cjsIncrement(1),
        constructed: new cjsIncrement(3).value,
      })
    `)
    let externals: any[] = []
    // Capture the actual business external callback; skip unrelated chain assembly.
    const assembly = vi.spyOn(miniConfig, 'applyMiniCombinationProcess').mockImplementation((opts: any) => {
      opts.mergeChain({ merge: (config: any) => { externals = config.externals } }, {})
    })
    try {
      MiniCombination.prototype.process.call({ appPath } as any, {
        sharedRuntime: true,
        sharedRuntimeExtraPackages: ['async-extra', 'async-extra-function', 'async-extra-esm'],
        sharedRuntimeSyncExtraPackages: ['sync-extra-a'],
      })
    } finally {
      assembly.mockRestore()
    }
    await new Promise<void>((resolve, reject) => {
      const compiler = webpack({
        context: appPath,
        mode: 'development',
        devtool: false,
        entry: businessEntry,
        externals,
        output: { path: a, filename: 'business-entry.js' },
      })
      compiler.run((error, stats) => {
        const failure = error || (stats?.hasErrors() ? new Error(stats.toString({ all: false, errors: true })) : null)
        compiler.close(closeError => failure || closeError ? reject(failure || closeError) : resolve())
      })
    })
    const b = await build('dist-b', ['sync-extra-a', 'sync-extra-b'])
    const wx: any = {}
    const context = vm.createContext({ wx, Promise, console, require: { async: () => new Promise(() => {}) } })
    const execute = (file: string) => vm.runInContext(fs.readFileSync(file, 'utf8'), context)
    // Prewarming must not execute extras before the sync core exists.
    execute(path.join(a, SHARED_ASYNC_ROOT, 'async-provider.js'))
    expect(wx[SHARED_GLOBAL_ASYNC]['async-extra']).toBeUndefined()
    execute(path.join(a, 'taro-shared-sync.js'))
    const shared = wx[SHARED_GLOBAL_ASYNC]
    const firstRuntime = shared['@tarojs/runtime']
    const firstReact = shared.react
    if (entryField !== 'main') expect.soft(firstReact.browserEntry).toBe(true)
    const syncA = shared['sync-extra-a']
    execute(path.join(a, 'business-entry.js'))
    expect(shared.__activateAsync()).toBe(true)
    const cold = context.readExtras()
    expect(cold.sync).toBe(syncA)
    expect(cold.namespaceSync).toBe(syncA)
    expect(cold.keys).toEqual(['sync'])
    expect([cold.value, cold.esmValue, cold.cjsValue, cold.constructed]).toEqual([2, 3, 2, 3])
    const warmWx: any = {}
    const warm = vm.createContext({ wx: warmWx, Promise, console, require: { async: () => new Promise(() => {}) } })
    for (const file of ['taro-shared-sync.js', `${SHARED_ASYNC_ROOT}/async-provider.js`]) {
      vm.runInContext(fs.readFileSync(path.join(a, file), 'utf8'), warm)
    }
    expect(warmWx[SHARED_GLOBAL_ASYNC].__activateAsync()).toBe(true)
    vm.runInContext(fs.readFileSync(path.join(a, 'business-entry.js'), 'utf8'), warm)
    expect(warm.readExtras().sync).toBe(warmWx[SHARED_GLOBAL_ASYNC]['async-extra'].sync)
    expect.soft(shared['async-extra'].sync).toBe(syncA)
    execute(path.join(b, 'taro-shared-sync.js'))
    expect.soft(shared['sync-extra-b']?.runtime).toBe(firstRuntime)
    expect.soft(shared['sync-extra-b']?.react).toBe(firstReact)
    expect.soft(shared['sync-extra-a']).toBe(syncA)
    expect.soft(firstRuntime.hooks.count).toBe(1)
    expect.soft(firstRuntime.hooks.extraLoads).toBe(1)
    expect(tempEntries).toHaveLength(4)
    expect(tempEntries.every(file => !fs.existsSync(path.dirname(file)))).toBe(true)
  }, 30000)
})
