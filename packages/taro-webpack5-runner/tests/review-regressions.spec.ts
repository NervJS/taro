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

  it('setupAsyncSplitChunks 包装带 g/y 标志的 cacheGroup 正则时每次重置 lastIndex', () => {
    const plugin = new AsyncSubPackagePlugin({
      options: { sourceDir: '/project/src', combination: { config: {} } },
    } as any)
    plugin.updateAsyncRules([
      { index: 0, test: ['pages/sub1/Heavy'], roots: ['pages/heavy-async'], priority: 0 } as any,
    ])

    const vendorsGroup: any = { test: /node_modules/g }
    const fakeCompiler: any = {
      options: {
        optimization: {
          splitChunks: {
            cacheGroups: { vendors: vendorsGroup },
          },
        },
      },
    }
    ;(plugin as any).setupAsyncSplitChunks(fakeCompiler)

    const initialChunk = { canBeInitial: () => true }
    const ctx = {
      chunkGraph: {
        getModuleChunksIterable: () => [initialChunk],
      },
    }
    const mod1 = { resource: '/project/node_modules/pkg-a/index.js', type: 'javascript/auto' }
    const mod2 = { resource: '/project/node_modules/pkg-b/index.js', type: 'javascript/auto' }

    expect(vendorsGroup.test(mod1, ctx)).toBe(true)
    expect(vendorsGroup.test(mod2, ctx)).toBe(true)
  })
})

