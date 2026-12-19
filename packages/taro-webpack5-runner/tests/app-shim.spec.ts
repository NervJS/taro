import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

import { describe, expect, it, vi } from 'vitest'

import { guardPlaceholder, install, makeChainableNoop } from '../src/shared-runtime/app-shim'

describe('makeChainableNoop（未就位命令式 API 链式调用不崩）', () => {
  it('可被当函数调用', () => {
    const noop = makeChainableNoop()
    expect(() => noop()).not.toThrow()
  })

  it('调用后可继续读属性（Taro.getSystemInfoSync().screenWidth 不崩）', () => {
    const noop = makeChainableNoop()
    expect(() => noop().screenWidth).not.toThrow()
    expect(() => noop().a.b.c).not.toThrow()
  })

  it('支持无限链式调用（Taro.a().b().c() 不崩）', () => {
    const noop = makeChainableNoop()
    expect(() => noop().a().b().c()).not.toThrow()
  })

  it('内部/interop 属性返回 undefined，不干扰模块 interop', () => {
    const noop = makeChainableNoop()
    expect(noop.__esModule).toBeUndefined()
    expect(noop.then).toBeUndefined()
  })

  it('基元强制转换不抛错（字符串拼接/模板串/Number）', () => {
    const noop = makeChainableNoop()
    // 链式结果被基元转换：'w=' + Taro.getSystemInfoSync().screenWidth 不崩
    expect(() => 'w=' + noop().screenWidth).not.toThrow()
    expect(() => `${noop()}`).not.toThrow()
    expect(() => Number(noop())).not.toThrow()
    expect(() => String(noop().a.b)).not.toThrow()
  })
})

