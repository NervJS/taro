import path from 'node:path'
import vm from 'node:vm'

import { META_TYPE } from '@tarojs/helper'
import AsyncSubPackagePlugin from '@tarojs/runner-utils/bundler/asyncSubPackagePlugin'
import { describe, expect, it } from 'vitest'
import webpack from 'webpack'

import BuildNativePlugin from '../src/plugins/BuildNativePlugin'
import TaroInjectSyncCorePlugin from '../src/plugins/TaroInjectSyncCorePlugin'
import { SHARED_GLOBAL_ASYNC, SHARED_SYNC_CORE_NAME } from '../src/shared-runtime/constants'
import { MiniCombination } from '../src/webpack/MiniCombination'
import { MiniWebpackPlugin } from '../src/webpack/MiniWebpackPlugin'

describe('AsyncSubPackagePlugin code-review 回归用例', () => {
  it('ensureChunkHandlers.sharedRuntime 将 provider 等待纳入 import() Promise 链并传递错误', async () => {
    const compilationTaps: any[] = []
    const fakeCompiler: any = {
      webpack,
      hooks: {
        compilation: {
          tap (_name: string, fn: any) {
            compilationTaps.push(fn)
          },
        },
      },
    }
    const plugin = new AsyncSubPackagePlugin({
      options: {
        sourceDir: '/project/src',
        combination: { config: { sharedRuntime: true, globalObject: 'wx' } },
      },
    } as any)
    plugin.updateAsyncRules([
      { index: 0, test: ['pages/sub1/Heavy'], roots: ['pages/heavy-async'], priority: 0 } as any,
    ])
    plugin.updateAsyncRuntimeRoots([{ sourceRoot: '', asyncRoot: 'pages/heavy-async' }])
    ;(plugin as any).setupAsyncChunkRuntime(fakeCompiler)

    const addedModules: any[] = []
    const requirementTaps = new Map<any, any>()
    const fakeCompilation: any = {
      compiler: { isChild: () => false },
      addRuntimeModule (_chunk: any, mod: any) {
        addedModules.push(mod)
      },
      hooks: {
        runtimeRequirementInTree: {
          for (req: any) {
            return {
              tap (_name: string, fn: any) {
                requirementTaps.set(req, fn)
              },
            }
          },
        },
      },
    }
    compilationTaps.forEach(fn => fn(fakeCompilation))
    requirementTaps.get(webpack.RuntimeGlobals.ensureChunkHandlers)({ id: 'runtime' })

    expect(addedModules).toHaveLength(1)
    const runtimeSource = addedModules[0].generate()

    // 1) pending 态：loadScript 立即完成，但 ensureChunkHandlers.sharedRuntime 必须卡住直到 settle
    const wxPending: Record<string, any> = {
      [SHARED_GLOBAL_ASYNC]: {
        __rtProviderState: 'pending',
        __rtProviderWaiters: [],
      },
    }
    const reqPending: any = {
      l: () => {},
      f: {},
      u: () => 'pages/heavy-async/chunk.js',
      p: '',
    }
    const ctx1 = vm.createContext({
      wx: wxPending,
      require: { async: () => Promise.resolve() },
      Promise,
      Error,
    })
    const code1 = runtimeSource
      .replace(/__webpack_require__\.l/g, '__req.l')
      .replace(/__webpack_require__\.f/g, '__req.f')
      .replace(/__webpack_require__\.u/g, '__req.u')
      .replace(/__webpack_require__\.p/g, '__req.p')
    ctx1.__req = reqPending
    vm.runInContext(code1, ctx1)

    const promises: Promise<any>[] = []
    reqPending.f.sharedRuntime('chunk-1', promises)
    expect(promises).toHaveLength(1)

    let settled = false
    promises[0].then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)

    wxPending[SHARED_GLOBAL_ASYNC].__rtProviderState = 'ready'
    wxPending[SHARED_GLOBAL_ASYNC].__rtProviderWaiters.pop().resolve()
    await promises[0]
    expect(settled).toBe(true)

    // 2) error 态：ensureChunkHandlers.sharedRuntime 拒绝 Promise
    wxPending[SHARED_GLOBAL_ASYNC].__rtProviderState = 'error'
    wxPending[SHARED_GLOBAL_ASYNC].__rtProviderError = new Error('provider failed')
    const errPromises: Promise<any>[] = []
    reqPending.f.sharedRuntime('chunk-2', errPromises)
    await expect(errPromises[0]).rejects.toThrow('provider failed')
  })

  it('resolveFileRuleByDependency 按 SCC 收敛私有循环依赖（与遍历顺序无关）并复用目标等价判断', () => {
    const sourceDir = '/project/src'
    const mkModule = (rel: string) => ({ resource: path.join(sourceDir, rel) })

    const entry = mkModule('pages/sub1/Entry.tsx')
    const entry2 = mkModule('pages/sub1/Entry2.tsx')
    const modA = mkModule('pages/sub1/cycleA.ts')
    const modB = mkModule('pages/sub1/cycleB.ts')
    const sharedHelper = mkModule('pages/sub1/sharedHelper.ts')

    // Entry -> modA <-> modB（无顺序依赖）
    // Entry 与 Entry2 为不同规则对象但目标（roots + maxSize）相同，共同依赖 sharedHelper
    const incoming = new Map<any, any[]>([
      [modA, [{ originModule: entry }, { originModule: modB }]],
      [modB, [{ originModule: modA }]],
      [sharedHelper, [{ originModule: entry }, { originModule: entry2 }]],
    ])
    const moduleGraph = {
      getIncomingConnections: (m: any) => incoming.get(m) || [],
    }

    const createPlugin = () => {
      const plugin = new AsyncSubPackagePlugin({
        options: { sourceDir, combination: { config: {} } },
      } as any)
      plugin.updateAsyncRules([
        { index: 0, test: ['pages/sub1/Entry.tsx'], roots: ['pages/async-a'], priority: 0 } as any,
        { index: 1, test: ['pages/sub1/Entry2.tsx'], roots: ['pages/async-a'], priority: 0 } as any,
      ])
      return plugin
    }

    const plugin1 = createPlugin()
    const ruleFromA = (plugin1 as any).resolveFileRuleByDependency(modA, moduleGraph)
    const ruleFromB = (plugin1 as any).resolveFileRuleByDependency(modB, moduleGraph)
    expect(ruleFromA?.roots).toEqual(['pages/async-a'])
    expect(ruleFromB?.roots).toEqual(['pages/async-a'])

    // 反向先查 B
    const plugin2 = createPlugin()
    const ruleBFirst = (plugin2 as any).resolveFileRuleByDependency(modB, moduleGraph)
    const ruleAFollow = (plugin2 as any).resolveFileRuleByDependency(modA, moduleGraph)
    expect(ruleBFirst?.roots).toEqual(['pages/async-a'])
    expect(ruleAFollow?.roots).toEqual(['pages/async-a'])

    // 相同目标的多规则共享私有 helper 不误判冲突
    const helperRule = (plugin2 as any).resolveFileRuleByDependency(sharedHelper, moduleGraph)
    expect(helperRule?.roots).toEqual(['pages/async-a'])
  })

  it('getPagePathsFromModule 对消费链循环依赖不缓存残缺页面集合', () => {
    const page1 = { id: 'page1' }
    const modA = { id: 'A' }
    const modB = { id: 'B' }
    const incoming = new Map<any, any[]>([
      [modA, [{ originModule: page1 }, { originModule: modB }]],
      [modB, [{ originModule: modA }]],
    ])
    const moduleGraph = {
      getIncomingConnections: (m: any) => incoming.get(m) || [],
    }
    const pageEntryModules = new Map<any, string>([[page1, 'pages/sub1/index']])
    const cache = new WeakMap<any, Set<string>>()

    const plugin = new AsyncSubPackagePlugin({
      options: { sourceDir: '/project/src', combination: { config: {} } },
    } as any)

    const pagesFromA = (plugin as any).getPagePathsFromModule(modA, moduleGraph, pageEntryModules, cache)
    const pagesFromB = (plugin as any).getPagePathsFromModule(modB, moduleGraph, pageEntryModules, cache)

    expect(Array.from(pagesFromA)).toEqual(['pages/sub1/index'])
    expect(Array.from(pagesFromB)).toEqual(['pages/sub1/index'])
  })
})

