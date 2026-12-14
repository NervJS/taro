/** @jest-environment jsdom */
import * as React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'

import { createReactApp } from '../../packages/taro-framework-react/src/runtime/connect'
import { useDidShow, useLoad } from '../../packages/taro-framework-react/src/runtime/hooks'
import { createHotPageConfig } from '../../packages/taro-framework-react/src/runtime/hot-page'
import { reactMeta } from '../../packages/taro-framework-react/src/runtime/react-meta'
import { Current, document as taroDocument, getPageInstance, removePageInstance, safeExecute, TaroRootElement } from '../../packages/taro-runtime'

import type { MpInstance } from '../../packages/taro-runtime'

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

// Mount through Taro's PageWrapper so refs, lifecycle hooks and error recovery run together.
function mountPage (Page) {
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
    render () { return this.props.children }
  }
  flushSync(() => createReactApp(App, react, { createRoot: () => root }, {}))
  // Let the native onLoad bind the page context to the mini-program root.
  const pageRoot = new TaroRootElement()
  pageRoot.performUpdate = jest.fn()
  const lookup = jest.spyOn(taroDocument, 'getElementById').mockReturnValue(pageRoot)
  flushSync(() => original.onLoad!.call(instance, { orderId: '42' }))
  const id = instance.$taroPath
  return {
    container,
    id,
    onLoad: original.onLoad,
    update (next) {
      flushSync(() => {
        expect(register(next).onLoad).toBe(original.onLoad)
      })
    },
    unmount () {
      lookup.mockRestore()
      root.unmount()
      removePageInstance(id)
      Current.app = Current.page = Current.router = null
    }
  }
}

test('restores useLoad data after replacing a mounted page without another native onLoad', () => {
  const load = jest.fn()
  const createPage = (version: string) => function Index () {
    const [title, setTitle] = React.useState('')
    useLoad(params => {
      load(version, params)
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
    expect(page.onLoad).toHaveBeenCalledTimes(1)
    expect(load.mock.calls).toEqual([
      ['v1', expect.objectContaining({ orderId: '42' })],
      ['v2', expect.objectContaining({ orderId: '42' })]
    ])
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
