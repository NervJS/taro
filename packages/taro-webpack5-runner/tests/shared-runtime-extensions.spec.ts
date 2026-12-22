import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'

import { fs } from '@tarojs/helper'
import * as miniConfig from '@tarojs/runner-utils/bundler/config/MiniCombination'
import { transformSync } from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'
import webpack from 'webpack'

import { buildSharedRuntime, shouldEmitAsyncProvider } from '../src/shared-runtime/build-shared-runtime'
import { SHARED_ASYNC_ROOT, SHARED_GLOBAL_ASYNC } from '../src/shared-runtime/constants'
import { MiniCombination } from '../src/webpack/MiniCombination'

vi.mock('../src/webpack/MiniBaseConfig', () => ({ MiniBaseConfig: class {} }))

const dirs: string[] = []
afterEach(() => {
  dirs.forEach(dir => fs.removeSync(dir))
  dirs.length = 0
})

describe('shared runtime extensions', () => {
  it.each([
    [false, false, 'main', 'babel'], [true, false, 'main', 'babel'],
    [false, true, 'main', 'babel'], [false, false, 'browser', 'babel'],
    [false, false, 'module', 'babel'], [true, false, 'exports', 'babel'],
    [false, false, 'main', 'esbuild'], [true, false, 'main', 'esbuild'],
  ])('shares extensions and guards cold interop (hoisted=%s, alias=%s, entry=%s, interop=%s)', async (hoisted, customAlias, entryField, interop) => {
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
      'react-reconciler': 'module.exports=function(){return "reconciler"};',
      scheduler: 'exports.unstable_now=function(){return 42};',
      'sync-extra-a': 'var r=require("@tarojs/runtime");r.hooks.extraLoads=(r.hooks.extraLoads||0)+1;module.exports={runtime:r,react:require("react")};',
      'sync-extra-b': 'module.exports={runtime:require("@tarojs/runtime"),react:require("react")};',
      'async-extra': 'var state=new WeakMap();var extra={sync:require("sync-extra-a"),count:0,increment:function(){this.count++;return this.count},getPrivateCount:function(){return state.get(this)},default:function(){return 7}};state.set(extra,42);Object.defineProperty(extra,"readBinding",{value:require("async-extra-bind")});require("async-extra-bind").register(extra,42);module.exports=extra;',
      'async-extra-function': 'module.exports=function Extra(value){if(new.target)this.value=value;return value+1};',
      'async-extra-esm': 'Object.defineProperty(exports,"__esModule",{value:true});exports.default=function(value){return value+2};',
      'async-extra-esm-object': 'exports.__esModule=true;exports.default={value:4};',
      'async-extra-native-esm': 'export default {value:5};',
      'async-extra-cjs-static': 'exports.default=function(){return 7};',
      'async-extra-bind': 'var values=new WeakMap();function read(){return values.get(this)};read.register=function(object,value){values.set(object,value)};module.exports=read;',
    }
    if (interop === 'esbuild') {
      fixtures['async-extra-esm'] = transformSync('export default function(value){return value+2}', { format: 'cjs' }).code
      fixtures['async-extra-esm-object'] = transformSync('export default {value:4}', { format: 'cjs' }).code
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
          sharedRuntimeExtraPackages: ['async-extra', 'async-extra-function', 'async-extra-esm', 'async-extra-esm-object', 'async-extra-native-esm', 'async-extra-cjs-static', 'async-extra-bind'],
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
      import { unstable_now } from 'scheduler'
      import Reconciler from 'react-reconciler'
      const schedulerReference = require('scheduler')
      const reconcilerReference = require('react-reconciler')
      import { sync } from 'async-extra'
      import * as namespace from 'async-extra'
      import defaultObject from 'async-extra'
      import readBinding from 'async-extra-bind'
      import increment from 'async-extra-function'
      import esmIncrement from 'async-extra-esm'
      const cjsIncrement = require('async-extra-function')
      const cjsObject = require('async-extra')
      const cjsBinding = require('async-extra-bind')
      // Published dependencies may already contain Babel's CommonJS interop helper.
      const compiledDefault = interopRequireDefault(require('async-extra-esm'))
      const compiledObject = interopRequireDefault(require('async-extra-esm-object'))
      const compiledNative = interopRequireDefault(require('async-extra-native-esm'))
      const compiledCjs = interopRequireDefault(require('async-extra-cjs-static'))
      function interopRequireDefault(mod) { return mod && mod.__esModule ? mod : { default: mod } }
      globalThis.checkMixedMethods = () => {
        const listeners = new Set()
        listeners.add(namespace.increment)
        return { same: namespace.increment === cjsObject.increment, removed: listeners.delete(cjsObject.increment) }
      }
      globalThis.checkDefaultMethods = () => {
        const listeners = new Set([defaultObject.increment])
        return { same: defaultObject.increment === cjsObject.increment, removed: listeners.delete(cjsObject.increment) }
      }
      globalThis.checkCallableBinding = () => ({
        raw: readBinding.call(wx.__TARO_RT_ASYNC_V1__['async-extra']),
        managed: defaultObject.readBinding.call(defaultObject),
        call: readBinding.call(defaultObject), apply: readBinding.apply(defaultObject, []),
        bound: readBinding.bind(defaultObject)(), cjs: cjsBinding.call(defaultObject),
        nativeCall: Function.prototype.call.call(readBinding, defaultObject),
      })
      globalThis.readExtras = () => {
        namespace.count = 10
        const count = namespace.increment()
        namespace.temporary = true
        namespace.defined = 8
        delete namespace.temporary
        return ({
        schedulerNow: unstable_now(), schedulerRequiredNow: schedulerReference.unstable_now(),
        reconcilerValue: Reconciler(), reconcilerRequiredValue: reconcilerReference(),
        sync, namespaceSync: namespace.sync, keys: Object.keys(namespace),
        value: increment(1), esmValue: esmIncrement(1), cjsValue: cjsIncrement(1),
        constructed: new cjsIncrement(3).value,
        count, defaultObject, cjsDefault: cjsObject.default(),
        compiledValue: compiledDefault.default(1), compiledObject: compiledObject.default.value, compiledNative: compiledNative.default.value,
        compiledCjsDefault: compiledCjs.default.default(),
        privateCount: cjsObject.getPrivateCount(),
        stableMethod: cjsObject.getPrivateCount === cjsObject.getPrivateCount,
        explicitReceiver: cjsObject.increment.call({ count: 20 }),
        defined: defaultObject.defined, removed: defaultObject.temporary === undefined,
        hasSync: 'sync' in namespace,
      })
      }
    `)
    let externals: any[] = []
    // Capture the actual business external callback; skip unrelated chain assembly.
    const assembly = vi.spyOn(miniConfig, 'applyMiniCombinationProcess').mockImplementation((opts: any) => {
      opts.mergeChain({ merge: (config: any) => { externals = config.externals } }, {})
    })
    try {
      MiniCombination.prototype.process.call({ appPath } as any, {
        sharedRuntime: true,
        sharedRuntimeExtraPackages: ['async-extra', 'async-extra-function', 'async-extra-esm', 'async-extra-esm-object', 'async-extra-native-esm', 'async-extra-cjs-static', 'async-extra-bind'],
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
    if (interop === 'esbuild') {
      expect(shared.__asyncExternalEsModules['async-extra-esm']).toBeNull()
      expect(shared.__asyncExternalEsModules['async-extra-esm-object']).toBeNull()
      expect(() => execute(path.join(a, 'business-entry.js')))
        .toThrow(/async-extra-esm.*sharedRuntimeSyncExtraPackages/)
      expect(shared.__activateAsync()).toBe(true)
      execute(path.join(a, 'business-entry.js'))
    } else {
      execute(path.join(a, 'business-entry.js'))
      expect(shared.__activateAsync()).toBe(true)
    }
    const cold = context.readExtras()
    expect([cold.schedulerNow, cold.schedulerRequiredNow]).toEqual([42, 42])
    expect([cold.reconcilerValue, cold.reconcilerRequiredValue]).toEqual(['reconciler', 'reconciler'])
    expect(cold.sync).toBe(syncA)
    expect(cold.namespaceSync).toBe(syncA)
    expect(cold.keys).toEqual(['sync', 'count', 'increment', 'getPrivateCount', 'default', 'defined'])
    expect(cold.count).toBe(11)
    expect(context.checkCallableBinding()).toEqual({ raw: 42, managed: 42, call: 42, apply: 42, bound: 42, cjs: 42, nativeCall: 42 })
    expect(context.checkMixedMethods()).toEqual({ same: true, removed: true })
    expect(context.checkDefaultMethods()).toEqual({ same: true, removed: true })
    expect([cold.compiledValue, cold.compiledObject, cold.compiledNative, cold.compiledCjsDefault]).toEqual([3, 4, 5, 7])
    expect([cold.privateCount, cold.stableMethod, cold.explicitReceiver]).toEqual([42, true, 21])
    expect(shared['async-extra'].count).toBe(11)
    expect(cold.defaultObject).toBe(shared.__getAsyncExternal('async-extra', true).default)
    expect(typeof cold.defaultObject).toBe('object')
    expect(cold.defaultObject.sync).toBe(syncA)
    expect([cold.cjsDefault, cold.defined, cold.removed, cold.hasSync]).toEqual([7, 8, true, true])
    expect([cold.value, cold.esmValue, cold.cjsValue, cold.constructed]).toEqual([2, 3, 2, 3])
    const warmWx: any = {}
    const warm = vm.createContext({ wx: warmWx, Promise, console, require: { async: () => new Promise(() => {}) } })
    for (const file of ['taro-shared-sync.js', `${SHARED_ASYNC_ROOT}/async-provider.js`]) {
      vm.runInContext(fs.readFileSync(path.join(a, file), 'utf8'), warm)
    }
    expect(warmWx[SHARED_GLOBAL_ASYNC].__activateAsync()).toBe(true)
    vm.runInContext(fs.readFileSync(path.join(a, 'business-entry.js'), 'utf8'), warm)
    const hot = warm.readExtras()
    expect(warm.checkCallableBinding()).toEqual({ raw: 42, managed: 42, call: 42, apply: 42, bound: 42, cjs: 42, nativeCall: 42 })
    expect(warm.checkMixedMethods()).toEqual({ same: true, removed: true })
    expect(warm.checkDefaultMethods()).toEqual({ same: true, removed: true })
    expect([hot.schedulerNow, hot.schedulerRequiredNow]).toEqual([42, 42])
    expect([hot.reconcilerValue, hot.reconcilerRequiredValue]).toEqual(['reconciler', 'reconciler'])
    expect(hot.sync).toBe(warmWx[SHARED_GLOBAL_ASYNC]['async-extra'].sync)
    expect([hot.compiledValue, hot.compiledObject, hot.compiledNative, hot.compiledCjsDefault]).toEqual([3, 4, 5, 7])
    expect([hot.privateCount, hot.stableMethod, hot.explicitReceiver]).toEqual([42, true, 21])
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

  it.each(['cjs-wrapper', 'cjs-symlink', 'esm-alias', 'esbuild-alias'] as const)('handles cold Babel interop for builtin async React members (%s)', async (mode) => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-reconciler-cold-test-'))
    dirs.push(workspace)
    const appPath = path.join(workspace, 'apps/business')
    fs.ensureDirSync(appPath)
    fs.writeFileSync(path.join(appPath, 'babel.config.js'), 'module.exports = {}')
    const nodeModules = path.join(appPath, 'node_modules')
    const fixtures: Record<string, string> = {
      '@tarojs/shared': 'module.exports={hooks:{count:0,isExist:function(){return false}}};',
      '@tarojs/runtime': 'var s=require("@tarojs/shared");module.exports={Current:{},hooks:s.hooks};',
      '@tarojs/plugin-platform-weapp/dist/runtime': 'module.exports={};',
      react: 'module.exports={Component:function(){}};',
      'react/jsx-runtime': 'module.exports={jsx:function(){}};',
      'react/jsx-dev-runtime': 'module.exports={jsxDEV:function(){}};',
      '@tarojs/react': 'module.exports={};',
      '@tarojs/plugin-framework-react/dist/runtime': 'module.exports={createReactApp:function(){return {}}};',
      '@tarojs/taro': 'module.exports={showToast:function(){},initPxTransform:function(){}};',
      'react-reconciler': 'if(process.env.NODE_ENV==="production"){module.exports=require("./cjs/prod.js");}else{module.exports=require("./cjs/dev.js");}',
      'react-reconciler/cjs/prod': 'module.exports=function(){return {createContainer:function(){return "cjs-container"}}};',
      'react-reconciler/cjs/dev': 'module.exports=function(){return {createContainer:function(){return "dev-container"}}};',
      'aliased-reconciler': 'export default function(){return {createContainer:function(){return "esm-container"}}};',
      'esbuild-reconciler': transformSync('export default function(){return {createContainer:function(){return "esbuild-container"}}}', { format: 'cjs' }).code,
      scheduler: 'if(process.env.NODE_ENV==="production"){module.exports=require("./cjs/prod.js");}else{module.exports=require("./cjs/dev.js");}',
      'scheduler/cjs/prod': 'exports.unstable_now=function(){return 42};',
      'scheduler/cjs/dev': 'exports.unstable_now=function(){return 24};',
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
    if (mode === 'cjs-symlink') {
      const reconcilerDir = path.join(nodeModules, 'react-reconciler')
      const storeDir = path.join(workspace, '.store/react-reconciler')
      fs.moveSync(reconcilerDir, storeDir)
      fs.symlinkSync(storeDir, reconcilerDir, 'dir')
    }

    const outputDir = path.join(appPath, 'dist')
    await buildSharedRuntime({
      appPath,
      outputDir,
      config: {
        sharedRuntimeWebpackChain (chain: any) {
          chain.optimization.minimize(false)
          if (mode === 'esm-alias') {
            chain.resolve.alias.set('react-reconciler', path.join(nodeModules, 'aliased-reconciler'))
          } else if (mode === 'esbuild-alias') {
            chain.resolve.alias.set('react-reconciler', path.join(nodeModules, 'esbuild-reconciler'))
          }
        },
      },
    } as any)

    const businessEntry = path.join(appPath, 'business.js')
    fs.writeFileSync(businessEntry, `
      function interopRequireDefault(mod) { return mod && mod.__esModule ? mod : { default: mod } }
      const reconciler = interopRequireDefault(require('react-reconciler'))
      const scheduler = interopRequireDefault(require('scheduler'))
      globalThis.registered = true
      globalThis.invokeAfterActivation = () => ({
        container: reconciler.default({}).createContainer(),
        now: scheduler.default.unstable_now(),
      })
    `)
    let externals: any[] = []
    const assembly = vi.spyOn(miniConfig, 'applyMiniCombinationProcess').mockImplementation((opts: any) => {
      opts.mergeChain({ merge: (config: any) => { externals = config.externals } }, {})
    })
    try {
      MiniCombination.prototype.process.call({ appPath } as any, { sharedRuntime: true })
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
        output: { path: outputDir, filename: 'business-entry.js' },
      })
      compiler.run((error, stats) => {
        const failure = error || (stats?.hasErrors() ? new Error(stats.toString({ all: false, errors: true })) : null)
        compiler.close(closeError => failure || closeError ? reject(failure || closeError) : resolve())
      })
    })

    const wx: any = {}
    const context = vm.createContext({ wx, Promise, console, require: { async: () => new Promise(() => {}) } })
    const execute = (file: string) => vm.runInContext(fs.readFileSync(file, 'utf8'), context)
    execute(path.join(outputDir, 'taro-shared-sync.js'))
    const shared = wx[SHARED_GLOBAL_ASYNC]
    if (mode === 'esbuild-alias') {
      expect(shared.__asyncExternalEsModules['react-reconciler']).toBeNull()
      expect(() => execute(path.join(outputDir, 'business-entry.js')))
        .toThrow(/react-reconciler.*sharedRuntimeSyncExtraPackages/)
      execute(path.join(outputDir, SHARED_ASYNC_ROOT, 'async-provider.js'))
      expect(shared.__activateAsync()).toBe(true)
      execute(path.join(outputDir, 'business-entry.js'))
      expect(context.registered).toBe(true)
      expect(context.invokeAfterActivation()).toEqual({ container: 'esbuild-container', now: 42 })
    } else {
      expect(shared.__asyncExternalEsModules['react-reconciler']).toBe(mode === 'esm-alias')
      execute(path.join(outputDir, 'business-entry.js'))
      expect(context.registered).toBe(true)
      execute(path.join(outputDir, SHARED_ASYNC_ROOT, 'async-provider.js'))
      expect(shared.__activateAsync()).toBe(true)
      expect(context.invokeAfterActivation()).toEqual({
        container: mode === 'esm-alias' ? 'esm-container' : 'cjs-container',
        now: 42,
      })
    }
  }, 30000)

  it('reuses sync extension singleton across business packages when a second package depends on it', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-sync-extra-singleton-test-'))
    dirs.push(workspace)
    const appPath = path.join(workspace, 'apps/business')
    fs.ensureDirSync(appPath)
    fs.writeFileSync(path.join(appPath, 'babel.config.js'), 'module.exports = {}')
    const nodeModules = path.join(appPath, 'node_modules')
    const fixtures: Record<string, string> = {
      '@tarojs/shared': 'module.exports={hooks:{count:0,isExist:function(){return false}}};',
      '@tarojs/runtime': 'var s=require("@tarojs/shared");module.exports={Current:{},hooks:s.hooks};',
      '@tarojs/plugin-platform-weapp/dist/runtime': 'module.exports={};',
      react: 'module.exports={Component:function(){}};',
      'react/jsx-runtime': 'module.exports={jsx:function(){}};',
      'react/jsx-dev-runtime': 'module.exports={jsxDEV:function(){}};',
      '@tarojs/react': 'module.exports={};',
      '@tarojs/plugin-framework-react/dist/runtime': 'module.exports={createReactApp:function(){return {}}};',
      '@tarojs/taro': 'module.exports={showToast:function(){},initPxTransform:function(){}};',
      'react-reconciler': 'module.exports=function(){return "reconciler"};',
      scheduler: 'exports.unstable_now=function(){return 42};',
      'sync-extra-a': 'var r=require("@tarojs/runtime");r.hooks.extraLoads=(r.hooks.extraLoads||0)+1;module.exports={id:"a",loads:r.hooks.extraLoads};',
      'sync-extra-b': 'module.exports={extraA:require("sync-extra-a")};',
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

    const build = async (name: string, syncExtras: string[]) => {
      const outputDir = path.join(appPath, name)
      await buildSharedRuntime({
        appPath,
        outputDir,
        config: {
          sharedRuntimeSyncExtraPackages: syncExtras,
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
          },
        },
      } as any)
      return outputDir
    }

    const distA = await build('dist-a', ['sync-extra-a'])
    const distB = await build('dist-b', ['sync-extra-a', 'sync-extra-b'])

    const wx: any = {}
    const context = vm.createContext({ wx, Promise, console, require: { async: () => new Promise(() => {}) } })
    const execute = (file: string) => vm.runInContext(fs.readFileSync(file, 'utf8'), context)
    execute(path.join(distA, 'taro-shared-sync.js'))
    const shared = wx[SHARED_GLOBAL_ASYNC]
    const firstSyncA = shared['sync-extra-a']
    execute(path.join(distB, 'taro-shared-sync.js'))

    expect(shared['sync-extra-a']).toBe(firstSyncA)
    expect(shared['sync-extra-b'].extraA).toBe(firstSyncA)
    expect(shared['@tarojs/runtime'].hooks.extraLoads).toBe(1)
  }, 30000)

  it('reuses the first package React instance in second package sync extras when react$ exact alias is configured', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-react-exact-alias-test-'))
    dirs.push(workspace)
    const appPath = path.join(workspace, 'apps/business')
    fs.ensureDirSync(appPath)
    fs.writeFileSync(path.join(appPath, 'babel.config.js'), 'module.exports = {}')
    const nodeModules = path.join(appPath, 'node_modules')
    const fixtures: Record<string, string> = {
      '@tarojs/shared': 'module.exports={hooks:{count:0,isExist:function(){return false}}};',
      '@tarojs/runtime': 'var s=require("@tarojs/shared");module.exports={Current:{},hooks:s.hooks};',
      '@tarojs/plugin-platform-weapp/dist/runtime': 'module.exports={};',
      react: 'module.exports={Component:function(){}};',
      'aliased-react': 'module.exports={Component:function(){},aliased:true};',
      'react/jsx-runtime': 'module.exports={jsx:function(){}};',
      'react/jsx-dev-runtime': 'module.exports={jsxDEV:function(){}};',
      '@tarojs/react': 'module.exports={};',
      '@tarojs/plugin-framework-react/dist/runtime': 'module.exports={createReactApp:function(){return {}}};',
      '@tarojs/taro': 'module.exports={showToast:function(){},initPxTransform:function(){}};',
      'react-reconciler': 'module.exports=function(){return "reconciler"};',
      scheduler: 'exports.unstable_now=function(){return 42};',
      'sync-extra-a': 'module.exports={react:require("react")};',
      'sync-extra-b': 'module.exports={react:require("react")};',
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

    const build = async (name: string, syncExtras: string[]) => {
      const outputDir = path.join(appPath, name)
      await buildSharedRuntime({
        appPath,
        outputDir,
        config: {
          sharedRuntimeSyncExtraPackages: syncExtras,
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
            chain.resolve.alias.set('react$', path.join(nodeModules, 'aliased-react'))
          },
        },
      } as any)
      return outputDir
    }

    const distA = await build('dist-a', ['sync-extra-a'])
    const distB = await build('dist-b', ['sync-extra-a', 'sync-extra-b'])

    const wx: any = {}
    const context = vm.createContext({ wx, Promise, console, require: { async: () => new Promise(() => {}) } })
    const execute = (file: string) => vm.runInContext(fs.readFileSync(file, 'utf8'), context)
    execute(path.join(distA, 'taro-shared-sync.js'))
    const shared = wx[SHARED_GLOBAL_ASYNC]
    const firstReact = shared.react
    execute(path.join(distB, 'taro-shared-sync.js'))

    expect(firstReact.aliased).toBe(true)
    expect(shared['sync-extra-a'].react).toBe(firstReact)
    expect(shared['sync-extra-b'].react).toBe(firstReact)
  }, 30000)

  it('preserves CommonJS circular dependencies between sync extensions while keeping cross-package singletons', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-sync-extra-circular-test-'))
    dirs.push(workspace)
    const appPath = path.join(workspace, 'apps/business')
    fs.ensureDirSync(appPath)
    fs.writeFileSync(path.join(appPath, 'babel.config.js'), 'module.exports = {}')
    const nodeModules = path.join(appPath, 'node_modules')
    const fixtures: Record<string, string> = {
      '@tarojs/shared': 'module.exports={hooks:{count:0,isExist:function(){return false}}};',
      '@tarojs/runtime': 'var s=require("@tarojs/shared");module.exports={Current:{},hooks:s.hooks};',
      '@tarojs/plugin-platform-weapp/dist/runtime': 'module.exports={};',
      react: 'module.exports={Component:function(){}};',
      'react/jsx-runtime': 'module.exports={jsx:function(){}};',
      'react/jsx-dev-runtime': 'module.exports={jsxDEV:function(){}};',
      '@tarojs/react': 'module.exports={};',
      '@tarojs/plugin-framework-react/dist/runtime': 'module.exports={createReactApp:function(){return {}}};',
      '@tarojs/taro': 'module.exports={showToast:function(){},initPxTransform:function(){}};',
      'react-reconciler': 'module.exports=function(){return "reconciler"};',
      scheduler: 'exports.unstable_now=function(){return 42};',
      'sync-extra-a': 'var r=require("@tarojs/runtime");r.hooks.extraLoads=(r.hooks.extraLoads||0)+1;exports.id="a";exports.b=require("sync-extra-b");exports.after="done";',
      'sync-extra-b': 'var a=require("sync-extra-a");exports.a=a;exports.readAId=function(){return a.id};exports.readAfter=function(){return a.after};',
      'sync-extra-c': 'module.exports={a:require("sync-extra-a"),b:require("sync-extra-b")};',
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

    const build = async (name: string, syncExtras: string[]) => {
      const outputDir = path.join(appPath, name)
      await buildSharedRuntime({
        appPath,
        outputDir,
        config: {
          sharedRuntimeSyncExtraPackages: syncExtras,
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
          },
        },
      } as any)
      return outputDir
    }

    const distA = await build('dist-a', ['sync-extra-a', 'sync-extra-b'])
    const distB = await build('dist-b', ['sync-extra-a', 'sync-extra-b', 'sync-extra-c'])

    const wx: any = {}
    const context = vm.createContext({ wx, Promise, console, require: { async: () => new Promise(() => {}) } })
    const execute = (file: string) => vm.runInContext(fs.readFileSync(file, 'utf8'), context)
    execute(path.join(distA, 'taro-shared-sync.js'))
    const shared = wx[SHARED_GLOBAL_ASYNC]
    const firstA = shared['sync-extra-a']
    const firstB = shared['sync-extra-b']

    expect(firstB.a).toBe(firstA)
    expect(firstB.readAId()).toBe('a')
    expect(firstB.readAfter()).toBe('done')
    expect(firstA.b).toBe(firstB)

    execute(path.join(distB, 'taro-shared-sync.js'))
    expect(shared['sync-extra-c'].a).toBe(firstA)
    expect(shared['sync-extra-c'].b).toBe(firstB)
    expect(shared['@tarojs/runtime'].hooks.extraLoads).toBe(1)
  }, 30000)

  it('resolves shouldEmitAsyncProvider defaults and explicit overrides', () => {
    expect(shouldEmitAsyncProvider({})).toBe(true)
    expect(shouldEmitAsyncProvider({ sharedRuntimeAsyncRequest: '' })).toBe(true)
    expect(shouldEmitAsyncProvider({ sharedRuntimeAsyncRequest: '../shared-async-v1/index' })).toBe(false)
    expect(shouldEmitAsyncProvider({ sharedRuntimeAsyncRequest: '../shared-async-v1/index', sharedRuntimeEmitAsyncProvider: true })).toBe(true)
    expect(shouldEmitAsyncProvider({ sharedRuntimeEmitAsyncProvider: false })).toBe(false)
  })

  it('skips emitting shared-async-v1 and app.json registration by default when sharedRuntimeAsyncRequest is set', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-emit-async-provider-test-'))
    dirs.push(workspace)
    const appPath = path.join(workspace, 'apps/business')
    fs.ensureDirSync(appPath)
    fs.writeFileSync(path.join(appPath, 'babel.config.js'), 'module.exports = {}')
    const nodeModules = path.join(appPath, 'node_modules')
    const fixtures: Record<string, string> = {
      '@tarojs/shared': 'module.exports={hooks:{count:0,isExist:function(){return false}}};',
      '@tarojs/runtime': 'var s=require("@tarojs/shared");module.exports={Current:{},hooks:s.hooks};',
      '@tarojs/plugin-platform-weapp/dist/runtime': 'module.exports={};',
      react: 'module.exports={Component:function(){}};',
      'react/jsx-runtime': 'module.exports={jsx:function(){}};',
      'react/jsx-dev-runtime': 'module.exports={jsxDEV:function(){}};',
      '@tarojs/react': 'module.exports={};',
      '@tarojs/plugin-framework-react/dist/runtime': 'module.exports={createReactApp:function(){return {}}};',
      '@tarojs/taro': 'module.exports={showToast:function(){},initPxTransform:function(){}};',
      'react-reconciler': 'module.exports=function(){return "reconciler"};',
      scheduler: 'exports.unstable_now=function(){return 42};',
      'async-extra-esm': 'export default { value: 9 };',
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

    const consumerDist = path.join(appPath, 'dist-consumer')
    const initialAppJson = { pages: ['pages/index/index'] }
    fs.outputJSONSync(path.join(consumerDist, 'app.json'), initialAppJson)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime({
        appPath,
        outputDir: consumerDist,
        config: {
          sharedRuntimeAsyncRequest: '../shared-taro-v1/index',
          sharedRuntimeExtraPackages: ['async-extra-esm'],
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
          },
        },
      } as any)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('sharedRuntimeEmitAsyncProvider: true'))
    } finally {
      warnSpy.mockRestore()
    }

    const syncCode = fs.readFileSync(path.join(consumerDist, 'taro-shared-sync.js'), 'utf8')
    expect(syncCode).toContain('require.async("../shared-taro-v1/index")')
    expect(syncCode).toContain('"async-extra-esm"')
    expect(fs.existsSync(path.join(consumerDist, SHARED_ASYNC_ROOT))).toBe(false)
    expect(fs.readJSONSync(path.join(consumerDist, 'app.json'))).toEqual(initialAppJson)

    const providerDist = path.join(appPath, 'dist-provider')
    const appJsonWithUserRules = {
      pages: ['pages/index/index'],
      subPackages: [{ root: 'sub-user', pages: ['index'] }],
      preloadRule: {
        'pages/index/index': { packages: ['sub-user'], network: 'all' },
      },
    }
    fs.outputJSONSync(path.join(providerDist, 'app.json'), appJsonWithUserRules)
    const providerAsyncDir = path.join(providerDist, SHARED_ASYNC_ROOT)
    await buildSharedRuntime({
      appPath,
      outputDir: providerDist,
      config: {
        sharedRuntimeAsyncRequest: '../shared-taro-v1/index',
        sharedRuntimeEmitAsyncProvider: true,
        sharedRuntimeExtraPackages: ['async-extra-esm'],
        sharedRuntimeWebpackChain (chain: any) {
          chain.optimization.minimize(false)
        },
      },
    } as any)

    expect(fs.existsSync(path.join(providerAsyncDir, 'async-provider.js'))).toBe(true)
    expect(fs.existsSync(path.join(providerAsyncDir, 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(providerAsyncDir, 'index.wxml'))).toBe(false)
    expect(fs.existsSync(path.join(providerAsyncDir, 'index.json'))).toBe(false)
    expect(fs.readFileSync(path.join(providerAsyncDir, 'placeholder.js'), 'utf8')).toBe("Page({ onLoad: function () { require('./index.js') } })\n")
    expect(fs.readFileSync(path.join(providerAsyncDir, 'placeholder.wxml'), 'utf8')).toBe('<view/>\n')
    expect(fs.readFileSync(path.join(providerAsyncDir, 'placeholder.json'), 'utf8')).toBe('{}\n')
    expect(fs.existsSync(path.join(providerAsyncDir, 'runtime-manifest.json'))).toBe(true)
    const providerAppJson = fs.readJSONSync(path.join(providerDist, 'app.json'))
    expect(providerAppJson.subPackages).toContainEqual({ root: SHARED_ASYNC_ROOT, pages: ['placeholder'], independent: false })
    expect(providerAppJson.preloadRule?.[`${SHARED_ASYNC_ROOT}/placeholder`]).toBeUndefined()

    // 模拟 clean: false / watch 下切回不产出异步核：自动清理旧框架产物与 app.json 注册，保留业务配置。
    await buildSharedRuntime({
      appPath,
      outputDir: providerDist,
      config: {
        sharedRuntimeAsyncRequest: '../shared-taro-v1/index',
        sharedRuntimeEmitAsyncProvider: false,
        sharedRuntimeExtraPackages: ['async-extra-esm'],
        sharedRuntimeWebpackChain (chain: any) {
          chain.optimization.minimize(false)
        },
      },
    } as any)
    expect(fs.existsSync(path.join(providerDist, SHARED_ASYNC_ROOT))).toBe(false)
    expect(fs.readJSONSync(path.join(providerDist, 'app.json'))).toEqual(appJsonWithUserRules)

    // 小写 subpackages 下的 sharedRuntimeEmitAsyncProvider: true -> false 自动清理验证
    const lowerSubPkgDist = path.join(appPath, 'dist-lower-subpackages')
    const lowerAppJson = {
      pages: ['pages/index/index'],
      subpackages: [{ root: 'sub-user', pages: ['index'] }],
      preloadRule: {
        'pages/index/index': { packages: ['sub-user'], network: 'all' },
      },
    }
    fs.outputJSONSync(path.join(lowerSubPkgDist, 'app.json'), lowerAppJson)
    await buildSharedRuntime({
      appPath,
      outputDir: lowerSubPkgDist,
      config: {
        sharedRuntimeEmitAsyncProvider: true,
        sharedRuntimeWebpackChain (chain: any) {
          chain.optimization.minimize(false)
        },
      },
    } as any)
    const lowerProviderAppJson = fs.readJSONSync(path.join(lowerSubPkgDist, 'app.json'))
    expect(lowerProviderAppJson.subpackages).toContainEqual({ root: SHARED_ASYNC_ROOT, pages: ['placeholder'], independent: false })
    expect(lowerProviderAppJson.subPackages).toBeUndefined()
    expect(lowerProviderAppJson.preloadRule?.[`${SHARED_ASYNC_ROOT}/placeholder`]).toBeUndefined()
    await buildSharedRuntime({
      appPath,
      outputDir: lowerSubPkgDist,
      config: {
        sharedRuntimeAsyncRequest: '../shared-taro-v1/index',
        sharedRuntimeEmitAsyncProvider: false,
        sharedRuntimeWebpackChain (chain: any) {
          chain.optimization.minimize(false)
        },
      },
    } as any)
    expect(fs.existsSync(path.join(lowerSubPkgDist, SHARED_ASYNC_ROOT))).toBe(false)
    expect(fs.readJSONSync(path.join(lowerSubPkgDist, 'app.json'))).toEqual(lowerAppJson)

    // 1) 外部/宿主 provider 即使携带相同的 generatedBy 标记和 index.js 内容（如由另一项目构建并复制而来），也不得误删目录或改写 app.json，并输出告警。
    const hostProviderDir = path.join(consumerDist, SHARED_ASYNC_ROOT)
    const hostAppJson = {
      pages: ['pages/index/index'],
      subPackages: [{ root: SHARED_ASYNC_ROOT, pages: ['placeholder'], independent: false }],
      preloadRule: {
        'pages/index/index': { packages: [SHARED_ASYNC_ROOT], network: 'all' },
      },
    }
    fs.outputFileSync(path.join(hostProviderDir, 'index.js'), "require('./async-provider.js');\n")
    fs.outputJSONSync(path.join(hostProviderDir, 'runtime-manifest.json'), {
      generatedBy: 'taro-shared-runtime',
      ownerId: 'other-project-hash',
      runtimeProtocolVersion: 1,
    })
    fs.outputJSONSync(path.join(consumerDist, 'app.json'), hostAppJson)
    const hostWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime({
        appPath,
        outputDir: consumerDist,
        config: {
          sharedRuntimeAsyncRequest: '../shared-taro-v1/index',
          sharedRuntimeEmitAsyncProvider: false,
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
          },
        },
      } as any)
      expect(hostWarnSpy).toHaveBeenCalledWith(expect.stringContaining('clean build'))
    } finally {
      hostWarnSpy.mockRestore()
    }
    expect(fs.existsSync(path.join(hostProviderDir, 'index.js'))).toBe(true)
    expect(fs.readJSONSync(path.join(consumerDist, 'app.json'))).toEqual(hostAppJson)

    // 2) 旧版（c44f76e7f7）无标记产物：不静默保留，也不贸然误删，输出明确告警提示 clean build。
    const legacyDist = path.join(appPath, 'dist-legacy')
    fs.outputFileSync(path.join(legacyDist, SHARED_ASYNC_ROOT, 'index.js'), "require('./async-provider.js');\n")
    fs.outputJSONSync(path.join(legacyDist, SHARED_ASYNC_ROOT, 'runtime-manifest.json'), {
      runtimeProtocolVersion: 1,
      subPackage: SHARED_ASYNC_ROOT,
    })
    fs.outputJSONSync(path.join(legacyDist, 'app.json'), hostAppJson)
    const legacyWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime({
        appPath,
        outputDir: legacyDist,
        config: {
          sharedRuntimeAsyncRequest: '../shared-taro-v1/index',
          sharedRuntimeEmitAsyncProvider: false,
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
          },
        },
      } as any)
      expect(legacyWarnSpy).toHaveBeenCalledWith(expect.stringContaining('clean build'))
    } finally {
      legacyWarnSpy.mockRestore()
    }
    expect(fs.existsSync(path.join(legacyDist, SHARED_ASYNC_ROOT, 'index.js'))).toBe(true)
    expect(fs.readJSONSync(path.join(legacyDist, 'app.json'))).toEqual(hostAppJson)

    // 3) 目录缺失但 app.json 为宿主手动注册（无当前项目归属标记）：不得误删 app.json，仅输出告警。
    const manualHostDist = path.join(appPath, 'dist-manual-host')
    const manualAppJson = {
      pages: ['pages/index/index'],
      subPackages: [
        { root: 'sub-user', pages: ['index'] },
        { root: SHARED_ASYNC_ROOT, pages: ['placeholder'], independent: false },
      ],
      preloadRule: {
        'pages/index/index': { packages: ['sub-user', SHARED_ASYNC_ROOT], network: 'all' },
      },
    }
    fs.outputJSONSync(path.join(manualHostDist, 'app.json'), manualAppJson)
    const manualWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime({
        appPath,
        outputDir: manualHostDist,
        config: {
          sharedRuntimeAsyncRequest: '../shared-taro-v1/index',
          sharedRuntimeEmitAsyncProvider: false,
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
          },
        },
      } as any)
      expect(manualWarnSpy).toHaveBeenCalledWith(expect.stringContaining('clean build'))
    } finally {
      manualWarnSpy.mockRestore()
    }
    expect(fs.readJSONSync(path.join(manualHostDist, 'app.json'))).toEqual(manualAppJson)

    // 4) 本项目曾产出过 provider（存在当前项目归属标记），之后目录被外部删除，关闭产出时仍清理残留 app.json 与归属标记。
    const ownedMissingDirDist = path.join(appPath, 'dist-owned-missing-dir')
    fs.outputJSONSync(path.join(ownedMissingDirDist, 'app.json'), appJsonWithUserRules)
    await buildSharedRuntime({
      appPath,
      outputDir: ownedMissingDirDist,
      config: {
        sharedRuntimeEmitAsyncProvider: true,
        sharedRuntimeWebpackChain (chain: any) {
          chain.optimization.minimize(false)
        },
      },
    } as any)
    fs.removeSync(path.join(ownedMissingDirDist, SHARED_ASYNC_ROOT))
    await buildSharedRuntime({
      appPath,
      outputDir: ownedMissingDirDist,
      config: {
        sharedRuntimeAsyncRequest: '../shared-taro-v1/index',
        sharedRuntimeEmitAsyncProvider: false,
        sharedRuntimeWebpackChain (chain: any) {
          chain.optimization.minimize(false)
        },
      },
    } as any)
    expect(fs.readJSONSync(path.join(ownedMissingDirDist, 'app.json'))).toEqual(appJsonWithUserRules)
    expect(fs.existsSync(path.join(ownedMissingDirDist, '.taro-shared-runtime-owner.json'))).toBe(false)

    // 5) 当前项目存在匹配的 owner marker，但 dist/shared-async-v1/ 已被替换为其他项目的 provider（manifest.ownerId 不匹配）：不得删除目录也不改写 app.json，并输出告警。
    const replacedDirDist = path.join(appPath, 'dist-replaced-dir')
    fs.outputJSONSync(path.join(replacedDirDist, 'app.json'), appJsonWithUserRules)
    await buildSharedRuntime({
      appPath,
      outputDir: replacedDirDist,
      config: {
        sharedRuntimeEmitAsyncProvider: true,
        sharedRuntimeWebpackChain (chain: any) {
          chain.optimization.minimize(false)
        },
      },
    } as any)
    const replacedAppJsonBefore = fs.readJSONSync(path.join(replacedDirDist, 'app.json'))
    const replacedManifestPath = path.join(replacedDirDist, SHARED_ASYNC_ROOT, 'runtime-manifest.json')
    fs.writeJSONSync(replacedManifestPath, {
      ...fs.readJSONSync(replacedManifestPath),
      ownerId: 'another-project-hash',
    })
    const replacedWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime({
        appPath,
        outputDir: replacedDirDist,
        config: {
          sharedRuntimeAsyncRequest: '../shared-taro-v1/index',
          sharedRuntimeEmitAsyncProvider: false,
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
          },
        },
      } as any)
      expect(replacedWarnSpy).toHaveBeenCalledWith(expect.stringContaining('非当前项目生成的异步核'))
    } finally {
      replacedWarnSpy.mockRestore()
    }
    expect(fs.existsSync(path.join(replacedDirDist, SHARED_ASYNC_ROOT, 'index.js'))).toBe(true)
    expect(fs.readJSONSync(path.join(replacedDirDist, 'app.json'))).toEqual(replacedAppJsonBefore)

    // 6) 目录缺失、无 owner marker，且 app.json 仅残留 preloadRule 中的 shared-async-v1：不修改 app.json，但仍输出 clean build 告警。
    const preloadOnlyDist = path.join(appPath, 'dist-preload-only')
    const preloadOnlyAppJson = {
      pages: ['pages/index/index'],
      preloadRule: {
        'pages/index/index': { packages: [SHARED_ASYNC_ROOT], network: 'all' },
      },
    }
    fs.outputJSONSync(path.join(preloadOnlyDist, 'app.json'), preloadOnlyAppJson)
    const preloadWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime({
        appPath,
        outputDir: preloadOnlyDist,
        config: {
          sharedRuntimeAsyncRequest: '../shared-taro-v1/index',
          sharedRuntimeEmitAsyncProvider: false,
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
          },
        },
      } as any)
      expect(preloadWarnSpy).toHaveBeenCalledWith(expect.stringContaining('clean build'))
    } finally {
      preloadWarnSpy.mockRestore()
    }
    expect(fs.readJSONSync(path.join(preloadOnlyDist, 'app.json'))).toEqual(preloadOnlyAppJson)
  }, 30000)
})