describe('guardPlaceholder（未就位保护：告警 + 空操作，绝不抛错）', () => {
  it('访问未知命令式 API：告警一次 + 返回链式安全空操作', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const taro = guardPlaceholder({ initPxTransform: () => {} }, 'Taro', { initPxTransform: true }, () => false)

    // 未就位调用命令式 API 不抛错，且首次访问恰好告警一次
    expect(() => taro.showToast({ title: 'x' })).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)

    // 同一成员重复访问不再新增告警
    taro.showToast()
    taro.showToast()
    expect(warn).toHaveBeenCalledTimes(1)

    // 不同成员首次访问单独告警一次，链式调用不崩
    expect(() => taro.getSystemInfoSync().screenWidth).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(2)

    warn.mockRestore()
  })

  it('已存在的成员正常返回，不告警', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fn = vi.fn()
    const taro = guardPlaceholder({ initPxTransform: fn }, 'Taro', { initPxTransform: true }, () => false)
    taro.initPxTransform({ designWidth: 750 })
    expect(fn).toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('真身已就位（realFlag=true）：未知 key 走原生 undefined，不告警不干预', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const taro = guardPlaceholder({}, 'Taro', null, () => true)
    expect(taro.someTypo).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('install 幂等（F2:多业务包不覆盖首包 Current.app）', () => {
  it('首次 install：正常装占位,__appShimInstalled 置位', () => {
    const shared: any = {}
    const Current: any = { app: null }
    install(shared, Current)
    expect(shared.__appShimInstalled).toBe(true)
    expect(shared['@tarojs/plugin-framework-react/dist/runtime']).toBeDefined()
    expect(shared['@tarojs/taro']).toBeDefined()
    expect(shared['react-dom']).toBeDefined()
    // Current.app 被设为占位（有 __isTaroPlaceholder 标记）
    expect(Current.app.__isTaroPlaceholder).toBe(true)
  })

  it('已装状态下再调 install：整体早退,不覆盖已存在的 Current.app（多包场景核心）', () => {
    // 模拟首包已装并激活的状态
    const firstRealApp = { name: 'firstBusinessPkgApp', __isReal: true }
    const shared: any = {
      __appShimInstalled: true, // 首包已装的标记
      __rtActivated: true,
      '@tarojs/plugin-framework-react/dist/runtime': { createReactApp: () => firstRealApp },
      '@tarojs/taro': { existing: true },
      'react-dom': { existing: true },
    }
    const Current: any = { app: firstRealApp }

    // 第二包 require 同步核 → 若绕过 entry.sync 的守卫直接调 install（纵深防御场景）
    install(shared, Current)

    // Current.app 未被覆盖回占位
    expect(Current.app).toBe(firstRealApp)
    expect(Current.app.__isReal).toBe(true)
    // 已有占位对象未被替换/清空
    expect(shared['@tarojs/taro'].existing).toBe(true)
    expect(shared['react-dom'].existing).toBe(true)
  })

  it('last-writer:createReactApp 两次调用(A 后 B),__appBootstrap 保留 B', () => {
    // 场景:pkg A app.js 顶层 createReactApp(App_A);随后 pkg B 调用 createReactApp(App_B)。
    // last-writer 语义:后到者覆盖 __appBootstrap,与 Taro 单份 runtime 里 framework
    // createReactApp 原生行为一致(Current.app = appObj 无守卫赋值)。
    const shared: any = {}
    const Current: any = { app: null }
    install(shared, Current)

    const fwPlaceholder = shared['@tarojs/plugin-framework-react/dist/runtime']
    const App_A = { tag: 'A' }
    const App_B = { tag: 'B' }
    const config_A = { pages: ['A/index'] }
    const config_B = { pages: ['B/index'] }

    // pkg A 先调
    const app1 = fwPlaceholder.createReactApp(App_A, null, null, config_A)
    expect(shared.__appBootstrap.App).toBe(App_A)
    expect(shared.__appBootstrap.config).toBe(config_A)

    // pkg B 后调:__appBootstrap 应被 B 覆盖(last-writer)
    const app2 = fwPlaceholder.createReactApp(App_B, null, null, config_B)
    expect(shared.__appBootstrap.App).toBe(App_B) // 关键:变成 B
    expect(shared.__appBootstrap.config).toBe(config_B) // 关键:变成 B
    // 两次调用返回同一个 placeholderApp(占位对象是 install 一次装的共享实例)
    expect(app1).toBe(app2)
  })

  it('pkgApps:createReactApp 存 pkgId,__activateReal 按 pkgId 存表', () => {
    // 场景:pkg A app.js 顶部注入 __currentPkgId='A' 后调 createReactApp;pkg B 同理但 pkgId='B'。
    // 每次 __activateReal 应把 realApp 存进 shared.__pkgApps[pkgId],两个 key 独立不覆盖。
    const shared: any = {}
    const Current: any = { app: null }
    install(shared, Current)

    // 模拟 pkg A app.js 顶部注入 pkgId
    shared.__currentPkgId = 'A'
    const fwPlaceholder = shared['@tarojs/plugin-framework-react/dist/runtime']
    fwPlaceholder.createReactApp({ tag: 'App_A' }, null, null, { pages: ['A/index'] })
    expect(shared.__appBootstrap.pkgId).toBe('A')

    // 模拟异步核激活(mock realFramework 建 realApp_A)
    const realApp_A = { tag: 'real_A' }
    const mockRealFramework = { createReactApp: () => realApp_A }
    shared.__activateReal(mockRealFramework)
    expect(shared.__pkgApps.A).toBe(realApp_A) // A 存表
  })

  it('激活前多包同时注册(A 后 B)：按 pkgId 各自保留启动记录与挂载队列，激活后分别建 App', () => {
    const shared: any = {}
    const Current: any = { app: null }
    install(shared, Current)

    const fwPlaceholder = shared['@tarojs/plugin-framework-react/dist/runtime']
    const App_A = { tag: 'A' }
    const App_B = { tag: 'B' }
    const mountLog: string[] = []

    shared.__currentPkgId = 'pkg-a'
    const appA = fwPlaceholder.createReactApp(App_A, null, null, { pages: ['A/index'] })
    expect(shared.__pkgApps['pkg-a']).toBe(appA)
    appA.mount({}, 'pages/a', () => mountLog.push('A'))

    shared.__currentPkgId = 'pkg-b'
    const appB = fwPlaceholder.createReactApp(App_B, null, null, { pages: ['B/index'] })
    expect(shared.__pkgApps['pkg-b']).toBe(appB)
    expect(appA).not.toBe(appB)
    appB.mount({}, 'pages/b', () => mountLog.push('B'))
    expect(shared.__appBootstraps.__default__.queue).toHaveLength(0)

    const realAppA = {
      name: 'realA',
      mount (_c: any, id: string, cb: any) { mountLog.push('realA:' + id); cb && cb() },
      unmount () {},
    }
    const realAppB = {
      name: 'realB',
      mount (_c: any, id: string, cb: any) { mountLog.push('realB:' + id); cb && cb() },
      unmount () {},
    }
    shared.__activateReal({
      createReactApp (App: any) {
        const real = App === App_A ? realAppA : realAppB
        Current.app = real
        return real
      },
    })

    expect(shared.__pkgApps['pkg-a']).toBe(realAppA)
    expect(shared.__pkgApps['pkg-b']).toBe(realAppB)
    expect(Current.app).toBe(realAppB)
    expect(mountLog).toEqual(['realA:pages/a', 'A', 'realB:pages/b', 'B'])
  })

  it('pkgApps:先通过真实 async-provider 激活 pkg-a，再由包装后的 fw.createReactApp 加载 pkg-b 并隔离存表', () => {
    const shared: any = { '@tarojs/runtime': {}, __rtVersion: 'test-v1' }
    const Current: any = { app: null }
    install(shared, Current)

    const App_A = { tag: 'A' }
    const App_B = { tag: 'B' }
    const realApp_A = { name: 'realA' }
    const realApp_B = { name: 'realB' }

    // 1) 激活前加载 pkg-a
    shared.__currentPkgId = 'pkg-a'
    shared['@tarojs/plugin-framework-react/dist/runtime'].createReactApp(App_A, null, null, {})

    // 2) 通过真实 async-provider.js 激活（而非手动二次调 __activateReal）
    const providerSource = readFileSync(resolve(__dirname, '../src/shared-runtime/async-provider.js'), 'utf8')
    const modules: Record<string, any> = {
      '@tarojs/react': {},
      '@tarojs/plugin-framework-react/dist/runtime': {
        createReactApp (App: any) {
          const real = App === App_A ? realApp_A : realApp_B
          Current.app = real
          return real
        },
      },
      '@tarojs/taro': { showToast () {} },
      'react-reconciler': {},
      scheduler: {},
    }
    runInNewContext(providerSource, {
      module: { exports: {} },
      __TARO_SHARED_GLOBAL__: '__testShared',
      __TARO_GLOBAL_OBJECT__: { __testShared: shared },
      __TARO_RUNTIME_VERSION__: 'test-v1',
      require: (name: string) => modules[name],
    })
    expect(shared.__activateAsync()).toBe(true)
    expect(shared.__pkgApps['pkg-a']).toBe(realApp_A)
    expect(Current.app).toBe(realApp_A)

    // 3) 激活后加载 pkg-b：直接调已被 async-provider 包装后的 fw.createReactApp
    shared.__currentPkgId = 'pkg-b'
    const returnedB = shared['@tarojs/plugin-framework-react/dist/runtime'].createReactApp(App_B, null, null, {})
    expect(returnedB).toBe(realApp_B)
    expect(shared.__pkgApps['pkg-b']).toBe(realApp_B)
    expect(Current.app).toBe(realApp_B)

    // 关键:pkg-a 的 realApp 未被覆盖(隔离维度)
    expect(shared.__pkgApps['pkg-a']).toBe(realApp_A)
    expect(shared.__pkgApps['pkg-a']).not.toBe(realApp_B)
  })
})

describe('native-comp 占位 createNativeComponentConfig（真机崩溃回归）', () => {
  it('同步核阶段 createNativeComponentConfig 必须可同步调用（不再 undefined 崩溃）', () => {
    // 真机崩溃根因:native-comp 产物顶层同步调 fw.createNativeComponentConfig,
    // 而占位 framework 只装了 createReactApp → undefined → 崩。修复后必须可同步调。
    const shared: any = {}
    const Current: any = { app: null }
    install(shared, Current)
    const fw = shared['@tarojs/plugin-framework-react/dist/runtime']
    expect(typeof fw.createNativeComponentConfig).toBe('function')
  })

  it('返回 WeChat Component() 所需形状的占位描述符（同步注册不崩）', () => {
    const shared: any = {}
    install(shared, { app: null })
    const fw = shared['@tarojs/plugin-framework-react/dist/runtime']
    const Component = function () {}
    const obj = fw.createNativeComponentConfig(Component, null, null, { isNativeShared: true, pkgId: 'p' })
    // WeChat 注册所需字段齐全且为函数/对象,可安全传给 Component()
    expect(typeof obj.created).toBe('function')
    expect(typeof obj.attached).toBe('function')
    expect(typeof obj.ready).toBe('function')
    expect(typeof obj.detached).toBe('function')
    expect(typeof obj.pageLifetimes.show).toBe('function')
    expect(typeof obj.methods.onLoad).toBe('function')
    expect(obj.options).toEqual({ isNativeShared: true, pkgId: 'p' })
    // 占位期调用生命周期不抛错(真身未就位则缓存)
    expect(() => obj.created.call({})).not.toThrow()
    expect(() => obj.attached.call({})).not.toThrow()
  })

  it('异步核到位后 replay:用真身重建描述符 + 按序重放缓存的生命周期', () => {
    const shared: any = {}
    install(shared, { app: null })
    const fw = shared['@tarojs/plugin-framework-react/dist/runtime']
    const Component = function () {}
    const placeholder = fw.createNativeComponentConfig(Component, null, null, { pkgId: 'p' })

    // 占位期:业务组件 created → attached 被调(真身未就位 → 缓存)
    const ctxCreated: any = { phase: 'created' }
    const ctxAttached: any = { phase: 'attached' }
    placeholder.created.call(ctxCreated)
    placeholder.attached.call(ctxAttached)

    // 构造真身 framework:createNativeComponentConfig 返回记录调用顺序的真描述符
    const callOrder: string[] = []
    let readyThis: any
    let detachedThis: any
    const readySpy = vi.fn(function (this: any) { readyThis = this })
    const detachedSpy = vi.fn(function (this: any) { detachedThis = this })
    const realObj = {
      created () { callOrder.push('created:' + this.phase) },
      attached () { callOrder.push('attached:' + this.phase) },
      ready: readySpy,
      detached: detachedSpy,
      pageLifetimes: { show () {}, hide () {} },
      methods: { eh () {}, onLoad () {}, onUnload () {} },
    }
    const realFramework = { createNativeComponentConfig: () => realObj }

    // 异步核 activate 时调 replay
    shared.__replayNativeCompConfigs(realFramework)

    // 关键:缓存的 created/attached 按序重放,且 this 绑定正确(带回各自 ctx)
    expect(callOrder).toEqual(['created:created', 'attached:attached'])

    // replay 后真身就位:后续生命周期直接转发到真身并保持 this 绑定,不再重新入队
    callOrder.length = 0
    const ctxReady: any = { phase: 'ready-late' }
    const ctxDetached: any = { phase: 'detached-late' }
    placeholder.ready.call(ctxReady)
    placeholder.detached.call(ctxDetached)
    expect(readySpy).toHaveBeenCalledTimes(1)
    expect(readyThis).toBe(ctxReady)
    expect(detachedSpy).toHaveBeenCalledTimes(1)
    expect(detachedThis).toBe(ctxDetached)
    expect(shared.__nativeCompConfigs[0].pending).toHaveLength(0)
  })

  it('replay 幂等:record.realObj 已建则跳过,不重复建描述符', () => {
    const shared: any = {}
    install(shared, { app: null })
    const fw = shared['@tarojs/plugin-framework-react/dist/runtime']
    fw.createNativeComponentConfig(function () {}, null, null, {})

    let buildCount = 0
    const realFramework = {
      createNativeComponentConfig: () => { buildCount++; return { methods: {}, pageLifetimes: {} } },
    }
    shared.__replayNativeCompConfigs(realFramework)
    shared.__replayNativeCompConfigs(realFramework) // 再调一次
    expect(buildCount).toBe(1) // 只建一次
  })
})

describe('blended 无参 onLaunch 重放不污染已就位路由（useRouter().params 崩溃回归）', () => {
  // 真机崩溃根因:blended/newBlended 模式 taro-loader 生成无参 `app.onLaunch()`。共享运行时把它
  // 推迟进 queue，与页面 mount 一起等异步核就位后 flush，且 onLaunch 排在 mount 前。若页面 onLoad
  // 已用真实参数经 setCurrentRouter 设好 Current.router，onLaunch 重放的真身 ONLAUNCH 内部无条件
  // setRouterParams(undefined) 会把它覆盖成 {params:undefined} → 之后 mount 渲染 useRouter() 读到
  // 空态 → Object.keys(undefined) 崩。修复:无参 onLaunch 重放若把已存在真实路由污染成
  // params===undefined，则还原。
  //
  // 真身 ONLAUNCH 的可观察副作用即 setRouterParams(options)：options 为 undefined 时
  // Current.router = { params: undefined }。下面 mock 真身 onLaunch 复刻这一行为。
  // __activateReal(realFramework) 的入参是 framework（含 createReactApp），realApp 是其返回值。
  // queue 里的 onLaunch 转发拿到的 real 即该 realApp。真身 ONLAUNCH 的可观察副作用是
  // setRouterParams(options)：options 为 undefined 时 Current.router = { params: undefined }。
  // 下面 mock 的 realApp.onLaunch 复刻这一行为。
  function makeRealFramework (Current: any) {
    return {
      createReactApp () {
        return {
          __isReal: true,
          onLaunch (options?: any) { Current.router = { params: options?.query } },
          mount () {},
          unmount () {},
        }
      },
    }
  }

  it('页面已设真实路由后，无参 onLaunch 重放不覆盖（还原为真实值）', () => {
    const shared: any = {}
    const Current: any = { app: null, router: null }
    install(shared, Current)

    const fw = shared['@tarojs/plugin-framework-react/dist/runtime']
    fw.createReactApp({ tag: 'App' }, null, null, {})

    // 占位阶段：业务 app.js 顶层无参调 onLaunch()（进 queue，未执行）
    Current.app.onLaunch()
    // 页面 onLoad 先跑：setCurrentRouter 用真实参数设置路由
    Current.router = { params: { id: '123', __type: 'detail' }, path: '/pages/index/index' }

    // 异步核就位：flush queue（重放无参 onLaunch → 真身 setRouterParams(undefined)）
    shared.__activateReal(makeRealFramework(Current))

    // 关键：真实路由未被污染
    expect(Current.router.params).toEqual({ id: '123', __type: 'detail' })
    expect(Current.router.params).not.toBeUndefined()
  })

  it('页面尚未设路由（初始 null）时，无参 onLaunch 重放不还原（与 vanilla 语义一致）', () => {
    const shared: any = {}
    const Current: any = { app: null, router: null }
    install(shared, Current)

    const fw = shared['@tarojs/plugin-framework-react/dist/runtime']
    fw.createReactApp({ tag: 'App' }, null, null, {})

    // 占位阶段无参 onLaunch，且页面还没跑（router 仍是初始 null）
    Current.app.onLaunch()
    shared.__activateReal(makeRealFramework(Current))

    // routerBefore 是 null（params 非"真实值"），不触发还原：保留真身设置结果，
    // 后续页面 onLoad 会用 setCurrentRouter 覆盖，语义与 vanilla 一致，无副作用。
    expect(Current.router).toEqual({ params: undefined })
  })

  it('有参 onLaunch 调用不受收窄逻辑影响（正常传参场景照常覆盖）', () => {
    const shared: any = {}
    const Current: any = { app: null, router: null }
    install(shared, Current)

    const fw = shared['@tarojs/plugin-framework-react/dist/runtime']
    fw.createReactApp({ tag: 'App' }, null, null, {})

    // 页面已设路由
    Current.router = { params: { old: '1' } }
    // 带参 onLaunch（args.length>0，不匹配收窄条件）：应照常走真身
    Current.app.onLaunch({ query: { fresh: '2' } })
    shared.__activateReal(makeRealFramework(Current))

    // 带参场景：真身 setRouterParams({query:{fresh:'2'}}) 正常生效
    expect(Current.router.params).toEqual({ fresh: '2' })
  })
})

describe('native shared reference forwarding', () => {
  it('preserves the host reference through placeholder descriptor replay', () => {
    const shared: any = {}
    install(shared, { app: null })
    const hostShared = { __nativeComponentApps: {} }
    const config = { isNativeShared: true, pkgId: 'pkg', globalKey: 'shared' }
    const Component = () => null
    shared['@tarojs/plugin-framework-react/dist/runtime'].createNativeComponentConfig(Component, null, null, config, hostShared)
    const factory = vi.fn((...args: any[]) => ({ args }))
    shared.__replayNativeCompConfigs({ createNativeComponentConfig: factory })
    expect(factory.mock.calls[0][4]).toBe(hostShared)
    expect(factory.mock.calls[0][3]).toBe(config)
  })
})
