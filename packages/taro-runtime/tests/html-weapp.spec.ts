// Register Skyline components before the HTML parser builds its tag map.
import '../../taro-platform-weapp/src/runtime'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { updateProps } from '../../taro-react/src/props'
import { Current, document, options, TaroRootElement } from '../src'

import type { MpInstance } from '../src'

describe('WeChat innerHTML', () => {
  afterEach(() => {
    Current.page = null
    options.html!.renderHTMLTag = false
  })

  test('renders HTML spans as inline text in WebView', () => {
    Current.page = { renderer: 'webview' }
    const view = document.createElement('view')
    updateProps(view, {}, {
      dangerouslySetInnerHTML: { __html: '<div>Pay <span class="price" style="color:red">10</span> <SPAN>USD</SPAN></div>' }
    })

    const [div] = view.children
    expect(div.children.map(el => el.nodeName)).toEqual(['text', 'text'])
    expect(div.children[0].className).toBe('h5-span price')
    expect(div.children[0].style.cssText).toBe('color: red;')
    expect(div.textContent).toBe('Pay 10 USD')
  })

  test('defaults to inline text without a page and keeps native components', () => {
    const view = document.createElement('view')
    view.innerHTML = '<span>label</span><canvas></canvas>'
    expect(view.children.map(el => el.nodeName)).toEqual(['text', 'canvas'])
  })

  test('keeps the native span on Skyline pages', () => {
    Current.page = { renderer: 'skyline' }
    const view = document.createElement('view')
    view.innerHTML = '<span>label</span>'
    expect(view.firstChild?.nodeName).toBe('span')
  })

  test.each([
    { owner: 'skyline', current: 'webview', expected: 'span' },
    { owner: 'skyline', current: null, expected: 'span' },
    { owner: 'webview', current: 'skyline', expected: 'text' },
    { owner: undefined, current: 'skyline', expected: 'text' }
  ] as const)('uses the owning page ($owner) when the current renderer is $current', ({ owner, current, expected }) => {
    const root = new TaroRootElement()
    root.performUpdate = vi.fn()
    root.ctx = { renderer: owner } as MpInstance
    const view = document.createElement('view')
    root.appendChild(view)

    Current.page = current ? { renderer: current } : null
    view.innerHTML = '<div><span>nested</span></div>'
    view.insertAdjacentHTML('beforeend', '<span>added</span>')

    expect(view.children[0].firstChild?.nodeName).toBe(expected)
    expect(view.lastChild?.nodeName).toBe(expected)
  })

  test('respects renderHTMLTag on WebView pages', () => {
    Current.page = { renderer: 'webview' }
    options.html!.renderHTMLTag = true
    const view = document.createElement('view')
    view.innerHTML = '<span>label</span>'
    expect(view.firstChild?.nodeName).toBe('span')
  })
})
