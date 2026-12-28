/** @jest-environment jsdom */
import * as React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'

import { createReactApp } from '../../packages/taro-framework-react/src/runtime/connect'
import { useDidShow, useLoad, useRouter, useUnload } from '../../packages/taro-framework-react/src/runtime/hooks'
import { createHotPageConfig } from '../../packages/taro-framework-react/src/runtime/hot-page'
import { reactMeta } from '../../packages/taro-framework-react/src/runtime/react-meta'
import { Current, document as taroDocument, eventCenter, getCurrentInstance, getPageInstance, removePageInstance, safeExecute, TaroRootElement } from '../../packages/taro-runtime'

import type { MpInstance, PageInstance } from '../../packages/taro-runtime'

jest.mock('../../packages/taro-runtime/src/dom-external', () => ({}))
jest.mock('../../packages/taro-runtime', () => {
  const runtime = jest.requireActual('../../packages/taro-runtime/src')
  return {
    ...runtime,
    createPageConfig: (component, ...args) => {
      const config = runtime.createPageConfig(component, ...args)
      return { ...config, component, onLoad: jest.fn(config.onLoad) }
    }
  }
})

test('updates mounted Alipay pages without replacing their native lifecycle callbacks', () => {
  reactMeta.R = React
  const container = document.createElement('div')
  const root = createRoot(container)
  const ref = jest.fn()
  const runtime = {}
  const register = (page, path = 'index') => createHotPageConfig(page, path, {}, {}, runtime)
  const original = register(() => 'first')
  const HotPage = (original as any).component
  class UpdatedPage extends React.Component {
    render () { return 'second' }
  }

  try {
    flushSync(() => root.render(React.createElement(HotPage, { forwardedRef: ref })))
    expect(container.textContent).toBe('first')
    flushSync(() => {
      expect(register(UpdatedPage).onLoad).toBe(original.onLoad)
    })
    expect(container.textContent).toBe('second')
    expect(ref).toHaveBeenCalledWith(expect.any(UpdatedPage))
    flushSync(() => { register(() => 'other', 'other') })
    expect(container.textContent).toBe('second')
    flushSync(() => { register(() => 'third') })
    expect(container.textContent).toBe('third')
    expect(original.onLoad).not.toHaveBeenCalled()
  } finally {
    root.unmount()
  }
})

test('updates share handlers on each registration without mutating earlier options', () => {
  const runtime = {}
  const register = (page, config = {}) => createHotPageConfig(page, 'index', {}, config, runtime)
  const plain = () => null
  const original = register(plain)
  expect(original).not.toHaveProperty('onShareAppMessage')
  expect(original).not.toHaveProperty('onShareTimeline')

  class SharedPage extends React.Component {
    static onShareAppMessage = jest.fn()
    onShareTimeline () {}
  }
  const shared = register(SharedPage)
  expect(shared.onShareAppMessage).toEqual(expect.any(Function))
  expect(shared.onShareTimeline).toEqual(expect.any(Function))
  expect(shared.onLoad).toBe(original.onLoad)

  const messageOnly = register(Object.assign(() => null, { enableShareAppMessage: true }))
  expect(messageOnly.onShareAppMessage).toBe(shared.onShareAppMessage)
  expect(messageOnly).not.toHaveProperty('onShareTimeline')
  const timelineOnly = register(plain, { enableShareTimeline: true })
  expect(timelineOnly).not.toHaveProperty('onShareAppMessage')
  expect(timelineOnly.onShareTimeline).toBe(shared.onShareTimeline)
  expect(register(plain)).toEqual(original)
  expect(shared.onShareTimeline).toEqual(expect.any(Function))
})

