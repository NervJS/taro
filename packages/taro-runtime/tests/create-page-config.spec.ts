import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { createPageConfig, Current, eventSource, TaroRootElement } from '../src/index'

import type { MpInstance, PageContext } from '../src/index'

describe('createPageConfig', () => {
  const roots: TaroRootElement[] = []
  let finishMount: () => void

  beforeEach(() => {
    vi.useFakeTimers()
    Current.app = {
      // Let the test complete the native mount separately from onLoad.
      mount (_component, id, done) {
        const root = new TaroRootElement()
        root.id = id
        root.performUpdate = vi.fn()
        roots.push(root)
        finishMount = done
      },
      unmount (_id, done) {
        done?.()
      }
    }
  })

  afterEach(() => {
    roots.forEach(root => eventSource.removeNode(root))
    roots.length = 0
    Current.app = Current.page = Current.router = null
    vi.useRealTimers()
  })

  test('tracks the mounted page and its latest visible router until unload', async () => {
    const contexts = new Map<string, PageContext>()
    const config = createPageConfig({}, 'orders', {}, undefined, contexts)
    const page = { route: 'orders' } as MpInstance
    const options = { from: 'share' }

    config.onLoad!.call(page, { orderId: '42' })
    const router = Current.router
    expect(page.config).toEqual({})
    expect(contexts.size).toBe(0)
    finishMount()
    const context = contexts.get(page.$taroPath)!
    expect(context.page).toBe(page)
    expect(context.router).toBe(router)
    expect(context.showOptions).toBeUndefined()

    config.onShow!.call(page, options)
    await Promise.resolve()
    expect(context.router).toBe(Current.router)
    expect(context.router).not.toBe(router)
    expect(context.router.params.orderId).toBe('42')
    expect(context.showOptions).toBe(options)

    config.onHide!.call(page)
    expect(context.showOptions).toBeUndefined()
    expect(contexts.get(page.$taroPath)).toBe(context)
    config.onUnload!.call(page)
    expect(contexts.size).toBe(0)
  })

  test('reads updated config for a new instance without overwriting the same route in the background', () => {
    const contexts = new Map<string, PageContext>()
    let options = { navigationBarTitleText: 'old', enableShareTimeline: true }
    const config = createPageConfig({}, 'orders', {}, () => options, contexts)
    const first = {} as MpInstance
    const second = {} as MpInstance

    expect(config.onShareTimeline).toBeTypeOf('function')
    expect(config.onShareAppMessage).toBeUndefined()
    config.onLoad!.call(first, { orderId: '42' })
    finishMount()
    config.onHide!.call(first)
    options = { navigationBarTitleText: 'new', enableShareTimeline: false }
    config.onLoad!.call(second, { orderId: '99' })
    finishMount()

    expect(first.config.navigationBarTitleText).toBe('old')
    expect(second.config).toBe(options)
    expect(contexts.get(second.$taroPath)?.router.params.orderId).toBe('99')
    config.onUnload!.call(second)
    expect(contexts.has(second.$taroPath)).toBe(false)
    expect(contexts.get(first.$taroPath)?.router.params.orderId).toBe('42')
    config.onUnload!.call(first)
    expect(contexts.size).toBe(0)
  })

  test('keeps static page configs working without hot update contexts', async () => {
    const options = { enableShareAppMessage: true }
    const config = createPageConfig({}, 'orders', {}, options)
    const page = {} as MpInstance

    expect(config.onShareAppMessage).toBeTypeOf('function')
    expect(config.onShareTimeline).toBeUndefined()
    config.onLoad!.call(page, { orderId: '42' })
    finishMount()
    expect(page.config).toBe(options)
    config.onShow!.call(page)
    await Promise.resolve()
    expect(Current.page).toBe(page)
    expect(Current.router?.params.orderId).toBe('42')
    config.onHide!.call(page)
    expect(Current.page).toBeNull()
    expect(Current.router).toBeNull()
    config.onUnload!.call(page)
  })
})
