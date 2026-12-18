// Register Skyline components before the HTML parser builds its tag map.
import '../../taro-platform-weapp/src/runtime'

import { Shortcuts } from '@tarojs/shared'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { updateProps } from '../../taro-react/src/props'
import { Current, document, getComponentsAlias, hydrate, options, TaroRootElement } from '../src'
import { cloneNode, insertAdjacentHTML } from '../src/dom-external/node'

import type { MpInstance, TaroElement } from '../src'

const pageCases = [
  { owner: 'skyline', current: 'webview', expected: 'span' },
  { owner: 'skyline', current: null, expected: 'span' },
  { owner: 'webview', current: 'skyline', expected: 'text' },
  { owner: undefined, current: 'skyline', expected: 'text' }
] as const

function createRoot (renderer: MpInstance['renderer']) {
  const root = new TaroRootElement()
  root.performUpdate = vi.fn()
  root.ctx = { renderer } as MpInstance
  return root
}

function expectSpanWithImage (span: TaroElement, expected: 'span' | 'text') {
  expect(span.nodeName).toBe(expected)
  expect(span.tagName).toBe(expected.toUpperCase())
  expect(span.lastChild?.nodeName).toBe('image')
  const alias = getComponentsAlias()[expected === 'text' ? 'static-text' : 'span']
  expect(hydrate(span)[Shortcuts.NodeName]).toBe(alias._num)
}

describe('WeChat innerHTML', () => {
  afterEach(() => {
    Current.page = null
    options.html!.renderHTMLTag = false
    delete options.html!.transformElement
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

  test.each(pageCases)('uses $owner for HTML set before mounting (current: $current)', ({ owner, current, expected }) => {
    const root = createRoot(owner)
    Current.page = current ? { renderer: current } : null

    const view = document.createElement('view')
    updateProps(view, {}, {
      dangerouslySetInnerHTML: { __html: '<span>10<img src="local.png"></span>' }
    })
    const span = view.children[0]
    root.appendChild(view)

    expect(view.firstChild).toBe(span)
    expectSpanWithImage(span, expected)
  })

  test('follows the owning page when a nested span is mounted before its context is bound or moved', () => {
    const root = new TaroRootElement()
    root.performUpdate = vi.fn()
    const view = document.createElement('view')
    insertAdjacentHTML.call(view, 'beforeend', '<div><SPAN>label</SPAN></div>')
    root.appendChild(view)
    const span = view.children[0].children[0]
    expect(span.nodeName).toBe('text')
    root.ctx = { renderer: 'skyline' } as MpInstance
    expect(span.nodeName).toBe('span')
    expect(span.tagName).toBe('SPAN')

    createRoot('webview').appendChild(view)
    expect(view.children[0].firstChild).toBe(span)
    expect(span.nodeName).toBe('text')
    expect(span.tagName).toBe('TEXT')
  })

  test.each([
    { from: 'webview', to: 'skyline', expected: 'span' },
    { from: 'skyline', to: 'webview', expected: 'text' }
  ] as const)('resolves cloned HTML spans from $from on $to', ({ from, to, expected }) => {
    Current.page = { renderer: to }
    const view = document.createElement('view')
    view.innerHTML = '<span>10<img src="local.png"></span>'
    const source = createRoot(from)
    source.appendChild(view)
    const original = view.children[0]
    const sourceName = original.nodeName

    const copy = cloneNode.call(view, true)
    const span = copy.children[0]
    expect(span.nodeName).toBe(sourceName)
    createRoot(to).appendChild(copy)
    expectSpanWithImage(span, expected)
    expect(original.nodeName).toBe(sourceName)

    const shallow = cloneNode.call(span)
    expect(shallow.nodeName).toBe(expected)
    source.appendChild(shallow)
    expect(shallow.nodeName).toBe(sourceName)
    expect(shallow.firstChild).toBeNull()
  })

  test('preserves explicit span names assigned by transformElement', () => {
    options.html!.transformElement = el => {
      el.nodeName = 'view'
      el.tagName = 'VIEW'
      return el
    }
    const view = document.createElement('view')
    view.innerHTML = '<span>label</span>'
    createRoot('skyline').appendChild(view)
    expect(view.children[0].nodeName).toBe('view')
    expect(view.children[0].tagName).toBe('VIEW')
  })

  test.each([
    { name: 'text', expected: 'text' },
    { name: undefined, expected: 'span' }
  ])('preserves the custom tagName and resolves the cloned nodeName to $expected', ({ name, expected }) => {
    options.html!.transformElement = el => {
      if (name) el.nodeName = name
      el.tagName = 'LABEL'
      return el
    }
    const view = document.createElement('view')
    view.innerHTML = '<span>label</span>'
    const copy = cloneNode.call(view, true)
    createRoot('skyline').appendChild(copy)
    expect(copy.children[0].nodeName).toBe(expected)
    expect(copy.children[0].tagName).toBe('LABEL')
  })

  test.each(pageCases)('uses $owner for HTML set after mounting (current: $current)', ({ owner, current, expected }) => {
    const root = createRoot(owner)
    const view = document.createElement('view')
    root.appendChild(view)

    Current.page = current ? { renderer: current } : null
    view.innerHTML = '<div><span>nested</span></div>'
    insertAdjacentHTML.call(view, 'beforeend', '<span>added</span>')

    expect(view.children[0].firstChild?.nodeName).toBe(expected)
    expect(view.lastChild?.nodeName).toBe(expected)
  })

  test('respects renderHTMLTag on WebView pages', () => {
    Current.page = { renderer: 'webview' }
    options.html!.renderHTMLTag = true
    const view = document.createElement('view')
    view.innerHTML = '<span>label</span>'
    expect(view.firstChild?.nodeName).toBe('span')
    const copy = cloneNode.call(view, true)
    createRoot('webview').appendChild(copy)
    expect(copy.firstChild?.nodeName).toBe('span')
  })
})
