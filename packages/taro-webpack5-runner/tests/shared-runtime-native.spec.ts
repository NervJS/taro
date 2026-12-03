import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

import { transformSync } from 'esbuild'
import { describe, expect, it } from 'vitest'

describe('native onShow event routing', () => {
  it.each([false, true])('keeps the originating event key when a handler changes the route (deferred=%s)', (deferred) => {
    const Current: any = { page: null, router: null }
    const frames: Array<() => void> = []
    const events: string[] = []
    const page = { route: 'page-a', options: {} }
    const runtime: any = {
      Current,
      incrementId: () => () => 'comp-a',
      getCurrentInstance: () => Current,
      getPageInstance: () => undefined,
      getOnShowEventKey: (route: string) => route + '-onShow',
      getOnReadyEventKey: () => '',
      getOnHideEventKey: () => '',
      addLeadingSlash: (route: string) => '/' + route,
      requestAnimationFrame: (fn: () => void) => frames.push(fn),
      eventCenter: { trigger: (key: string) => events.push(key) },
      safeExecute: () => { Current.router = { onShow: 'page-b-onShow' } },
    }
    const app = { mount: (_c: any, _id: any, _getCtx: any, done: () => void) => done() }
    const shared = { __nativeComponentApps: { pkg: app } }
    const module = { exports: {} as any }
    const source = transformSync(fs.readFileSync(path.resolve(__dirname, '../../taro-framework-react/src/runtime/connect-native.ts'), 'utf8'), {
      loader: 'ts', format: 'cjs', target: 'node18',
    }).code
    vm.runInNewContext(source, {
      module,
      exports: module.exports,
      process,
      wx: { shared },
      getCurrentPages: () => [page],
      require (name: string) {
        if (name === '@tarojs/runtime') return runtime
        if (name === '@tarojs/shared') return { EMPTY_OBJ: {}, hooks: {}, isUndefined: (v: any) => v === undefined }
        if (name === './connect') return { setReconciler () {} }
        if (name === './react-meta') return { reactMeta: {} }
        if (name === './utils') return {}
        throw new Error(name)
      },
    })
    const config = module.exports.createNativeComponentConfig(() => null, { createElement () {} }, {}, {
      isNativeShared: deferred, pkgId: 'pkg', globalKey: 'shared',
    })
    const ctx: any = { compId: 'comp-a' }
    config.pageLifetimes.show.call(ctx, {})
    if (deferred) config.attached.call(ctx)
    frames.forEach(fn => fn())
    expect(events).toEqual(['page-a-onShow'])
  })
})