describe('共享运行时同步核注入点（TaroInjectSyncCorePlugin.resolveSyncCore）', () => {
  /**
   * 真机时序：每个 compilation 只触发一次 thisCompilation，render 则按 chunk 多次触发。
   * miniType 按 chunk 名登记，使同一个 compilation 能渲染不同形态的 chunk。
   */
  const createRenderHarness = (plugin: { apply: (compiler: any) => void }) => {
    const miniTypeByChunk = new Map<string, META_TYPE>()
    let renderFn: any
    const fakeCompilation: any = {
      chunkGraph: {
        getChunkEntryModulesIterable: (chunk: any) => {
          const miniType = miniTypeByChunk.get(chunk.name)
          return miniType ? [{ miniType }] : []
        },
      },
    }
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
            fn(fakeCompilation)
          },
        },
      },
    }
    plugin.apply(realCompiler)

    /** 渲染伪 chunk：miniType 决定入口模块类型，chunkId 同时是 require 相对路径的基准。 */
    return (miniType: META_TYPE, chunkId: string, body = 'chunkBody();') => {
      miniTypeByChunk.set(chunkId, miniType)
      return renderFn(new webpack.sources.ConcatSource(body), { chunk: { name: chunkId } }).source() as string
    }
  }

  /** 用 MiniWebpackPlugin 真实产出的插件参数建 harness，避免手写 resolver 掩盖配置错误。 */
  const createInjectHarness = (overrides: Record<string, any> = {}) => {
    // 与生产一致：combination 是同一个对象，编译期才被 MiniPlugin 反向挂上 miniPlugin /
    // subPackageIndiePlugin，因此 harness 必须把它暴露出去供用例模拟该时序。
    const combination: any = { config: { sharedRuntime: true }, ...overrides }
    const miniWebpackPlugin = new MiniWebpackPlugin(combination)
    const pluginArgs = (miniWebpackPlugin as any).getExtraPlugins().taroInjectSyncCorePlugin?.args[0]
    expect(pluginArgs).toBeTruthy()

    return {
      render: createRenderHarness(new TaroInjectSyncCorePlugin(pluginArgs)),
      combination,
    }
  }

  it('ENTRY(app.js) 恒注入，且注入语句先于 chunk 体', () => {
    const { render } = createInjectHarness({ isBuildNativeComp: false, newBlended: true })
    const source = render(META_TYPE.ENTRY, 'app')
    const requireExpr = `require("./${SHARED_SYNC_CORE_NAME}")`

    expect(source).toContain(requireExpr)
    expect(source.indexOf(requireExpr)).toBeLessThan(source.indexOf('chunkBody();'))
  })

  it('newBlended + subPackageIndie：常规页面不注入，mainPackageRoot 内原生组件注入同包同步核', () => {
    const { render } = createInjectHarness({
      isBuildNativeComp: false,
      newBlended: true,
      miniPlugin: {
        nativeComponents: new Map([['pages/order/components/card/index', {}]]),
      },
      subPackageIndiePlugin: {
        isInSubPackageIndieRoot: (id: string) => (id.startsWith('pages/order/') ? 'pages/order' : null),
        getAllMainPackageRoots: () => ['pages/order'],
      },
    })

    // 1) 常规页面跳过注入
    expect(render(META_TYPE.PAGE, 'pages/order/index')).toBe('chunkBody();')

    // 2) mainPackageRoot 内 nativeComponent 注入同包同步核
    expect(render(META_TYPE.PAGE, 'pages/order/components/card/index'))
      .toContain(`require("../../${SHARED_SYNC_CORE_NAME}")`)
  })

  it('newBlended：根级 STATIC(comp/custom-wrapper) 注入同步核', () => {
    const { render } = createInjectHarness({ isBuildNativeComp: false, newBlended: true })

    expect(render(META_TYPE.STATIC, 'comp')).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)
    expect(render(META_TYPE.STATIC, 'custom-wrapper')).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)
  })

  it('注入的 require 相对路径按 chunkId 深度重算（路径契约）', () => {
    const { render } = createInjectHarness({ isBuildNativeComp: false, newBlended: true })

    // 注意：subPackageIndie 的 mainPackageRoot 下 comp/custom-wrapper 由 SubPackageIndiePlugin
    // 以 raw asset 生成、不经本插件（见 MiniWebpackPlugin 的 resolver 注释）。本用例只锁
    // addRequireToSource 的路径契约，供将来把注入点扩到该类产物时复用。
    expect(render(META_TYPE.STATIC, 'pages/order/comp'))
      .toContain(`require("../../${SHARED_SYNC_CORE_NAME}")`)
    expect(render(META_TYPE.STATIC, 'pages/a/b/comp'))
      .toContain(`require("../../../${SHARED_SYNC_CORE_NAME}")`)
  })

  it('native-components：PAGE 与 STATIC 都注入根级同步核', () => {
    const { render } = createInjectHarness({ isBuildNativeComp: true, newBlended: false })

    expect(render(META_TYPE.PAGE, 'components/counter/index'))
      .toContain(`require("../../${SHARED_SYNC_CORE_NAME}")`)
    expect(render(META_TYPE.STATIC, 'comp')).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)
    expect(render(META_TYPE.STATIC, 'custom-wrapper')).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)
  })

  it('普通小程序模式：只注入 ENTRY，PAGE/STATIC 保持原样', () => {
    const { render } = createInjectHarness({ isBuildNativeComp: false, newBlended: false })

    expect(render(META_TYPE.ENTRY, 'app')).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)
    expect(render(META_TYPE.PAGE, 'pages/index/index')).toBe('chunkBody();')
    expect(render(META_TYPE.STATIC, 'comp')).toBe('chunkBody();')
    expect(render(META_TYPE.STATIC, 'custom-wrapper')).toBe('chunkBody();')
  })

  it('生产时序：miniPlugin / subPackageIndiePlugin 在 getExtraPlugins 之后才挂载，PAGE 注入仍生效', () => {
    // getExtraPlugins() 发生在 webpack config 阶段，compile 期 MiniPlugin.applySubPackageIndiePlugin
    // 才会把 miniPlugin / subPackageIndiePlugin 反向挂到 combination 上。resolver 若在闭包外解构快照，
    // 这两个字段会被冻结成 undefined，导致 --new-blended 的组件 chunk 永远不注入（组件白屏）。
    const { render, combination } = createInjectHarness({ isBuildNativeComp: false, newBlended: true })
    const chunkId = 'pages/order/components/card/index'

    // 挂载前：nativeComponents 未知 → 不注入
    expect(render(META_TYPE.PAGE, chunkId)).toBe('chunkBody();')

    combination.miniPlugin = { nativeComponents: new Map([[chunkId, {}]]) }
    combination.subPackageIndiePlugin = {
      isInSubPackageIndieRoot: (id: string) => (id.startsWith('pages/order/') ? 'pages/order' : null),
      getAllMainPackageRoots: () => ['pages/order'],
    }

    // 挂载后：同一插件实例必须立刻按同包同步核注入
    expect(render(META_TYPE.PAGE, chunkId))
      .toContain(`require("../../${SHARED_SYNC_CORE_NAME}")`)
  })

  it('native-comp 与 newBlended 同时为真：PAGE/STATIC 走 native-comp 分支注入根级同步核', () => {
    const { render } = createInjectHarness({ isBuildNativeComp: true, newBlended: true })

    expect(render(META_TYPE.PAGE, 'components/counter/index'))
      .toContain(`require("../../${SHARED_SYNC_CORE_NAME}")`)
    expect(render(META_TYPE.STATIC, 'comp')).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)
  })

  it('newBlended（非 subPackageIndie）：nativeComponents 注入根级同步核', () => {
    const { render } = createInjectHarness({
      isBuildNativeComp: false,
      newBlended: true,
      miniPlugin: {
        nativeComponents: new Map([['components/card/index', {}]]),
      },
    })

    expect(render(META_TYPE.PAGE, 'pages/index/index')).toBe('chunkBody();')
    expect(render(META_TYPE.PAGE, 'components/card/index'))
      .toContain(`require("../../${SHARED_SYNC_CORE_NAME}")`)
  })

  it('TaroInjectSyncCorePlugin 缺省不传 resolveSyncCore 时仅注入 ENTRY', () => {
    const render = createRenderHarness(new TaroInjectSyncCorePlugin({ syncCoreName: SHARED_SYNC_CORE_NAME }))

    expect(render(META_TYPE.ENTRY, 'app')).toContain(`require("./${SHARED_SYNC_CORE_NAME}")`)
    expect(render(META_TYPE.PAGE, 'pages/index/index')).toBe('chunkBody();')
    expect(render(META_TYPE.STATIC, 'comp')).toBe('chunkBody();')
  })

  it('未开启共享运行时：不注册同步核注入插件', () => {
    const miniWebpackPlugin = new MiniWebpackPlugin({
      config: { sharedRuntime: false },
      isBuildNativeComp: true,
      newBlended: true,
    } as any)

    expect((miniWebpackPlugin as any).getExtraPlugins().taroInjectSyncCorePlugin).toBeUndefined()
  })
})

