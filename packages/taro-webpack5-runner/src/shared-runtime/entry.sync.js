/* global __TARO_GLOBAL_OBJECT__, __TARO_SHARED_GLOBAL__, __TARO_SHARED_ASYNC_REQUEST__, __TARO_RUNTIME_VERSION__ */
/**
 * 共享运行时（split 模式） · 同步核（sync-core）入口
 *
 * 随业务包，在业务 app.js 顶层被同步 require。职责：
 *   1. 同步填「页面注册必需」的真身：@tarojs/runtime + @tarojs/shared + 平台 runtime
 *   2. react 本体进同步核（业务 app.js 顶层 `class App extends React.Component` 需它同步就位）
 *   3. 为异步才到的包预放占位对象（react-dom/framework/taro），真身到达后原地 mutate 同一对象
 *   4. 装 Current.app 占位 shim（app-shim）
 *   5. require.async 拉 shared-async 子包，到达后激活真身
 *
 * 多业务包共享（共享运行时核心价值场景）：同一宿主小程序可集成多个独立编译的 Taro 业务包，
 * 各业务包 app.js 顶层都会 require 本文件（本文件在每包产物 outputDir 根各一份，模块 CJS
 * 缓存作用域仅限本包内，跨包不共享缓存）。首包 require 时完整执行装占位 + 触发异步核；
 * 后续包 require 时只安装缺失扩展，不重装核心和占位，也不主动重置 Current.app；
 * 异步下载状态独立管理，下载失败后可重试。
 *
 * App 按 pkgId 隔离：占位启动记录与挂载队列各包独立，激活后分别写入 __pkgApps；
 * page loader 在生命周期入口恢复所属 App。页面切换之外，Current.app 保留后启动者赋值语义。
 *
 * 全局对象 / 全局名 / 异步核请求路径由 DefinePlugin 注入的宏提供（单一来源为 constants.ts + globalObject 配置）：
 *   __TARO_GLOBAL_OBJECT__        全局对象标识符（标识符，非字符串），如 wx
 *   __TARO_SHARED_GLOBAL__        全局键名（字符串），如 '__TARO_RT_ASYNC_V1__'
 *   __TARO_SHARED_ASYNC_REQUEST__ 异步核 require.async 目标（字符串），如 'shared-async-v1/index'
 *   __TARO_RUNTIME_VERSION__      运行时协议版本号（数值），供异步核做版本一致性校验
 *
 * 注：本文件由 runner 的 provider 子构建打包，react/@tarojs/* 从用户项目 node_modules 解析。
 */