test('keeps mounted subscriptions across module reloads within the same Webpack runtime', () => {
  reactMeta.R = React
  const runtime = {}
  const container = document.createElement('div')
  const root = createRoot(container)
  const original = createHotPageConfig(() => null, 'index', {}, {}, runtime)
  try {
    flushSync(() => root.render(React.createElement((original as any).component)))
    jest.isolateModules(() => {
      const { createHotPageConfig: reload } = require('../../packages/taro-framework-react/src/runtime/hot-page')
      flushSync(() => {
        expect(reload(() => 'updated', 'index', {}, {}, runtime).onLoad).toBe(original.onLoad)
      })
      expect(container.textContent).toBe('updated')
      flushSync(() => {
        expect(reload(() => 'new app', 'index', {}, {}, {}).onLoad).not.toBe(original.onLoad)
      })
      expect(container.textContent).toBe('updated')
    })
  } finally {
    root.unmount()
  }
})

// Native onShow waits for the load promise before invoking the React hooks.
async function showPage (config: PageInstance, instance: MpInstance) {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  try {
    await React.act(async () => { config.onShow!.call(instance) })
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous
  }
}

// Mount through Taro's PageWrapper so refs, lifecycle hooks and error recovery run together.
function mountPage (Page, strict = false) {
  const runtime = {}
  const container = document.createElement('div')
  const root = createRoot(container)
  const register = component => createHotPageConfig(component, 'index', {}, {}, runtime)
  const original = register(Page)
  const instance = {} as MpInstance
  // Use a DOM host element for the mini-program renderer's root tag in jsdom.
  const react = {
    ...React,
    createElement: ((type, ...args) => React.createElement(type === 'root' ? 'div' : type, ...args)) as typeof React.createElement
  }
  class App extends React.Component<React.PropsWithChildren> {
    render () {
      return strict ? React.createElement(React.StrictMode, null, this.props.children) : this.props.children
    }
  }
  flushSync(() => createReactApp(App, react, { createRoot: () => root }, {}))
  // Let the native onLoad bind the page context to the mini-program root.
  const roots = new Map<string, TaroRootElement>()
  const lookup = jest.spyOn(taroDocument, 'getElementById').mockImplementation(id => {
    if (!id) {
      return null
    }
    if (!roots.has(id)) {
      const pageRoot = new TaroRootElement()
      pageRoot.performUpdate = jest.fn()
      roots.set(id, pageRoot)
    }
    return roots.get(id)!
  })
  flushSync(() => original.onLoad!.call(instance, { orderId: '42' }))
  const id = instance.$taroPath
  return {
    container,
    id,
    instance,
    onLoad: original.onLoad,
    show () {
      return showPage(original, instance)
    },
    hide () {
      original.onHide!.call(instance)
    },
    unload () {
      flushSync(() => original.onUnload!.call(instance))
    },
    async openOther () {
      const other = createHotPageConfig(() => null, 'other', {}, {}, runtime)
      const next = {} as MpInstance
      flushSync(() => other.onLoad!.call(next, { orderId: '99' }))
      await showPage(other, next)
      return () => flushSync(() => other.onUnload!.call(next))
    },
    update (next) {
      flushSync(() => {
        expect(register(next).onLoad).toBe(original.onLoad)
      })
    },
    unmount () {
      lookup.mockRestore()
      root.unmount()
      roots.forEach((_, id) => removePageInstance(id))
      Current.app = Current.page = Current.router = null
    }
  }
}

test('restores useLoad data after replacing a mounted page without another native onLoad', () => {
  const load = jest.fn()
  const createPage = (version: string) => function Index () {
    const [title, setTitle] = React.useState('')
    useLoad(params => {
      load(version, params, getCurrentInstance().router?.params.orderId)
      setTitle('订单详情')
    })
    return React.createElement('span', { className: version }, title)
  }

  const page = mountPage(createPage('v1'))
  try {
    expect(page.container.innerHTML).toContain('<span class="v1">订单详情</span>')
    // The page being updated may no longer be the current page.
    Current.page = null
    Current.router = null
    const updated = createPage('v2')
    page.update(updated)
    expect(page.container.innerHTML).toContain('<span class="v2">订单详情</span>')
    page.update(updated)
    expect(Current.page).toBeNull()
    expect(Current.router).toBeNull()
    expect(page.onLoad).toHaveBeenCalledTimes(1)
    expect(load.mock.calls).toEqual([
      ['v1', expect.objectContaining({ orderId: '42' }), '42'],
      ['v2', expect.objectContaining({ orderId: '42' }), '42']
    ])
  } finally {
    page.unmount()
  }
})

