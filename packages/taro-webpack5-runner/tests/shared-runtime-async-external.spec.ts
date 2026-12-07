import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

import { describe, expect, it } from 'vitest'

function loadAsyncExternal () {
  const shared: any = { __syncCoreInstalled: true, __rtProviderState: 'ready', __ensureAsyncRuntime () {} }
  const source = fs.readFileSync(path.join(__dirname, '../src/shared-runtime/entry.sync.js'), 'utf8')
    .replace(/__TARO_GLOBAL_OBJECT__/g, 'wx')
    .replace(/__TARO_SHARED_GLOBAL__/g, '"__testShared"')
    .replace(/__TARO_SHARED_ASYNC_REQUEST__/g, '"async"')
    .replace(/__TARO_RUNTIME_VERSION__/g, '1')
  vm.runInNewContext(source, { wx: { __testShared: shared }, require: () => () => {}, console })
  return shared
}

describe('async external object compatibility', () => {
  it.each([true, false])('uses the real CommonJS receiver and keeps method references stable (namespace=%s)', (namespace) => {
    const shared = loadAsyncExternal()
    const reference = shared.__getAsyncExternal('service', namespace)
    const state = new WeakMap()
    const service = { getCount () { return state.get(this) } }
    state.set(service, 42)
    shared.service = service
    expect(reference.getCount()).toBe(42)
    expect(reference.getCount).toBe(reference.getCount)
  })

  it('preserves explicit call receivers instead of unconditionally binding methods', () => {
    const shared = loadAsyncExternal()
    const state = new WeakMap()
    const service = { getCount () { return state.get(this) } }
    const other = {}
    state.set(service, 42)
    state.set(other, 7)
    shared.service = service
    const reference = shared.__getAsyncExternal('service', false)
    expect(reference.getCount.call(other)).toBe(7)
    expect(reference.getCount.call(service)).toBe(42)
    expect(reference.getCount.apply(other, [])).toBe(7)
  })

  it('shares method identity between facades while forwarding each receiver', () => {
    const shared = loadAsyncExternal()
    const state = new WeakMap()
    const method = function () { return state.get(this) }
    const service = { method }
    const otherService = { method }
    state.set(service, 42)
    state.set(otherService, 7)
    shared.service = service
    shared.otherService = otherService
    const esm = shared.__getAsyncExternal('service', true)
    const cjs = shared.__getAsyncExternal('service', false)
    const other = shared.__getAsyncExternal('otherService', false)
    expect(esm.method).toBe(cjs.method)
    expect(cjs.method).toBe(other.method)
    const listeners = new Set([esm.method])
    expect(listeners.delete(cjs.method)).toBe(true)
    expect([esm.method(), cjs.method(), other.method()]).toEqual([42, 42, 7])
  })

  it('shares default-object callbacks with both facades without losing object semantics', () => {
    const shared = loadAsyncExternal()
    const state = new WeakMap()
    const service = { count: 1, method () { return state.get(this) }, chain () { return this }, default () { return 7 } }
    state.set(service, 42)
    shared.service = service
    const namespace = shared.__getAsyncExternal('service', true)
    const cjs = shared.__getAsyncExternal('service', false)
    const value = namespace.default
    expect(typeof value).toBe('object')
    expect(Object.getPrototypeOf(value)).toBe(Object.getPrototypeOf(service))
    expect(value.constructor).toBe(service.constructor)
    expect(namespace.default).toBe(value)
    expect(value.method).toBe(cjs.method)
    expect(value.method).toBe(namespace.method)
    expect(Object.getOwnPropertyDescriptor(value, 'method')?.value).toBe(value.method)
    expect(value.default).toBe(cjs.default)
    const listeners = new Set([value.method])
    expect(listeners.delete(cjs.method)).toBe(true)
    expect(value.method()).toBe(42)
    expect(value.method.call(service)).toBe(42)
    expect(value.default()).toBe(7)
    expect(value.chain()).toBe(value)
    Reflect.set(service, 'self', service)
    expect(value.self).toBe(value)
    expect(value.self.method).toBe(cjs.method)
    delete value.self
    value.count = 2
    expect([service.count, cjs.count, namespace.count]).toEqual([2, 2, 2])
    expect(JSON.stringify(value)).toBe(JSON.stringify(service))
  })

  it('keeps exposed accessor descriptors usable with the default receiver', () => {
    const shared = loadAsyncExternal()
    const state = new WeakMap()
    const service = {}
    state.set(service, 42)
    Object.defineProperty(service, 'count', {
      enumerable: true,
      get () { return state.get(this) },
      set (value) { state.set(this, value) },
    })
    shared.service = service
    const value = shared.__getAsyncExternal('service', true).default
    const descriptor = Object.getOwnPropertyDescriptor(value, 'count')!
    expect(descriptor.get!.call(value)).toBe(42)
    descriptor.set!.call(value, 43)
    expect(value.count).toBe(43)
  })

  it('keeps function references returned by getters and methods canonical', () => {
    const shared = loadAsyncExternal()
    const callback = () => 7
    shared.service = { callback, getCallback () { return callback }, get handler () { return callback } }
    const value = shared.__getAsyncExternal('service', true).default
    const descriptor = Object.getOwnPropertyDescriptor(value, 'handler')!
    const returned = value.getCallback()
    expect(returned).toBe(value.callback)
    expect(value.handler).toBe(returned)
    expect(descriptor.get!.call(value)).toBe(returned)
    expect(returned()).toBe(7)
  })

  it('preserves direct construction of exported class members', () => {
    const shared = loadAsyncExternal()
    class Service { direct = new.target === Service }
    shared.service = { Service }
    const value = shared.__getAsyncExternal('service', true).default
    expect(new value.Service().direct).toBe(true)
    expect(value.Service).toBe(shared.__getAsyncExternal('service', false).Service)
  })

  it.each([false, true])('keeps default arrays and their length descriptor intact (frozen=%s)', (frozen) => {
    const shared = loadAsyncExternal()
    const array = [1, 2]
    shared.list = frozen ? Object.freeze(array) : array
    const cjs = shared.__getAsyncExternal('list', false)
    const value = shared.__getAsyncExternal('list', true).default
    expect(Array.isArray(value)).toBe(true)
    expect(value.map).toBe(cjs.map)
    expect(value.map((item: number) => item + 1)).toEqual([2, 3])
    expect(JSON.stringify(value)).toBe('[1,2]')
    expect(Object.getOwnPropertyDescriptor(value, 'length')).toEqual(Object.getOwnPropertyDescriptor(array, 'length'))
    if (!frozen) {
      expect(value.reverse()).toBe(value)
      expect(value.reverse()).toBe(value)
      value.push(3)
      expect(value.length).toBe(3)
      expect(Object.getOwnPropertyDescriptor(value, 'length')?.value).toBe(3)
      expect(JSON.stringify(value)).toBe('[1,2,3]')
    }
  })

  it('shares callable defaults with require while preserving direct construction', () => {
    const shared = loadAsyncExternal()
    function Service (this: any, value: number) {
      if (!new.target) return Service
      this.value = value
      this.direct = new.target === Service
    }
    shared.service = Service
    const Constructor = shared.__getAsyncExternal('service', true).default
    expect(Constructor).toBe(shared.__getAsyncExternal('service', false))
    expect(Constructor()).toBe(Constructor)
    expect(Constructor.valueOf()).toBe(Constructor)
    const instance = new Constructor(7)
    expect(instance).toBeInstanceOf(Service)
    expect([instance.value, instance.direct]).toEqual([7, true])
  })

  it.each(['call', 'apply', 'bind', 'nativeCall'] as const)('restores a SDK view receiver for callable defaults via %s', (operation) => {
    const shared = loadAsyncExternal()
    const state = new WeakMap()
    const sdk = {}
    state.set(sdk, 42)
    shared.sdk = sdk
    shared.read = function () { return state.get(this) }
    const view = shared.__getAsyncExternal('sdk', true).default
    const read = shared.__getAsyncExternal('read', true).default
    const result = operation === 'call' ? read.call(view)
      : operation === 'apply' ? read.apply(view, [])
        : operation === 'bind' ? read.bind(view)()
          : Function.prototype.call.call(read, view)
    expect(result).toBe(42)
    expect(read.call(sdk)).toBe(42)
  })

  it('keeps native Function helpers unchanged, including readonly aliases', () => {
    const shared = loadAsyncExternal()
    shared.read = function () {}
    Object.defineProperty(shared.read, 'call', { value: Function.prototype.call })
    const read = shared.__getAsyncExternal('read', false)
    expect(read.call).toBe(Function.prototype.call)
    expect(read.apply).toBe(Function.prototype.apply)
    expect(read.bind).toBe(Function.prototype.bind)
    expect(Object.getOwnPropertyDescriptor(read, 'call')?.value).toBe(read.call)
  })

  it.each([false, true])('still treats a custom call API as a method (inherited=%s)', (inherited) => {
    const shared = loadAsyncExternal()
    const state = new WeakMap()
    const fn = function () {}
    const customCall = function (value: number) { return state.get(this) + value }
    if (inherited) {
      const prototype = Object.create(Function.prototype)
      prototype.call = customCall
      Object.setPrototypeOf(fn, prototype)
    } else {
      Object.defineProperty(fn, 'call', { value: customCall })
    }
    state.set(fn, 42)
    shared.read = fn
    expect(shared.__getAsyncExternal('read', false).call(1)).toBe(43)
  })

  it('does not require ordinary callable proxies to expose their prototype', () => {
    const shared = loadAsyncExternal()
    shared.sdk = {
      count: 42,
      read: new Proxy(function () { return this.count }, {
        getPrototypeOf () { throw new Error('opaque function') },
      }),
    }
    expect(shared.__getAsyncExternal('sdk', true).default.read()).toBe(42)
  })

  it('leaves real ESM defaults and primitive CommonJS defaults unchanged', () => {
    const shared = loadAsyncExternal()
    const value = { count: 1 }
    shared.esm = { __esModule: true, default: value }
    expect(shared.__getAsyncExternal('esm', true).default).toBe(value)
    expect(shared.__getAsyncExternal('esm', false).default).toBe(value)
    for (const primitive of [0, false, 'value', null]) {
      shared.primitive = primitive
      expect(shared.__getAsyncExternal('primitive', true).default).toBe(primitive)
    }
  })

  it.each([null, undefined])('rejects unknown cold CJS interop without guessing (type=%s)', (type) => {
    const shared = loadAsyncExternal()
    shared.__asyncExternalEsModules = { service: type }
    const reference = shared.__getAsyncExternal('service', false)
    expect(() => reference.__esModule).toThrow(/service.*sharedRuntimeSyncExtraPackages/)
    // Keeping a raw require reference and accessing it after activation remains supported.
    shared.service = { __esModule: true, default: () => 3 }
    expect(reference.__esModule).toBe(true)
    expect(reference.default()).toBe(3)
  })

  it('keeps known CommonJS interop and native namespace references available before activation', () => {
    const shared = loadAsyncExternal()
    shared.__asyncExternalEsModules = { service: false, dynamic: null }
    expect(shared.__getAsyncExternal('service', false).__esModule).toBe(false)
    expect(shared.__getAsyncExternal('dynamic', true).__esModule).toBe(true)
  })

  it('rejects unrecorded builtin async React members before activation while honoring recorded types', () => {
    const shared = loadAsyncExternal()
    expect(() => shared.__getAsyncExternal('react-reconciler', false).__esModule).toThrow(/react-reconciler/)
    expect(() => shared.__getAsyncExternal('scheduler', false).__esModule).toThrow(/scheduler/)

    const recorded = loadAsyncExternal()
    recorded.__asyncExternalEsModules = { 'react-reconciler': false, scheduler: true }
    expect(recorded.__getAsyncExternal('react-reconciler', false).__esModule).toBe(false)
    expect(recorded.__getAsyncExternal('scheduler', false).__esModule).toBe(true)
  })

  it.each(['freeze', 'seal', 'preventExtensions'] as const)('rejects Object.%s without poisoning the reference', (operation) => {
    const shared = loadAsyncExternal()
    shared.service = { count: 1 }
    const reference = shared.__getAsyncExternal('service', false)
    expect(() => Object[operation](reference)).toThrow()
    expect(Object.keys(reference)).toEqual(['count'])
    reference.count = 2
    expect(shared.service.count).toBe(2)
  })

  it.each([true, false])('explicitly rejects descriptor writes (configurable=%s)', (configurable) => {
    const shared = loadAsyncExternal()
    shared.service = { count: 1 }
    const reference = shared.__getAsyncExternal('service', false)
    expect(() => Object.defineProperty(reference, 'count', { value: 10, configurable }))
      .toThrow(/Object.defineProperty/)
    expect(reference.count).toBe(1)
    expect(shared.service.count).toBe(1)
  })
})