var GLOBAL_KEY = __TARO_SHARED_GLOBAL__
var shared = (__TARO_GLOBAL_OBJECT__[GLOBAL_KEY] = __TARO_GLOBAL_OBJECT__[GLOBAL_KEY] || {})
// 外置模块会被业务 webpack 缓存；异步扩展用稳定引用读取后到达的真实导出。
if (!shared.__getAsyncExternal) {
  var asyncExternalReferences = Object.create(null)
  var methodReferences = new WeakMap()
  var referenceReceivers = new WeakMap()
  var getMethodReference = function (method) {
    if (!methodReferences.has(method)) {
      // Function 原生 helpers 必须保留 proxy 作为调用目标，不能提前换成真实函数。
      var nativeHelper = false
      try {
        var prototype = Object.getPrototypeOf(method)
        var constructor = prototype && prototype.constructor
        nativeHelper = typeof prototype === 'function' && typeof constructor === 'function' &&
          constructor.prototype === prototype &&
          (method === prototype.call || method === prototype.apply || method === prototype.bind)
      } catch (_) {
        // 自定义 callable proxy 可以拒绝原型检查，仍按普通方法处理。
      }
      if (nativeHelper) {
        methodReferences.set(method, method)
        return method
      }
      methodReferences.set(method, new Proxy(method, {
        apply: function (fn, self, args) {
          var receiverName = referenceReceivers.get(self)
          var receiver = receiverName === undefined ? self : shared[receiverName]
          var result = Reflect.apply(fn, receiver, args)
          // fluent API 返回 this 时保留调用方视图，避免再次泄漏未包装的方法引用。
          if (receiverName !== undefined && result === receiver) return self
          return typeof result === 'function' ? getMethodReference(result) : result
        },
        construct: function (fn, args, newTarget) {
          return Reflect.construct(fn, args, newTarget === methodReferences.get(fn) ? fn : newTarget)
        },
      }))
    }
    return methodReferences.get(method)
  }
  var getReference = function (name, mode) {
    var namespace = mode === 'esm'
    var referenceKey = name + ':' + mode
    if (!asyncExternalReferences[referenceKey]) {
      // bound function 没有不可配置的 prototype/caller 属性，允许转发对象和函数导出。
      var target = function () {}
      if (mode === 'default') {
        // 默认对象保留 typeof、原型和数组形态，不复用可调用的 CJS facade target。
        var prototype = Object.getPrototypeOf(shared[name])
        target = Array.isArray(shared[name]) ? Object.setPrototypeOf([], prototype) : Object.create(prototype)
      } else {
        target = target.bind(null)
      }
      var reference = new Proxy(target, {
        get: function (_, key) {
          var real = shared[name]
          // 保持默认导入的判定稳定，真实 default 到达后再读取。
          if (key === '__esModule') {
            if (namespace) return true
            if (real != null) return real.__esModule
            var types = shared.__asyncExternalEsModules
            // 内置 react-reconciler / scheduler 为 CommonJS 导出；已有编译期类型记录时仍优先使用。
            if ((name === 'react-reconciler' || name === 'scheduler') && !(types && Object.prototype.hasOwnProperty.call(types, name))) {
              return false
            }
            if (!types || typeof types[name] !== 'boolean') {
              throw new Error('[taro-shared] Cannot determine __esModule for async package "' + name + '" before activation; use sharedRuntimeSyncExtraPackages or require it after the provider is ready')
            }
            return types[name]
          }
          if (namespace && key === 'default') {
            if (real == null || real.__esModule) return real && real.__esModule ? real.default : real
            var type = typeof real
            return type === 'object' || type === 'function' ? getReference(name, type === 'object' ? 'default' : 'cjs') : real
          }
          var value = real == null ? undefined : Reflect.get(Object(real), key, real)
          if (value === real && (typeof real === 'object' || typeof real === 'function') && real != null && !real.__esModule) {
            return namespace ? getReference(name, typeof real === 'object' ? 'default' : 'cjs') : reference
          }
          if (typeof value !== 'function' || real.__esModule) return value
          if (key === 'constructor' && !Object.prototype.hasOwnProperty.call(real, key)) return value
          // 跨 facade/包共用方法引用，只对 facade receiver 恢复真实 CJS 对象。
          return getMethodReference(value)
        },
        set: function (_, key, value) {
          var real = shared[name]
          return real != null && Reflect.set(Object(real), key, value, real)
        },
        // 不模拟描述符/冻结等反射写入，避免写到代理目标后出现静默失效或 invariant 错误。
        preventExtensions: function () { return false },
        defineProperty: function () {
          throw new TypeError('[taro-shared] Object.defineProperty is not supported on async external references')
        },
        has: function (_, key) { return shared[name] != null && key in Object(shared[name]) },
        deleteProperty: function (_, key) { return shared[name] != null && Reflect.deleteProperty(Object(shared[name]), key) },
        apply: function (_, self, args) {
          var receiverName = referenceReceivers.get(self)
          var receiver = receiverName === undefined ? self : shared[receiverName]
          var result = Reflect.apply(shared[name], receiver, args)
          if (receiverName !== undefined && result === receiver) return self
          if (result === shared[name]) return reference
          return typeof result === 'function' ? getMethodReference(result) : result
        },
        construct: function (_, args, newTarget) { return Reflect.construct(shared[name], args, newTarget === reference ? shared[name] : newTarget) },
        ownKeys: function () { return shared[name] == null ? [] : Reflect.ownKeys(Object(shared[name])) },
        getOwnPropertyDescriptor: function (target, key) {
          var real = shared[name]
          var descriptor = real == null ? undefined : Object.getOwnPropertyDescriptor(Object(real), key)
          var own = Object.getOwnPropertyDescriptor(target, key)
          if (descriptor && own && !own.configurable) {
            // 数组 target 自带不可配置的 length，需同步其描述符以满足 Proxy invariant。
            Reflect.defineProperty(target, key, descriptor)
            return descriptor
          }
          if (!descriptor) return descriptor
          descriptor = Object.assign({}, descriptor, { configurable: true })
          if (!real.__esModule) {
            // 描述符中的函数也属于同一视图，不能绕开方法缓存或丢失 getter/setter receiver。
            ['value', 'get', 'set'].forEach(function (field) {
              if (typeof descriptor[field] === 'function') descriptor[field] = getMethodReference(descriptor[field])
            })
          }
          return descriptor
        },
      })
      referenceReceivers.set(reference, name)
      asyncExternalReferences[referenceKey] = reference
    }
    return asyncExternalReferences[referenceKey]
  }
  shared.__getAsyncExternal = function (name, asNamespace) {
    return getReference(name, asNamespace !== false ? 'esm' : 'cjs')
  }
}
var share = function (name, mod) { if (!shared[name]) shared[name] = mod }
function installSyncExtras (key) {
  if (typeof shared[key] !== 'function') return
  var install = shared[key]
  delete shared[key]
  install(share)
}