test('keeps the hidden page router and restores the foreground context after a hot update', async () => {
  const load = jest.fn()
  const show = jest.fn()
  const createPage = (version: string) => function Order () {
    const router = useRouter()
    useLoad(params => {
      const { page, router } = getCurrentInstance()
      load(version, params.orderId, router?.params.orderId, page)
    })
    useDidShow(() => show(version))
    return React.createElement('span', { className: version }, router?.params.orderId as string)
  }

  const page = mountPage(createPage('v1'))
  try {
    await page.show()
    page.hide()
    const closeOther = await page.openOther()
    const { page: foreground, router } = Current
    expect(router?.params.orderId).toBe('99')
    page.update(createPage('v2'))
    expect(page.container.innerHTML).toContain('<span class="v2">42</span>')
    expect(load).toHaveBeenLastCalledWith('v2', '42', '42', page.instance)
    expect(Current.page).toBe(foreground)
    expect(Current.router).toBe(router)
    expect(show.mock.calls).toEqual([['v1']])
    closeOther()
    await page.show()
    expect(page.container.innerHTML).toContain('<span class="v2">42</span>')
    expect(show.mock.calls).toEqual([['v1'], ['v2']])
  } finally {
    page.unmount()
  }
})

test.each([false, true])('unsubscribes each replaced page and unloads the last page once (old unload throws: %s)', unloadFails => {
  const failure = new Error('old unload failed')
  const error = jest.spyOn(console, 'error').mockImplementation(() => {})
  const refresh = jest.fn()
  const lifecycle = jest.fn()
  // Each version subscribes before the next replacement.
  const createPage = (version: string) => function Order () {
    const onRefresh = React.useCallback(() => refresh(version), [])
    useLoad(() => {
      lifecycle('load', version)
      eventCenter.on('refreshOrder', onRefresh)
    })
    useUnload(() => {
      if (unloadFails && version === 'v2') {
        throw failure
      }
    })
    useUnload(() => {
      lifecycle('unload', version)
      eventCenter.off('refreshOrder', onRefresh)
    })
    return version
  }

  const page = mountPage(createPage('v1'))
  try {
    page.update(createPage('v2'))
    page.update(createPage('v3'))
    expect(page.container.textContent).toBe('v3')
    if (unloadFails) {
      expect(error).toHaveBeenCalledWith(failure)
    }
    eventCenter.trigger('refreshOrder')
    expect(refresh.mock.calls).toEqual([['v3']])
    page.unload()
    eventCenter.trigger('refreshOrder')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(lifecycle.mock.calls).toEqual([
      ['load', 'v1'], ['unload', 'v1'],
      ['load', 'v2'], ['unload', 'v2'],
      ['load', 'v3'], ['unload', 'v3']
    ])
  } finally {
    eventCenter.off('refreshOrder')
    page.unmount()
    error.mockRestore()
  }
})