describe('newBlended + subPackageIndie 与 BuildNativePlugin 回归用例', () => {
  it('newBlended + subPackageIndie 下常规页面跳过独立同步核注入，mainPackageRoot 内原生组件注入同包同步核', () => {
    const miniWebpackPlugin = new MiniWebpackPlugin({
      config: { sharedRuntime: true },
      isBuildNativeComp: false,
      newBlended: true,
      miniPlugin: {
        nativeComponents: new Map([['pages/order/components/card/index', {}]]),
      },
      subPackageIndiePlugin: {
        isInSubPackageIndieRoot: (id: string) => (id.startsWith('pages/order/') ? 'pages/order' : null),
        getAllMainPackageRoots: () => ['pages/order'],
      },
    } as any)

    const extraPlugins = (miniWebpackPlugin as any).getExtraPlugins()
    const pluginArgs = extraPlugins.taroInjectSyncCorePlugin.args[0]
    const syncPlugin = new TaroInjectSyncCorePlugin(pluginArgs)

    const makeCompilation = (miniType: META_TYPE) => ({
      chunkGraph: {
        getChunkEntryModulesIterable: () => [{ miniType }],
      },
    })

    const realTaps: any[] = []
    let renderFn: any
    const realCompiler: any = {
      webpack: {
        javascript: {
          JavascriptModulesPlugin: {
            getCompilationHooks: () => ({
              render: {
                tap (_n: string, fn: any) {
                  renderFn = fn
                },
              },
            }),
          },
        },
      },
      hooks: {
        thisCompilation: {
          tap (_name: string, fn: any) {
            realTaps.push(fn)
          },
        },
      },
    }
    const tapCompilation = (miniType: META_TYPE) => {
      const comp: any = makeCompilation(miniType)
      realTaps.forEach(fn => fn(comp))
    }

    syncPlugin.apply(realCompiler)

    // 1) 常规页面跳过注入
    tapCompilation(META_TYPE.PAGE)
    const normalPageSrc = new webpack.sources.ConcatSource('pageBody();')
    const normalPageRes = renderFn(normalPageSrc, { chunk: { name: 'pages/order/index' } })
    expect(normalPageRes.source()).toBe('pageBody();')

    // 2) mainPackageRoot 内 nativeComponent 注入同包同步核
    const compSrc = new webpack.sources.ConcatSource('compBody();')
    const compRes = renderFn(compSrc, { chunk: { name: 'pages/order/components/card/index' } })
    expect(compRes.source()).toContain(`require("../../${SHARED_SYNC_CORE_NAME}")`)

    // 3) newBlended 下 STATIC(comp / custom-wrapper) 顶部注入同步核，防止宿主冷启动先执行 usingComponents 报错
    tapCompilation(META_TYPE.STATIC)
    const staticCompRes = renderFn(new webpack.sources.ConcatSource('staticComp();'), { chunk: { name: 'comp' } })
    const staticWrapperRes = renderFn(new webpack.sources.ConcatSource('staticWrapper();'), { chunk: { name: 'custom-wrapper' } })
    expect(staticCompRes.source()).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)
    expect(staticWrapperRes.source()).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)

    // 4) native-components 模式（isBuildNativeComp: true）下 STATIC(comp / custom-wrapper) 同样开启同步核注入
    const nativeCompPlugin = new MiniWebpackPlugin({
      config: { sharedRuntime: true },
      isBuildNativeComp: true,
      newBlended: false,
    } as any)
    const nativeCompArgs = (nativeCompPlugin as any).getExtraPlugins().taroInjectSyncCorePlugin.args[0]
    expect(nativeCompArgs.injectOnPage).toBe(true)
    expect(nativeCompArgs.injectOnStatic).toBe(true)
    const nativeCompSyncPlugin = new TaroInjectSyncCorePlugin(nativeCompArgs)
    realTaps.length = 0
    nativeCompSyncPlugin.apply(realCompiler)
    tapCompilation(META_TYPE.STATIC)
    const nativeStaticCompRes = renderFn(new webpack.sources.ConcatSource('nativeComp();'), { chunk: { name: 'comp' } })
    const nativeStaticWrapperRes = renderFn(new webpack.sources.ConcatSource('nativeWrapper();'), { chunk: { name: 'custom-wrapper' } })
    expect(nativeStaticCompRes.source()).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)
    expect(nativeStaticWrapperRes.source()).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)

    // 5) 普通小程序模式（非 newBlended / 非 native-components）下 STATIC 不重复注入同步核
    const normalPlugin = new MiniWebpackPlugin({
      config: { sharedRuntime: true },
      isBuildNativeComp: false,
      newBlended: false,
    } as any)
    const normalArgs = (normalPlugin as any).getExtraPlugins().taroInjectSyncCorePlugin.args[0]
    expect(normalArgs.injectOnStatic).toBe(false)
  })

  it('BuildNativePlugin.addLoadChunksPlugin 跳过纯样式 chunk 与 taro chunk', () => {
    const cssOnlyChunk = {
      name: 'common',
      id: 'common',
      getModules: () => [{ type: 'css/mini-extract' }],
    }
    const taroChunk = {
      name: 'taro',
      id: 'taro',
      getModules: () => [{ type: 'javascript/auto' }],
    }
    const runtimeChunk = {
      name: 'runtime',
      id: 'runtime',
      getModules: () => [{ type: 'javascript/auto' }],
    }
    const compChunk = {
      name: 'components/card/index',
      id: 'components/card/index',
      getModules: () => [{ type: 'javascript/auto' }],
      groupsIterable: [
        { chunks: [cssOnlyChunk, taroChunk, runtimeChunk] },
      ],
    }
    ;(cssOnlyChunk as any).groupsIterable = []
    ;(taroChunk as any).groupsIterable = []
    ;(runtimeChunk as any).groupsIterable = []

    const plugin: any = Object.create(BuildNativePlugin.prototype)
    plugin.options = {
      commonChunks: ['runtime', 'vendors', 'common', 'taro'],
      combination: { config: { sharedRuntime: true } },
    }
    plugin.getSources = () => webpack.sources

    let afterOptimizeChunks: any
    let renderHook: any
    const compilation: any = {
      chunkGraph: {
        getChunkEntryModulesIterable: () => [{}],
      },
      hooks: {
        afterOptimizeChunks: {
          tap (_n: string, fn: any) { afterOptimizeChunks = fn },
        },
      },
    }
    const compiler: any = {
      webpack: {
        javascript: {
          JavascriptModulesPlugin: {
            getCompilationHooks: () => ({
              render: {
                tap (_n: string, fn: any) { renderHook = fn },
              },
            }),
          },
        },
      },
      hooks: {
        thisCompilation: {
          tap (_n: string, fn: any) { fn(compilation) },
        },
      },
    }

    plugin.addLoadChunksPlugin(compiler)
    afterOptimizeChunks([compChunk, cssOnlyChunk, taroChunk, runtimeChunk])
    const res = renderHook(new webpack.sources.ConcatSource('comp();'), { chunk: compChunk })
    const output = res.source()
    expect(output).toContain('runtime')
    expect(output).not.toContain('common')
    expect(output).not.toContain('taro')
  })
})

