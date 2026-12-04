import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

import { describe, expect, test, vi } from 'vitest'
import webpack from 'webpack'

import { getAsyncRequest } from '../src/shared-runtime/build-shared-runtime'
import { createSharedRuntimeWaitSource } from '../src/utils/asyncSubPackageRuntime'

const GLOBAL_KEY = '__TARO_RT_ASYNC_V1__'

function loadProvider (globalObject: Record<string, any>) {
  const source = fs
    .readFileSync(path.resolve(__dirname, '../src/shared-runtime/async-provider.js'), 'utf8')
    .replace(/__TARO_GLOBAL_OBJECT__/g, '__wx')
    .replace(/__TARO_SHARED_GLOBAL__/g, JSON.stringify(GLOBAL_KEY))
    .replace(/__TARO_RUNTIME_VERSION__/g, '1')

  const context = vm.createContext({
    __wx: globalObject,
    console,
    Error,
    Object,
    Promise,
    module: { exports: {} },
    require: () => {
      throw new Error('unexpected require in readiness test')
    },
  })
  vm.runInContext(source, context)
  return globalObject[GLOBAL_KEY]
}

describe('shared runtime readiness', () => {
  test('占位对象未就绪时 activate 返回 false', () => {
    const wx: Record<string, any> = {}
    const shared = loadProvider(wx)
    expect(shared.__activateAsync()).toBe(false)
  })

  test('已激活时 activate 幂等返回 true', () => {
    const wx: Record<string, any> = {
      [GLOBAL_KEY]: {
        '@tarojs/runtime': {},
        '@tarojs/taro': {},
        __rtActivated: true,
      },
    }
    const shared = loadProvider(wx)
    expect(shared.__activateAsync()).toBe(true)
  })

  test('版本不一致时抛出明确错误', () => {
    const wx: Record<string, any> = {
      [GLOBAL_KEY]: {
        '@tarojs/runtime': {},
        '@tarojs/taro': {},
        __rtVersion: 0,
      },
    }
    const shared = loadProvider(wx)
    expect(() => shared.__activateAsync()).toThrow(/版本不一致/)
  })

  test('就绪门使用真实 webpack.Template.indent 并正确执行 ready / pending / error / idle 状态', async () => {
    const source = webpack.Template.asString(
      createSharedRuntimeWaitSource(webpack.Template, {
        globalObject: 'wx',
        globalKey: GLOBAL_KEY,
      })
    )

    expect(source).toContain(`wx[${JSON.stringify(GLOBAL_KEY)}]`)
    expect(source).toContain('__rtProviderState')
    expect(source).toContain('__rtProviderWaiters')

    const makeWaiter = (sharedInit: Record<string, any> | undefined) => {
      const wx: Record<string, any> = sharedInit ? { [GLOBAL_KEY]: sharedInit } : {}
      const ctx = vm.createContext({ wx, Error, Promise })
      vm.runInContext(`${source}\nthis.__wait = waitSharedRuntime;`, ctx)
      return { wait: ctx.__wait as () => Promise<void>, wx }
    }

    // ready 立即兑现
    await expect(makeWaiter({ __rtProviderState: 'ready' }).wait()).resolves.toBeUndefined()

    // error 立即拒绝
    const boom = new Error('boom')
    await expect(makeWaiter({ __rtProviderState: 'error', __rtProviderError: boom }).wait()).rejects.toBe(boom)

    // pending 等待直到 waiters flush（resolve 与 reject）
    const pendingShared: any = { __rtProviderState: 'pending', __rtProviderWaiters: [] }
    const { wait: waitPending } = makeWaiter(pendingShared)
    const p1 = waitPending()
    expect(pendingShared.__rtProviderWaiters).toHaveLength(1)
    pendingShared.__rtProviderState = 'ready'
    pendingShared.__rtProviderWaiters.pop().resolve()
    await expect(p1).resolves.toBeUndefined()

    const p2Shared: any = { __rtProviderState: 'pending', __rtProviderWaiters: [] }
    const p2 = makeWaiter(p2Shared).wait()
    const err2 = new Error('late-fail')
    p2Shared.__rtProviderState = 'error'
    p2Shared.__rtProviderWaiters.pop().reject(err2)
    await expect(p2).rejects.toBe(err2)

    // idle 触发 __ensureAsyncRuntime 并等待其结果
    const idleShared: any = {
      __rtProviderState: 'idle',
      __rtProviderWaiters: [],
      __ensureAsyncRuntime () {
        idleShared.__rtProviderState = 'pending'
        Promise.resolve().then(() => {
          idleShared.__rtProviderState = 'ready'
          idleShared.__rtProviderWaiters.splice(0).forEach((w: any) => w.resolve())
        })
      },
    }
    await expect(makeWaiter(idleShared).wait()).resolves.toBeUndefined()

    // idle 触发 __ensureAsyncRuntime 时同步抛错并回退 idle（非 pending），应立即拒绝而非挂起
    const syncFailErr = new Error('sync require.async boom')
    const idleSyncFailShared: any = {
      __rtProviderState: 'idle',
      __rtProviderWaiters: [],
      __ensureAsyncRuntime () {
        idleSyncFailShared.__rtProviderState = 'idle'
        idleSyncFailShared.__rtProviderError = syncFailErr
      },
    }
    await expect(makeWaiter(idleSyncFailShared).wait()).rejects.toBe(syncFailErr)
  })

  test('async-provider 激活中途失败时不置位 __rtActivated，重置 __rtFilling，并拒绝后续重复激活', () => {
    const shared: Record<string, any> = {
      '@tarojs/runtime': { hooks: { isExist: () => false } },
      '@tarojs/taro': {},
      'react-dom': {},
      '@tarojs/plugin-framework-react/dist/runtime': {},
      __rtVersion: 1,
    }
    const source = fs
      .readFileSync(path.resolve(__dirname, '../src/shared-runtime/async-provider.js'), 'utf8')
      .replace(/__TARO_GLOBAL_OBJECT__/g, '__wx')
      .replace(/__TARO_SHARED_GLOBAL__/g, JSON.stringify(GLOBAL_KEY))
      .replace(/__TARO_RUNTIME_VERSION__/g, '1')

    const activationError = new Error('initPxTransform boom')
    const initPxTransform = vi.fn(() => { throw activationError })
    const modules: Record<string, any> = {
      '@tarojs/react': {},
      '@tarojs/plugin-framework-react/dist/runtime': { createReactApp: () => ({}) },
      '@tarojs/taro': {
        showToast () {},
        initPxTransform,
      },
      'react-reconciler': {},
      scheduler: {},
    }
    shared.__pxTransformOpts = { designWidth: 750 }

    const context = vm.createContext({
      __wx: { [GLOBAL_KEY]: shared },
      console,
      Error,
      Object,
      Promise,
      module: { exports: {} },
      require: (name: string) => modules[name],
    })
    vm.runInContext(source, context)

    const activateAndCatch = () => {
      try { shared.__activateAsync() } catch (error) { return error }
    }
    expect(activateAndCatch()).toBe(activationError)
    expect(shared.__rtActivated).toBeFalsy()
    expect(shared.__rtFilling).toBe(false)
    expect(activateAndCatch()).toBe(activationError)
    expect(initPxTransform).toHaveBeenCalledTimes(1)
  })

  test('嵌套 async extra 注册在激活完成前全部执行', () => {
    const shared: any = {
      '@tarojs/runtime': {},
      '@tarojs/taro': {},
      'react-dom': {},
      '@tarojs/plugin-framework-react/dist/runtime': {},
      __rtVersion: 1,
    }
    const modules: any = {
      '@tarojs/react': {},
      '@tarojs/taro': { showToast () {} },
      '@tarojs/plugin-framework-react/dist/runtime': {},
      'react-reconciler': {},
      scheduler: {},
    }
    const module = { exports: {} as any }
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../src/shared-runtime/async-provider.js'), 'utf8'), {
      module,
      require: (name: string) => modules[name],
      __TARO_GLOBAL_OBJECT__: { [GLOBAL_KEY]: shared },
      __TARO_SHARED_GLOBAL__: GLOBAL_KEY,
      __TARO_RUNTIME_VERSION__: 1,
    })
    const calls: string[] = []
    module.exports.registerAsyncExtras((share: any) => {
      calls.push('outer')
      module.exports.registerAsyncExtras((nestedShare: any) => {
        expect(shared.__rtActivated).toBeFalsy()
        calls.push('inner')
        nestedShare('inner-extra', {})
      })
      share('outer-extra', {})
    })
    expect(shared.__activateAsync()).toBe(true)
    expect(calls).toEqual(['outer', 'inner'])
    expect(shared['inner-extra']).toBeDefined()
    shared.__activateAsync()
    expect(calls).toEqual(['outer', 'inner'])
  })

  test('entry.sync 下载失败后释放下载状态，允许后续业务包或重试重新发起下载并激活', async () => {
    const entrySource = fs
      .readFileSync(path.resolve(__dirname, '../src/shared-runtime/entry.sync.js'), 'utf8')
      .replace(/__TARO_GLOBAL_OBJECT__/g, '__wx')
      .replace(/__TARO_SHARED_GLOBAL__/g, JSON.stringify(GLOBAL_KEY))
      .replace(/__TARO_SHARED_ASYNC_REQUEST__/g, JSON.stringify('shared-async-v1/index'))
      .replace(/__TARO_RUNTIME_VERSION__/g, '1')

    const __wx: Record<string, any> = {}
    let attempts = 0
    const runEntry = () => {
      const ctx = vm.createContext({
        __wx,
        console: { error () {}, warn () {} },
        Error,
        Object,
        Promise,
        require: (name: string) => {
          if (name === './app-shim.js') {
            return {
              install (shared: any) {
                shared['@tarojs/taro'] = {}
              },
            }
          }
          if (name === 'shared-async-v1/index') {
            return () => {
              attempts += 1
              if (attempts === 1) {
                return Promise.reject(new Error('network timeout'))
              }
              __wx[GLOBAL_KEY].__activateAsync = () => {
                __wx[GLOBAL_KEY].__rtActivated = true
                return true
              }
              return Promise.resolve()
            }
          }
          if (name === '@tarojs/runtime') return { Current: {} }
          return {}
        },
      })
      vm.runInContext(entrySource, ctx)
    }

    // 首次包：安装同步核并发起下载，网络失败
    runEntry()
    const shared = __wx[GLOBAL_KEY]
    const firstWaiter = new Promise<void>((resolve, reject) => {
      shared.__rtProviderWaiters.push({ resolve, reject })
    })
    await expect(firstWaiter).rejects.toThrow('network timeout')
    expect(shared.__rtProviderState).toBe('idle')
    expect(shared.__syncCoreInstalled).toBe(true)

    // 后续业务包加载（或重试）：跳过重装同步核，但重新拉起异步下载并成功就绪
    runEntry()
    await Promise.resolve()
    await Promise.resolve()
    expect(attempts).toBe(2)
    expect(shared.__rtProviderState).toBe('ready')
  })

  test('async-only 模式 require.async 使用同级相对路径', () => {
    expect(getAsyncRequest({}, true)).toBe('./shared-async-v1/index')
  })

  test('indie 模式保持原有默认值', () => {
    expect(getAsyncRequest({}, false)).toBe('shared-async-v1/index')
  })
})
