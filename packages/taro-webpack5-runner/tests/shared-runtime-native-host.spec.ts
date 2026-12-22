import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

import { transformSync } from 'esbuild'
import { describe, expect, it, vi } from 'vitest'

function createConfig (shared: any, useReference = true) {
  const Current: any = { page: null, router: null }
  const elements = new Map<string, any>()
  const runtime = {
    Current,
    incrementId: () => { let id = 0; return () => 'comp-' + ++id },
    getPageInstance: () => undefined,
    getCurrentInstance: () => Current,
    removePageInstance: vi.fn(),
    safeExecute: vi.fn(),
    requestAnimationFrame: () => {},
    getOnShowEventKey: () => 'show',
    getOnReadyEventKey: () => 'ready',
    getOnHideEventKey: () => 'hide',
    addLeadingSlash: (value: string) => '/' + value,
    eventCenter: { trigger () {} },
    document: {
      body: { appendChild () {} },
      getElementById: (id: string) => elements.get(id),
      createElement: (id: string) => { const node = { id, appendChild () {} }; elements.set(id, node); return node },
    },
  }
  class Component {
    state: any = {}
    setState (update: any, callback: any) { Object.assign(this.state, typeof update === 'function' ? update(this.state) : update); callback?.() }
  }
  const react = {
    Component,
    createElement: (type: any, props: any) => ({ type, props }),
    createRef: () => ({ current: null }),
    createContext: () => ({ Provider: {} }),
  }
  const reactDOM = { render: vi.fn((element: any) => { const Entry = element.type; const entry = new Entry(); entry.componentDidMount() }) }
  const module = { exports: {} as any }
  vm.runInNewContext(transformSync(fs.readFileSync(path.resolve(__dirname, '../../taro-framework-react/src/runtime/connect-native.ts'), 'utf8'), {
    loader: 'ts', format: 'cjs', target: 'node18',
  }).code, {
    module,
    exports: module.exports,
    process,
    miniHost: { shared },
    ...(useReference ? { wx: { shared: { __nativeComponentApps: { pkg: { mount () { throw new Error('wrong shared object') } } } } } } : { wx: { shared } }),
    getCurrentPages: () => [{ route: 'page', options: {} }],
    require (name: string) {
      if (name === '@tarojs/runtime') return runtime
      if (name === '@tarojs/shared') return { EMPTY_OBJ: {}, hooks: {}, isUndefined: (value: any) => value === undefined }
      if (name === './connect') return { setReconciler () {} }
      if (name === './react-meta') return { reactMeta: { PageContext: { Provider: {} } } }
      if (name === './utils') return { isClassComponent: () => false, exposeSharedAppChildren () {} }
      throw new Error(name)
    },
  })
  const config = module.exports.createNativeComponentConfig(() => null, react, reactDOM, {
    isNativeShared: true, pkgId: 'pkg', globalKey: 'shared',
  }, useReference ? shared : undefined)
  return { config, reactDOM, runtime }
}

describe('shared native host object', () => {
  it.each([false, true])('registers, mounts and unmounts in the same shared object (reference=%s)', (useReference) => {
    const shared: any = { __nativeComponentApps: {} }
    const { config, runtime } = createConfig(shared, useReference)
    const ctx: any = {}
    config.created.call(ctx)
    const entry = shared.__nativeComponentApps.pkg
    expect(entry).toBeDefined()
    const mount = vi.spyOn(entry, 'mount')
    config.attached.call(ctx)
    expect(mount).toHaveBeenCalledTimes(1)
    expect(entry.state.components).toHaveLength(1)
    config.detached.call(ctx)
    expect(entry.state.components).toHaveLength(0)
    expect(runtime.removePageInstance).toHaveBeenCalledWith(ctx.compId)
  })

  it('queues, replays and cancels deferred mounts using the custom shared reference', () => {
    const shared: any = { __nativeComponentApps: {} }
    const { config, runtime } = createConfig(shared)
    const live: any = {}; const removed: any = {}
    config.attached.call(live)
    config.ready.call(live)
    config.pageLifetimes.show.call(live, {})
    config.attached.call(removed)
    expect(shared.__nativeCompQueue).toHaveLength(2)
    config.detached.call(removed)
    expect(shared.__nativeCompQueue).toHaveLength(1)
    shared.__flushNativeCompQueue()
    expect(shared.__nativeCompQueue).toHaveLength(0)
    expect(shared.__nativeComponentApps.pkg.state.components.map((item: any) => item.compId)).toEqual([live.compId])
    expect(runtime.safeExecute).toHaveBeenCalledWith(live.compId, 'onReady')
    expect(runtime.safeExecute).toHaveBeenCalledWith(live.compId, 'onShow', {})
    config.detached.call(live)
    expect(shared.__nativeComponentApps.pkg.state.components).toHaveLength(0)
  })
})