describe('BuildNativePlugin 回归用例', () => {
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

describe('async-subpackage-sibling plugin-mv watch 回归用例', () => {
  it('按本轮 stats.compilation.getAssets() 同步产物，连续修改及移除动态 import 后不残留旧 chunk', async () => {
    const { fs } = await import('@tarojs/helper')
    const os = await import('node:os')
    const { createRequire } = await import('node:module')
    const pluginPath = path.resolve(__dirname, '../../../examples/async-subpackage-sibling/taro-project/plugin-mv/index.js')
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-sibling-mv-'))
    try {
      const fakePluginDir = path.join(tempRoot, 'taro-project', 'plugin-mv')
      const syncOutputPath = path.join(tempRoot, 'taro-project', 'dist', 'cart')
      const asyncOutputPath = path.join(tempRoot, 'taro-project', 'dist', 'cart-async')
      const hostCartPath = path.join(tempRoot, 'miniapp', 'pages', 'cart')
      const hostCartAsyncPath = path.join(tempRoot, 'miniapp', 'pages', 'cart-async')
      fs.ensureDirSync(fakePluginDir)

      const localRequire = createRequire(pluginPath)
      const source = fs.readFileSync(pluginPath, 'utf8')
      const mod = { exports: {} as any }
      // eslint-disable-next-line no-new-func
      new Function('require', 'module', 'exports', '__dirname', source)(localRequire, mod, mod.exports, fakePluginDir)
      let onFinish: any
      mod.exports({
        runOpts: { options: { platform: 'weapp', newBlended: true } },
        paths: { outputPath: syncOutputPath },
        onBuildFinish: (fn: any) => { onFinish = fn },
      })

      const writeRound = (syncFiles: string[], asyncFiles: string[]) => {
        for (const f of syncFiles) fs.outputFileSync(path.join(syncOutputPath, f), `sync:${f}`)
        for (const f of asyncFiles) fs.outputFileSync(path.join(asyncOutputPath, f), `async:${f}`)
        const assets = [
          ...syncFiles.map(name => ({ name })),
          ...asyncFiles.map(name => ({ name: `../cart-async/${name}` })),
        ]
        onFinish({
          error: null,
          stats: {
            hasErrors: () => false,
            compilation: { getAssets: () => assets },
          },
        })
      }

      const cartEntry = ['pages/cart/index.js', 'pages/cart/index.json', 'pages/cart/index.wxml']

      // 第 1 轮：产出 3 个异步文件
      writeRound(cartEntry, ['index.js', 'chunk-a.js', 'chunk-b.js'])
      expect(fs.readdirSync(hostCartAsyncPath).sort()).toEqual(['chunk-a.js', 'chunk-b.js', 'index.js'])

      // 第 2 轮：修改弹窗，本轮仅产出 index.js + chunk-c.js（磁盘仍残留 chunk-a.js / chunk-b.js）
      writeRound(cartEntry, ['index.js', 'chunk-c.js'])
      expect(fs.readdirSync(hostCartAsyncPath).sort()).toEqual(['chunk-c.js', 'index.js'])

      // 第 3 轮：移除动态 import，本轮无异步产物（磁盘仍残留旧 index.js 及 chunk）
      writeRound(cartEntry, [])
      expect(fs.readdirSync(hostCartAsyncPath).sort()).toEqual(['index.js', 'index.json', 'index.wxml'])
      expect(fs.existsSync(path.join(hostCartPath, 'pages/cart/index.js'))).toBe(true)

      // 校验宿主 app.json 注册的异步分包页面均存在对应 .js/.json/.wxml
      const hostAppJson = fs.readJSONSync(path.resolve(__dirname, '../../../examples/async-subpackage-sibling/miniapp/app.json'))
      const asyncSubPkg = hostAppJson.subPackages.find((item: any) => item.root === 'pages/cart-async')
      expect(asyncSubPkg).toBeDefined()
      for (const page of asyncSubPkg.pages) {
        for (const ext of ['.js', '.json', '.wxml']) {
          expect(fs.existsSync(path.join(hostCartAsyncPath, `${page}${ext}`))).toBe(true)
        }
      }
    } finally {
      fs.removeSync(tempRoot)
    }
  })
})