test.each([false, true])('unsubscribes pages that fail to render after useLoad (StrictMode: %s)', strict => {
  const refresh = jest.fn()
  const unload = jest.fn()
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  const error = jest.spyOn(console, 'error').mockImplementation(() => {})

  // The load hook succeeds, then its state update triggers a failing render.
  const createPage = (version: string) => function Order () {
    const [title, setTitle] = React.useState('')
    const onRefresh = React.useCallback(() => refresh(version), [])
    useLoad(() => {
      eventCenter.on('refreshOrder', onRefresh)
      setTitle('订单详情')
    })
    useUnload(() => {
      unload(version)
      eventCenter.off('refreshOrder', onRefresh)
    })
    if (title && (version === 'v2' || version === 'v3')) {
      throw new Error(version)
    }
    return title
  }

  const page = mountPage(createPage('v1'), strict)
  try {
    const root = page.container.firstElementChild
    expect(root?.textContent).toBe('订单详情')
    for (const version of ['v2', 'v3']) {
      page.update(createPage(version))
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ message: version }))
      expect(unload).toHaveBeenLastCalledWith(version)
      eventCenter.trigger('refreshOrder')
      expect(refresh).not.toHaveBeenCalled()
    }
    page.update(createPage('v4'))
    expect(page.onLoad).toHaveBeenCalledTimes(1)
    // The mini-program instance keeps its original root as the setData target.
    expect(page.container.firstElementChild).toBe(root)
    expect(root?.textContent).toBe('订单详情')
    eventCenter.trigger('refreshOrder')
    expect(refresh.mock.calls).toEqual([['v4']])
    page.unload()
    eventCenter.trigger('refreshOrder')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(unload.mock.calls).toEqual([['v1'], ['v2'], ['v3'], ['v4']])
  } finally {
    eventCenter.off('refreshOrder')
    page.unmount()
    warn.mockRestore()
    error.mockRestore()
  }
})

test.each([
  { hook: 'useLoad', unloadFails: false, strict: false },
  { hook: 'useDidShow', unloadFails: false, strict: false },
  { hook: 'useLoad', unloadFails: true, strict: false },
  { hook: 'useLoad', unloadFails: false, strict: true }
])('cleans up when $hook throws during a hot update (unloadFails=$unloadFails, StrictMode=$strict)', async ({ hook, unloadFails, strict }) => {
  const failure = new Error(hook)
  const firstError = new Error('first unload failed')
  const unloadError = new Error('unload failed')
  const refresh = jest.fn()
  const unload = jest.fn()
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  const error = jest.spyOn(console, 'error').mockImplementation(() => {})

  // A failing replacement must release subscriptions before React detaches its hooks.
  function BrokenPage () {
    useLoad(() => {
      eventCenter.on('refreshOrder', refresh)
      if (hook === 'useLoad') {
        throw failure
      }
    })
    useDidShow(() => { throw failure })
    useUnload(() => {
      if (unloadFails) {
        throw firstError
      }
    })
    useUnload(() => {
      eventCenter.off('refreshOrder', refresh)
      unload()
      if (unloadFails) {
        throw unloadError
      }
    })
    return null
  }

  const page = mountPage(() => 'initial', strict)
  try {
    await page.show()
    page.update(BrokenPage)
    expect(warn).toHaveBeenCalledWith(failure)
    if (unloadFails) {
      expect(error).toHaveBeenCalledWith(firstError)
      expect(error).toHaveBeenCalledWith(unloadError)
    }
    eventCenter.trigger('refreshOrder')
    expect(refresh).not.toHaveBeenCalled()
    page.update(() => 'fixed')
    expect(page.container.textContent).toBe('fixed')
    page.unload()
    expect(unload).toHaveBeenCalledTimes(1)
  } finally {
    eventCenter.off('refreshOrder', refresh)
    page.unmount()
    warn.mockRestore()
    error.mockRestore()
  }
})

test('pairs load and unload once per version under StrictMode, including class pages', () => {
  const calls = jest.fn()
  function First () {
    useLoad(() => calls('first load'))
    useUnload(() => calls('first unload'))
    return null
  }
  class Second extends React.Component {
    onLoad () { calls('second load') }
    onUnload () { calls('second unload') }
    render () { return null }
  }

  const page = mountPage(First, true)
  try {
    page.update(Second)
    page.update(Second)
    page.update(First)
    page.unload()
    expect(calls.mock.calls.flat()).toEqual([
      'first load', 'first unload', 'second load', 'second unload', 'first load', 'first unload'
    ])
  } finally {
    page.unmount()
  }
})

