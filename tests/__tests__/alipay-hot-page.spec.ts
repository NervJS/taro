/** @jest-environment jsdom */
import * as React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'

import { createHotPageConfig } from '../../packages/taro-framework-react/src/runtime/hot-page'
import { reactMeta } from '../../packages/taro-framework-react/src/runtime/react-meta'

jest.mock('../../packages/taro-runtime', () => ({
  createPageConfig: (component, path) => ({ component, path, onLoad: jest.fn() })
}))

test('updates mounted Alipay pages without replacing their native lifecycle callbacks', () => {
  reactMeta.R = React
  const container = document.createElement('div')
  const root = createRoot(container)
  const ref = jest.fn()
  const register = (page, path = 'index') => createHotPageConfig(page, path, {}, {})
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