// 幂等守卫：同步核对象与占位只安装一次；异步核下载与激活状态独立管理，允许下载失败后重试。
if (!shared.__syncCoreInstalled) {
  shared.__syncCoreInstalled = true

  // 记录本同步核编译时的运行时协议版本，供异步核校验（避免同步核与异步核跨版本错配）。
  // 首包设置，后续包因幂等跳过——多包版本不一时以首包为准。
  shared.__rtVersion = __TARO_RUNTIME_VERSION__

  // provider 就绪信号：业务异步 chunk 的 ensureChunkHandlers 会等待该状态，避免在
  // react-dom/framework/taro 真身 fill 之前执行依赖它们的模块。
  // 不使用 __rtActivated：激活完成前置位的是 __rtFilling，不能代表“真身已就绪”。
  shared.__rtProviderState = 'idle'
  shared.__rtProviderWaiters = []
  shared.__rtProviderSettle = function (ok, error, retryable) {
    if (shared.__rtProviderState !== 'pending') return
    if (ok) {
      shared.__rtProviderState = 'ready'
      shared.__rtProviderError = null
    } else {
      var err = error || new Error('[taro-shared] shared runtime provider failed to activate')
      shared.__rtProviderError = err
      shared.__rtProviderState = (retryable && !shared.__rtActivationError) ? 'idle' : 'error'
    }
    var waiters = shared.__rtProviderWaiters || []
    shared.__rtProviderWaiters = []
    for (var i = 0; i < waiters.length; i++) {
      if (ok) waiters[i].resolve()
      else waiters[i].reject(shared.__rtProviderError)
    }
  }

  // 多包 App 隔离表（共享运行时（split 模式））：每个业务包的 realApp 存进 __pkgApps[pkgId],
  // page loader 产物在 onLoad/onShow/onUnload 前查回本包 App,恢复非共享运行时下"页面永远使用本包 App"
  // 的语义(见 packages/taro-webpack5-runner/docs/shared-runtime-scope.md)。
  shared.__pkgApps = shared.__pkgApps || {}

  // native-components 隔离表:每个 native-comp 业务包的 Entry(App)存进
  // __nativeComponentApps[pkgId],createNativeComponentConfig 里按 pkgId 查回,
  // 与 __pkgApps 平行(pages 与 native-comps 各自独立表,互不影响)。
  shared.__nativeComponentApps = shared.__nativeComponentApps || {}


  // ---- 1. 同步真身 ----
  var runtime = require('@tarojs/runtime')
  share('@tarojs/runtime', runtime)
  share('@tarojs/shared', require('@tarojs/shared'))

  // 非 post 且位于平台 runtime 之前的运行时扩展（保留 runtimePath 相对顺序）
  installSyncExtras('__syncCoreBeforePlatform')

  var platformRuntime = require('@tarojs/plugin-platform-weapp/dist/runtime')
  // 副作用：mergeReconciler / mergeInternalComponents
  share('@tarojs/plugin-platform-weapp/dist/runtime', platformRuntime)

  var Current = runtime.Current

  // ---- 2. react 本体进同步核（仅 ~9KB）----
  // 单一真理源：externals.ts::SYNC_REACT_MEMBERS。webpack CommonJS 静态分析要求 require 参数为
  // 字面量字符串（否则模块无法被打包），故此处不能用宏展开或数组遍历——改这三行时必须同步
  // externals.ts 里的 SYNC_REACT_MEMBERS 常量，两处一致。
  share('react', require('react'))
  share('react/jsx-runtime', require('react/jsx-runtime'))
  // 开发模式下自动 JSX runtime 会请求 react/jsx-dev-runtime，一并同步注册，避免 dev 构建拿到 undefined。
  share('react/jsx-dev-runtime', require('react/jsx-dev-runtime'))

  // ---- 3+4. framework-runtime / @tarojs/taro / react-dom 占位（带排队与未就位保护）----
  require('./app-shim.js').install(shared, Current)
} else {
  // 后加载包的扩展仍需安装，但不重新初始化核心。
  installSyncExtras('__syncCoreBeforePlatform')
}
// 平台 runtime 之后的普通扩展、syncExtraPackages 及 post: 扩展。
installSyncExtras('__syncCoreAfterInstall')