test('replays useDidShow only after the native page has been shown', async () => {
  const show = jest.fn()
  const createPage = (version: string) => function Index () {
    const [title, setTitle] = React.useState('')
    useDidShow(() => {
      show(version)
      setTitle('订单详情')
    })
    return React.createElement('span', { className: version }, title)
  }

  const page = mountPage(createPage('initial'))
  try {
    page.update(createPage('v1'))
    expect(show).not.toHaveBeenCalled()
    await page.show()
    expect(page.container.innerHTML).toContain('<span class="v1">订单详情</span>')
    const updated = createPage('v2')
    page.update(updated)
    page.update(updated)
    expect(page.container.innerHTML).toContain('<span class="v2">订单详情</span>')
    expect(show.mock.calls).toEqual([['v1'], ['v2']])
  } finally {
    page.unmount()
  }
})

test('uses the latest config for new instances without changing an already loaded page', () => {
  const runtime = {}
  const Page = () => null
  const register = config => createHotPageConfig(Page, 'index', {}, config, runtime)
  const first: Partial<MpInstance> = {}
  const second: Partial<MpInstance> = {}
  Current.app = { mount: jest.fn() }
  try {
    const original = register({ navigationBarTitleText: 'old', enableShareTimeline: true })
    original.onLoad!.call(first, {})
    const updated = register({ navigationBarTitleText: 'new' })
    expect(updated.onLoad).toBe(original.onLoad)
    updated.onLoad!.call(second, {})
    expect(second.config).toEqual({ navigationBarTitleText: 'new' })
    expect(first.config).toEqual({ navigationBarTitleText: 'old', enableShareTimeline: true })
  } finally {
    Current.app = Current.page = Current.router = null
  }
})

test('replaces the class instance before registering hooks for a function page', () => {
  const oldShow = jest.fn()
  const newShow = jest.fn()
  class First extends React.Component {
    componentDidShow = oldShow
    render () { return null }
  }
  class Second extends First {}
  function Updated () {
    useDidShow(newShow)
    return null
  }
  const page = mountPage(First)
  try {
    expect(getPageInstance(page.id)).toBeInstanceOf(First)
    page.update(Second)
    expect(getPageInstance(page.id)).toBeInstanceOf(Second)
    page.update(Updated)
    safeExecute(page.id, 'onShow')
    expect(oldShow).not.toHaveBeenCalled()
    expect(newShow).toHaveBeenCalledTimes(1)

    const Forwarded = React.forwardRef<First>(function ForwardedPage (_, ref) {
      return React.createElement(First, { ref })
    })
    page.update(Forwarded)
    expect(getPageInstance(page.id)).toBeInstanceOf(First)
    page.update(Updated)
    safeExecute(page.id, 'onShow')
    expect(oldShow).not.toHaveBeenCalled()
    expect(newShow).toHaveBeenCalledTimes(2)
  } finally {
    page.unmount()
  }
})

test('recovers a failed page on the next update without replacing the native page', () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  const error = jest.spyOn(console, 'error').mockImplementation(() => {})
  const page = mountPage(() => 'first')
  try {
    expect(page.container.textContent).toBe('first')
    page.update(() => { throw new Error('broken page') })
    expect(page.container.textContent).toBe('')
    page.update(() => { throw new Error('still broken') })
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ message: 'still broken' }))
    page.update(() => 'fixed')
    expect(page.container.textContent).toBe('fixed')
    page.update(() => 'next')
    expect(page.container.textContent).toBe('next')
  } finally {
    page.unmount()
    warn.mockRestore()
    error.mockRestore()
  }
})

test('stops waiting for a hot update when a failed page unmounts', () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  const error = jest.spyOn(console, 'error').mockImplementation(() => {})
  const page = mountPage(() => { throw new Error('failed on mount') })
  page.unmount()
  const setState = jest.spyOn(React.Component.prototype, 'setState')
  try {
    page.update(() => 'fixed')
    expect(setState).not.toHaveBeenCalled()
  } finally {
    setState.mockRestore()
    warn.mockRestore()
    error.mockRestore()
  }
})