describe('shared runtime package identity', () => {
  const outputFor = (appPath: string, sharedRuntime = true, output = {}) => MiniCombination.prototype.getOutput.call({
    appPath, outputDir: appPath + '/dist', config: { sharedRuntime },
  } as any, { publicPath: '/', globalObject: 'wx', isBuildPlugin: false, output })

  it('default package identity differs by project, stays stable, and keeps explicit namespaces', () => {
    const a = outputFor('/workspace/business-a').chunkLoadingGlobal
    const b = outputFor('/workspace/business-b').chunkLoadingGlobal
    expect(a).toBeTruthy()
    expect(b).toBeTruthy()
    expect(a).not.toBe(b)
    expect(outputFor('/workspace/business-a').chunkLoadingGlobal).toBe(a)
    expect(outputFor('/workspace/business-a', true, { chunkLoadingGlobal: 'custom-app' }).chunkLoadingGlobal).toBe('custom-app')
    expect(outputFor('/workspace/business-a', false).chunkLoadingGlobal).toBeUndefined()
  })

  it('source roots in cyclic issuer chains converge for either query order', () => {
    const a = { resource: '/project/src/components/A.js' }
    const b = { resource: '/project/src/components/B.js' }
    const p1 = { resource: '/project/src/pages/sub1/index.js' }
    const p2 = { resource: '/project/src/pages/sub2/index.js' }
    const incoming = new Map<any, any[]>([[a, [b, p1]], [b, [a, p2]]])
    const graph = { getIncomingConnections: (m: any) => (incoming.get(m) || []).map(originModule => ({ originModule })) }
    for (const first of [a, b]) {
      const plugin = new AsyncSubPackagePlugin({ options: { sourceDir: '/project/src' } } as any)
      ;(plugin as any).asyncRootMap = new Map([['pages/sub1', 'pages/sub1-async'], ['pages/sub2', 'pages/sub2-async']])
      ;(plugin as any).getSourceRootsFromModule(first, graph)
      for (const mod of [a, b]) {
        expect([...(plugin as any).getSourceRootsFromModule(mod, graph)].sort()).toEqual(['pages/sub1', 'pages/sub2'])
      }
    }
  })
})

describe('inactive issuer fallback', () => {
  it('does not reinsert an inactive fallback but retains fallback-only graph compatibility', () => {
    const plugin = new AsyncSubPackagePlugin({ options: { sourceDir: '/src' } } as any)
    const inactive = {}; const active = {}
    const graph = {
      getIncomingConnections: () => [
        { originModule: inactive, isActive: () => false },
        { originModule: active, isActive: () => true },
      ],
      getIssuer: () => inactive,
    }
    expect(Array.from((plugin as any).getModuleIssuers({}, graph))).toEqual([active])
    expect(Array.from((plugin as any).getModuleIssuers({}, { getIssuer: () => inactive }))).toEqual([inactive])
    expect(Array.from((plugin as any).getModuleIssuers({}, { getIncomingConnections: () => [], getIssuer: () => inactive }))).toEqual([inactive])
  })
})
