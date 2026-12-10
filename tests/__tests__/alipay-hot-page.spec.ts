/** @jest-environment jsdom */
import * as React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'

import { createHotPageConfig } from '../../packages/taro-framework-react/src/runtime/hot-page'
import { reactMeta } from '../../packages/taro-framework-react/src/runtime/react-meta'

jest.mock('../../packages/taro-runtime', () => ({
  createPageConfig: (component, path) => ({
    component,
    path,
    onLoad: jest.fn(),
    ...(component.enableShareAppMessage && { onShareAppMessage: jest.fn() }),
    ...(component.enableShareTimeline && { onShareTimeline: jest.fn() })
  })
}))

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