// ---- 5. 触发异步核加载：require.async 拉 shared-async 子包，到达后激活真身 ----
// 小程序只支持 require.async(注册过的分包路径)，不支持 import().then。
// 该请求由 webpack config 配成工厂 external，每次调用均重新发起 require.async，避免失败 Promise 被缓存。
var loadAsyncModule = require(__TARO_SHARED_ASYNC_REQUEST__)
if (!shared.__ensureAsyncRuntime || shared.__rtProviderState === 'idle') {
  shared.__ensureAsyncRuntime = function () {
    if (shared.__rtActivated) {
      if (shared.__rtProviderState === 'pending') {
        shared.__rtProviderSettle(true)
      } else {
        shared.__rtProviderState = 'ready'
      }
      return
    }
    if (shared.__rtActivationError) {
      shared.__rtProviderError = shared.__rtActivationError
      shared.__rtProviderState = 'error'
      return
    }
    if (shared.__rtProviderState !== 'idle') return

    shared.__rtProviderState = 'pending'
    var promise
    try {
      promise = Promise.resolve(typeof loadAsyncModule === 'function' ? loadAsyncModule() : loadAsyncModule)
    } catch (syncErr) {
      shared.__rtProviderSettle(false, syncErr, true)
      return
    }
    promise.then(function () {
      if (typeof shared.__activateAsync !== 'function') {
        var missingError = new Error('[taro-shared] shared-async 已加载但 __activateAsync 缺失')
        console.error(missingError.message)
        shared.__rtProviderSettle(false, missingError, false)
        return
      }
      try {
        var activated = shared.__activateAsync()
        if (activated === false) {
          shared.__rtProviderSettle(false, new Error('[taro-shared] shared-async 激活时占位对象未就绪'), false)
          return
        }
        shared.__rtProviderSettle(true)
      } catch (actErr) {
        console.error('[taro-shared] shared-async 激活失败 >>>', (actErr && actErr.message) || actErr)
        shared.__rtProviderSettle(false, actErr, false)
      }
    }).catch(function (e) {
      console.error('[taro-shared] require.async shared-async 失败 >>>', (e && e.errMsg) || (e && e.message) || e)
      shared.__rtProviderSettle(false, e, true)
    })
  }
}
shared.__ensureAsyncRuntime()
