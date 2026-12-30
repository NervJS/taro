import { scrollIntoViewWithOffset } from '@tarojs/shared'
import { fireEvent, render } from '@testing-library/react'
import React from 'react'

import { attachProps } from '../../taro-components-library-react/src/react-component-lib/utils/attachProps'
import ScrollView from '../src/components/scroll-view'

describe('controlled anchor scrolling', () => {
  let scrollTo: jest.Mock
  let nativeScrollIntoView: jest.Mock
  const originalIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo')
  function mockStyle (read: (element: Element) => Partial<CSSStyleDeclaration>) {
    jest.spyOn(window, 'getComputedStyle').mockImplementation(element => read(element) as CSSStyleDeclaration)
  }

  beforeEach(() => {
    jest.useFakeTimers()
    scrollTo = jest.fn()
    nativeScrollIntoView = jest.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: nativeScrollIntoView })
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, writable: true, value: scrollTo })
    jest.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function () {
      return { length: this.closest('[data-hidden="true"]') ? 0 : 1 } as DOMRectList
    })
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      const parent = this.id === 'anchor' && this.parentElement
      return { top: parent ? 150 - parent.scrollTop : 0, left: parent ? -parent.scrollLeft : 0, width: 100, height: 20 } as DOMRect
    })
  })
  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollTo', original)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
    if (originalIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalIntoView)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  })

  it.each([
    { offset: 0, change: 'resize' }, { offset: 20, change: 'resize' },
    { offset: 0, change: 'enable X and resize' }, { offset: 0, change: 'move target' },
    { offset: 0, change: 'hide container' }, { offset: 20, change: 'hide target' },
    { offset: 0, change: 'hide and reflow' }, { offset: 0, change: 'hide and enable X' },
  ])('corrects a clamped mount after $change (offset=$offset)', ({ offset, change }) => {
    const height = jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(1440)
    let anchorY = 1200
    const rect = HTMLElement.prototype.getBoundingClientRect as jest.Mock
    rect.mockImplementation(function () {
      const top = this.id === 'anchor' ? anchorY - this.parentElement!.scrollTop : 0
      return { top, left: 0, height: 40, width: 100 } as DOMRect
    })
    scrollTo.mockImplementation(function ({ top }) {
      if (top !== undefined) this.scrollTop = Math.min(top, 2400 - this.clientHeight)
    })
    const view = (scrollX: boolean) => (
      <ScrollView scrollY scrollX={scrollX} scrollIntoView='anchor' scrollIntoViewOffset={offset}
        scrollIntoViewAlignment='start' scrollWithAnimation={false}>
        <div id='anchor' />
      </ScrollView>
    )
    const { container, rerender } = render(view(false))
    const root = container.firstElementChild!
    expect(root.scrollTop).toBe(960)
    jest.advanceTimersByTime(80)
    if (change === 'enable X and resize') rerender(view(true))
    if (change === 'move target') anchorY = 800
    else height.mockReturnValue(180)
    if (change.startsWith('hide')) {
      const hidden = change === 'hide container' ? root : root.firstElementChild!
      hidden.setAttribute('data-hidden', 'true')
      if (change === 'hide and enable X') rerender(view(true))
      jest.advanceTimersByTime(1000)
      expect(root.scrollTop).toBe(960)
      hidden.removeAttribute('data-hidden')
      // Scroll anchoring can move the viewport when the hidden layout returns.
      if (change === 'hide and reflow') root.scrollTop = 2030
    }
    jest.advanceTimersByTime(550)
    expect(root.scrollTop).toBe(anchorY + offset)
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each([undefined, 0])('lets user input cancel a mount recheck even while hidden (offset=%s)', offset => {
    const height = jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
    const { container } = render(
      <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={offset} scrollWithAnimation={false}>
        <div id='anchor' />
      </ScrollView>
    )
    const target = container.querySelector('#anchor')!
    target.setAttribute('data-hidden', 'true')
    jest.advanceTimersByTime(550)
    expect(jest.getTimerCount()).toBe(1)
    fireEvent.pointerDown(container.firstElementChild!)
    expect(jest.getTimerCount()).toBe(0)
    target.removeAttribute('data-hidden')
    height.mockReturnValue(100)
    jest.advanceTimersByTime(550)
    expect(offset == null ? nativeScrollIntoView : scrollTo).toHaveBeenCalledTimes(1)
  })

  it.each([undefined, 0, 20])('cancels an initially hidden target on input (offset=%s)', offset => {
    const { container } = render(
      <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={offset} scrollWithAnimation={false}>
        <div id='anchor' data-hidden='true' />
      </ScrollView>
    )
    const root = container.firstElementChild!
    nativeScrollIntoView.mockClear()
    expect(jest.getTimerCount()).toBe(1)
    fireEvent.wheel(root)
    root.scrollTop = 70
    root.firstElementChild!.removeAttribute('data-hidden')
    jest.advanceTimersByTime(1100)
    expect(root.scrollTop).toBe(70)
    expect(nativeScrollIntoView).not.toHaveBeenCalled()
    expect(scrollTo).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each(['wheel', 'touchstart', 'pointerdown', 'keydown'])('cancels the native mount recheck on %s', event => {
    nativeScrollIntoView.mockImplementation(function () { this.parentElement.scrollTop = 150 })
    const { container } = render(
      <ScrollView scrollY scrollIntoView='anchor' scrollWithAnimation={false}><div id='anchor' /></ScrollView>
    )
    const root = container.firstElementChild!
    expect(root.scrollTop).toBe(150)
    fireEvent(root.firstElementChild!, new Event(event, { bubbles: true }))
    root.scrollTop = 70
    jest.advanceTimersByTime(550)
    expect(root.scrollTop).toBe(70)
    expect(nativeScrollIntoView).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each(['unchanged', 'scroll', 'wheel', 'coordinate', 'clear', 'unmount'])('does not replay the mount anchor after %s', mode => {
    const height = jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
    const view = (id: string, top?: number) => (
      <ScrollView scrollY scrollIntoView={id} scrollIntoViewOffset={0} scrollTop={top}
        scrollIntoViewAlignment='start' scrollWithAnimation={false}>
        <div id='anchor' />
      </ScrollView>
    )
    const { container, rerender, unmount } = render(view('anchor'))
    const root = container.firstElementChild!
    if (mode !== 'unchanged') height.mockReturnValue(100)
    if (mode === 'scroll') root.scrollTop = 25
    if (mode === 'wheel') fireEvent.wheel(root)
    if (mode === 'coordinate') rerender(view('anchor', 400))
    if (mode === 'clear') rerender(view(''))
    if (mode === 'unmount') unmount()
    if (mode === 'wheel' || mode === 'unmount') expect(jest.getTimerCount()).toBe(0)
    jest.advanceTimersByTime(600)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each([false, true])('keeps the vertical recheck after a horizontal write (revert=%s)', revert => {
    const height = jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
    const width = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300)
    const view = (left?: number) => (
      <ScrollView scrollX scrollY scrollIntoView='anchor' scrollIntoViewOffset={0}
        scrollIntoViewAlignment='start' scrollWithAnimation={false} scrollLeft={left}>
        <div id='anchor' />
      </ScrollView>
    )
    const { rerender } = render(view())
    rerender(view(100))
    jest.advanceTimersByTime(20)
    if (revert) rerender(view())
    height.mockReturnValue(180)
    width.mockReturnValue(180)
    jest.advanceTimersByTime(600)
    expect(scrollTo).toHaveBeenCalledTimes(2)
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 150, behavior: 'auto' })
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each([0, 20])('aligns a visible anchor on mount without waiting for a retry (offset=%d)', offset => {
    const view = (id: string) => (
      <ScrollView scrollY scrollIntoView={id} scrollIntoViewOffset={offset}
        scrollIntoViewAlignment='start' scrollWithAnimation={false}>
        <div id='anchor' />
      </ScrollView>
    )
    const { rerender } = render(view('anchor'))
    expect(scrollTo).toHaveBeenCalledWith({ top: 150 + offset, behavior: 'auto' })
    rerender(view(''))
    jest.advanceTimersByTime(600)
    expect(scrollTo).toHaveBeenCalledTimes(1)
  })

  it.each([0, 20])('does not replay native coordinates after Stencil restores offset %i', scrollIntoViewOffset => {
    const el = document.createElement('taro-scroll-view-core')
    const props = { scrollIntoViewOffset, scrollTop: 30, scrollLeft: 20, scrollIntoView: 'anchor' }
    el.scrollLeft = 250 + scrollIntoViewOffset
    el.scrollTop = 150 + scrollIntoViewOffset
    attachProps(el, { ...props, title: 'updated' }, props)
    expect([el.scrollLeft, el.scrollTop]).toEqual([250 + scrollIntoViewOffset, 150 + scrollIntoViewOffset])
    expect(el.title).toBe('updated')
    expect(el.scrollIntoView).toBe(nativeScrollIntoView)
    expect(el.getAttribute('scroll-into-view')).toBe('anchor')
    attachProps(el, { scrollIntoViewOffset }, props)
    expect([el.scrollLeft, el.scrollTop]).toEqual([250 + scrollIntoViewOffset, 150 + scrollIntoViewOffset])
    attachProps(el, { scrollTop: 10, scrollLeft: 20 }, { scrollIntoViewOffset })
    expect([el.scrollLeft, el.scrollTop]).toEqual([20, 10])
  })

  it('keeps legacy anchor timing and does not reapply the same anchor without an offset', () => {
    const content = <div id='anchor' />
    const view = (animation: boolean, scrollTop?: number) => (
      <ScrollView scrollY scrollIntoView='anchor' scrollWithAnimation={animation} scrollTop={scrollTop}>{content}</ScrollView>
    )
    const { container, rerender } = render(view(false))
    expect(nativeScrollIntoView).toHaveBeenCalledTimes(1)
    rerender(view(false, 400))
    jest.advanceTimersByTime(10)
    expect(container.firstElementChild!.scrollTop).toBe(400)
    rerender(view(true, 400))
    jest.advanceTimersByTime(500)
    expect(container.firstElementChild!.scrollTop).toBe(400)
    expect(nativeScrollIntoView).toHaveBeenCalledTimes(1)
  })

  it('treats a null offset from JavaScript as absent and an explicit zero as local', () => {
    const view = (offset?: number | null) => (
      <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={offset as number} scrollIntoViewAlignment='start'>
        <div id='anchor' />
      </ScrollView>
    )
    const { rerender } = render(view(null))
    expect(nativeScrollIntoView).toHaveBeenCalledTimes(1)
    rerender(view(undefined))
    expect(nativeScrollIntoView).toHaveBeenCalledTimes(1)
    rerender(view(0))
    jest.advanceTimersByTime(550)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith({ top: 150, behavior: 'smooth' })
  })

  it('keeps the visible native anchor and its initial retry in StrictMode', () => {
    nativeScrollIntoView.mockImplementation(function () { this.parentElement.scrollTop = 150 })
    const { container } = render(
      <React.StrictMode>
        <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewAlignment='start' scrollTop={0} scrollWithAnimation={false}>
          <div id='anchor' />
        </ScrollView>
      </React.StrictMode>
    )
    const root = container.firstElementChild!
    jest.advanceTimersByTime(10)
    expect(root.scrollTop).toBe(150)
    // Layout changes during mount can move the target before the delayed retry.
    root.scrollTop = 0
    jest.advanceTimersByTime(590)
    expect(root.scrollTop).toBe(150)
  })

  it('drops the native mount recheck when a controlled axis changes after visible alignment', () => {
    const view = (top?: number) => (
      <ScrollView scrollX scrollY scrollIntoView='anchor' scrollTop={top} scrollWithAnimation={false}>
        <div id='anchor' />
      </ScrollView>
    )
    const { rerender, container } = render(view())
    const root = container.firstElementChild!
    root.scrollLeft = 35
    rerender(view(400))
    jest.advanceTimersByTime(550)
    expect([root.scrollLeft, root.scrollTop]).toEqual([35, 400])
    expect(nativeScrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('resumes controlled animation after a stationary anchor cancels the first frame', () => {
    const view = (active: boolean, coordinate?: number) => (
      <ScrollView scrollX scrollY scrollWithAnimation scrollTop={coordinate} scrollLeft={coordinate}
        scrollIntoView={active ? 'anchor' : undefined} scrollIntoViewOffset={0} scrollIntoViewAlignment='nearest'
      ><div id='anchor' /></ScrollView>
    )
    const { container, rerender } = render(view(false))
    const root = container.firstElementChild!
    Object.defineProperties(root, {
      clientHeight: { value: 200 }, clientWidth: { value: 200 },
    })
    fireEvent.scroll(root)
    rerender(view(false, 400))
    jest.advanceTimersByTime(10)
    rerender(view(true, 400))
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'smooth' })
    jest.advanceTimersByTime(600)
    expect([root.scrollTop, root.scrollLeft]).toEqual([0, 0])
    rerender(view(false, 400))
    jest.advanceTimersByTime(600)
    expect([root.scrollTop, root.scrollLeft]).toEqual([400, 400])
  })

  it('retries the initial native anchor after its ancestor becomes visible', () => {
    const view = (hidden: boolean) => (
      <div data-hidden={hidden} style={{ display: hidden ? 'none' : 'block' }}>
        <ScrollView scrollY scrollIntoView='anchor' scrollWithAnimation={false}><div id='anchor' /></ScrollView>
      </div>
    )
    nativeScrollIntoView.mockImplementation(function () {
      const root = this.parentElement
      if (root.parentElement.style.display !== 'none') root.scrollTop = 150
    })
    const { container, rerender } = render(view(true))
    const root = container.firstElementChild!.firstElementChild!
    expect(root.scrollTop).toBe(0)
    jest.advanceTimersByTime(100)
    rerender(view(false))
    jest.advanceTimersByTime(520)
    expect(root.scrollTop).toBe(150)
    expect(nativeScrollIntoView).toHaveBeenCalledTimes(2)
  })

  it.each([[undefined, false], [0, true]] as const)('keeps a hidden anchor retry after a coordinate update (offset=%s, strict=%s)', (offset, strict) => {
    const view = (hidden: boolean, scrollTop?: number) => {
      const page = <div data-hidden={hidden}>
        <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={offset} scrollIntoViewAlignment='start'
          scrollWithAnimation={false} scrollTop={scrollTop}
        ><div id='anchor' /></ScrollView>
      </div>
      return strict ? <React.StrictMode>{page}</React.StrictMode> : page
    }
    nativeScrollIntoView.mockImplementation(function () {
      if (this.getClientRects().length) this.parentElement.scrollTop = 150
    })
    scrollTo.mockImplementation(function (options) { this.scrollTop = options.top })
    const { container, rerender } = render(view(true))
    const root = container.firstElementChild!.firstElementChild!
    jest.advanceTimersByTime(60)
    rerender(view(true, 0))
    jest.advanceTimersByTime(60)
    rerender(view(false, 0))
    jest.advanceTimersByTime(500)
    expect(root.scrollTop).toBe(150)
  })

  it.each([undefined, 0])('requeries a replaced anchor after its ancestor stays hidden past the first retry (offset=%s)', offset => {
    const view = (hidden: boolean) => (
      <div data-hidden={hidden}>
        <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={offset}
          scrollIntoViewAlignment='start' scrollWithAnimation={false}
        >{hidden ? <span id='anchor' /> : <div id='anchor' />}</ScrollView>
      </div>
    )
    nativeScrollIntoView.mockImplementation(function () { this.parentElement.scrollTop = 150 })
    scrollTo.mockImplementation(function (options) { this.scrollTop = options.top })
    const { container, rerender } = render(view(true))
    const root = container.firstElementChild!.firstElementChild!
    const previous = root.firstElementChild!
    // Ignore the legacy immediate attempt against a hidden node.
    root.scrollTop = 0
    jest.advanceTimersByTime(1100)
    rerender(view(false))
    expect(previous.isConnected).toBe(false)
    jest.advanceTimersByTime(500)
    expect(root.scrollTop).toBe(150)
  })

  it('does not retry a native anchor transferred to a nested ScrollView', () => {
    const { container } = render(
      <ScrollView scrollY scrollIntoView='anchor' scrollWithAnimation={false}>
        <div id='anchor' data-hidden='true' />
        <ScrollView scrollY />
      </ScrollView>
    )
    const root = container.firstElementChild!
    const target = root.firstElementChild!
    nativeScrollIntoView.mockClear()
    root.lastElementChild!.appendChild(target)
    target.removeAttribute('data-hidden')
    jest.advanceTimersByTime(1100)
    expect(nativeScrollIntoView).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each(['same', 'sibling', 'moved'])('limits a delayed native lookup to its original scroll ancestors (%s)', change => {
    mockStyle(node => (node as HTMLElement).style)
    const view = (active: boolean) => (
      <ScrollView scrollY scrollIntoView={active ? 'anchor' : undefined} scrollWithAnimation={false}>
        <div style={{ overflowY: 'auto' }}><div id='anchor' data-hidden='true' /></div>
        <div style={{ overflow: 'auto' }} />
      </ScrollView>
    )
    const { container, rerender } = render(view(false))
    const root = container.firstElementChild!
    rerender(view(true))
    const parent = root.firstElementChild!
    const old = parent.firstElementChild!
    const target = change === 'moved' ? old : document.createElement('div')
    old.remove()
    target.id = 'anchor'
    target.removeAttribute('data-hidden')
    const destination = change === 'same' ? parent : root.lastElementChild!
    destination.appendChild(target)
    jest.advanceTimersByTime(600)
    expect(nativeScrollIntoView.mock.instances).toEqual(change === 'same' ? [target] : [])
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each(['scrollTop', 'scrollLeft'] as const)('keeps a newer %s when a hidden document anchor becomes visible', axis => {
    const view = (visible: boolean) => (
      <>
        <ScrollView scrollX scrollY scrollIntoView='external' scrollWithAnimation={false} {...{ [axis]: visible ? 400 : undefined }} />
        <div id='external' data-hidden={!visible} />
      </>
    )
    const { container, rerender } = render(view(false))
    expect(nativeScrollIntoView).toHaveBeenCalledTimes(1)
    rerender(view(true))
    jest.advanceTimersByTime(600)
    expect(container.firstElementChild![axis]).toBe(400)
    expect(nativeScrollIntoView).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each([
    ['scrollTop', false], ['scrollLeft', false],
    ['scrollTop', true], ['scrollLeft', true],
  ] as const)('keeps %s controlled after a native anchor leaves its ScrollView (timer first=%s)', (axis, timerFirst) => {
    const other = axis === 'scrollTop' ? 'scrollLeft' : 'scrollTop'
    const view = (value?: number) => (
      <>
        <ScrollView scrollX scrollY scrollIntoView='anchor' scrollWithAnimation={false} {...{ [axis]: value, [other]: 200 }}>
          <div id='anchor' data-hidden='true' />
        </ScrollView>
        <ScrollView scrollX scrollY />
      </>
    )
    const { container, rerender } = render(view())
    const root = container.firstElementChild!
    const target = root.firstElementChild!
    nativeScrollIntoView.mockClear()
    container.lastElementChild!.appendChild(target)
    target.removeAttribute('data-hidden')
    root[other] = 300
    if (timerFirst) jest.advanceTimersByTime(500)
    rerender(view(400))
    jest.advanceTimersByTime(10)
    expect(root[axis]).toBe(400)
    rerender(view(500))
    jest.advanceTimersByTime(550)
    expect(root[axis]).toBe(500)
    expect(root[other]).toBe(300)
    expect(nativeScrollIntoView).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  })

  it('allows an external native target again only after the anchor request changes', () => {
    const view = (top?: number, id = 'anchor') => (
      <ScrollView scrollY scrollIntoView={id} scrollTop={top} scrollWithAnimation={false}>
        <div id='anchor' data-hidden='true' />
      </ScrollView>
    )
    const { container, rerender } = render(view())
    const root = container.firstElementChild!
    const target = root.firstElementChild!
    nativeScrollIntoView.mockClear()
    target.remove()
    rerender(view(400))
    jest.advanceTimersByTime(10)
    container.appendChild(target)
    target.removeAttribute('data-hidden')
    rerender(view(500))
    jest.advanceTimersByTime(550)
    expect(root.scrollTop).toBe(500)
    expect(nativeScrollIntoView).not.toHaveBeenCalled()
    rerender(view(500, ''))
    rerender(view(500))
    expect(nativeScrollIntoView).toHaveBeenCalledTimes(1)
    expect(nativeScrollIntoView.mock.instances[0]).toBe(target)
  })

  it('cancels a long-hidden anchor retry on target change and unmount', () => {
    const view = (id: string) => (
      <ScrollView scrollY scrollIntoView={id} scrollIntoViewOffset={20} scrollIntoViewAlignment='start' scrollWithAnimation={false}>
        <div id='anchor' data-hidden='true' /><div id='next' />
      </ScrollView>
    )
    const { container, rerender, unmount } = render(view('anchor'))
    const target = container.querySelector('#anchor')!
    jest.advanceTimersByTime(1100)
    rerender(view('next'))
    target.removeAttribute('data-hidden')
    jest.advanceTimersByTime(500)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith({ top: 20, behavior: 'auto' })
    target.setAttribute('data-hidden', 'true')
    rerender(view('anchor'))
    jest.advanceTimersByTime(1100)
    unmount()
    expect(jest.getTimerCount()).toBe(0)
  })

  it('waits for a hidden offset anchor to become measurable', () => {
    const { container } = render(
      <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={20} scrollWithAnimation={false}>
        <div id='anchor' data-hidden='true' />
      </ScrollView>
    )
    const root = container.firstElementChild!
    root.scrollTop = 300
    jest.advanceTimersByTime(500)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(root.scrollTop).toBe(300)
    root.firstElementChild!.removeAttribute('data-hidden')
    jest.advanceTimersByTime(500)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each([
    [undefined, false], [0, false], [20, false],
    [undefined, true], [20, true],
  ] as const)('retries a hidden anchor only on the untouched axis (offset=%s, initial=%s)', (offset, initial) => {
    const view = (active: boolean, top?: number) => (
      <ScrollView scrollX scrollY scrollIntoView={active ? 'anchor' : undefined} scrollIntoViewOffset={offset}
        scrollIntoViewAlignment='start' scrollWithAnimation={false} scrollTop={top}
      ><div id='anchor' data-hidden='true' /></ScrollView>
    )
    const { container, rerender } = render(view(initial))
    const root = container.firstElementChild!
    const target = root.firstElementChild!
    target.getBoundingClientRect = () => ({
      top: 150 - root.scrollTop, left: 250 - root.scrollLeft, width: 20, height: 20,
    }) as DOMRect
    nativeScrollIntoView.mockImplementation(() => {
      root.scrollTop = 150
      root.scrollLeft = 250
    })
    scrollTo.mockImplementation(({ top, left }) => {
      if (top !== undefined) root.scrollTop = top
      if (left !== undefined) root.scrollLeft = left
    })
    if (!initial) rerender(view(true))
    jest.advanceTimersByTime(40)
    rerender(view(true, 400))
    jest.advanceTimersByTime(initial ? 1100 : 20)
    expect([root.scrollLeft, root.scrollTop]).toEqual([0, 400])
    target.removeAttribute('data-hidden')
    jest.advanceTimersByTime(500)
    expect([root.scrollLeft, root.scrollTop]).toEqual([250 + (offset ?? 0), 400])
  })

  it.each([
    [undefined, false], [undefined, true], [0, false], [20, true],
  ] as const)('uses the latest animation option on a hidden retry (offset=%s, animated=%s)', (offset, animated) => {
    const view = (animate: boolean) => (
      <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={offset} scrollWithAnimation={animate}>
        <div id='anchor' data-hidden='true' />
      </ScrollView>
    )
    const { container, rerender } = render(view(!animated))
    const scroll = offset === undefined ? nativeScrollIntoView : scrollTo
    scroll.mockClear()
    rerender(view(animated))
    expect(scroll).not.toHaveBeenCalled()
    container.querySelector('#anchor')!.removeAttribute('data-hidden')
    jest.advanceTimersByTime(550)
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ behavior: animated ? 'smooth' : 'auto' }))
  })

  it('does not reapply an explicit anchor when only its animation preference changes', () => {
    const view = (animation: boolean, scrollTop?: number) => (
      <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={0} scrollIntoViewAlignment='start'
        scrollWithAnimation={animation} scrollTop={scrollTop}
      ><div id='anchor' /></ScrollView>
    )
    scrollTo.mockImplementation(function (options) { this.scrollTop = options.top })
    const { container, rerender } = render(view(false))
    const root = container.firstElementChild!
    const rect = HTMLElement.prototype.getBoundingClientRect as jest.Mock
    rect.mockImplementation(function () {
      return { top: this.id === 'anchor' ? 150 - root.scrollTop : 0, left: 0, width: 100, height: 20 } as DOMRect
    })
    jest.advanceTimersByTime(500)
    expect(root.scrollTop).toBe(150)
    rerender(view(false, 400))
    jest.advanceTimersByTime(10)
    expect(root.scrollTop).toBe(400)
    rerender(view(true, 400))
    jest.advanceTimersByTime(500)
    expect(root.scrollTop).toBe(400)
    expect(scrollTo).toHaveBeenCalledTimes(1)
  })

  it.each([
    [false, 0],
    [true, 0],
    [true, 40],
  ])('does not let controlled scrolling override a new anchor (animated=%s, elapsed=%d)', (animation, elapsed) => {
    const content = <div id='anchor' />
    const view = (offset: number, scrollTop?: number) => (
      <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewAlignment='start'
        scrollIntoViewOffset={offset} scrollWithAnimation={animation} scrollTop={scrollTop}
      >{content}</ScrollView>
    )
    scrollTo.mockImplementation(function (options) { this.scrollTop = options.top })
    const { container, rerender } = render(view(0))
    const root = container.firstElementChild!
    const rect = HTMLElement.prototype.getBoundingClientRect as jest.Mock
    rect.mockImplementation(function () {
      return { top: this.id === 'anchor' ? 150 - root.scrollTop : 0, left: 0, width: 100, height: 20 } as DOMRect
    })
    jest.advanceTimersByTime(500)
    expect(root.scrollTop).toBe(150)
    fireEvent.scroll(root)
    rerender(view(0, 400))
    jest.advanceTimersByTime(elapsed)
    if (elapsed) expect(root.scrollTop).toBeGreaterThan(150)
    rerender(view(20, 400))
    expect(root.scrollTop).toBe(170)
    jest.advanceTimersByTime(600)
    expect(root.scrollTop).toBe(170)
  })

  it.each([
    ['start', -400],
    ['end', -250],
    ['center', -325],
    ['nearest', -250],
  ] as const)('uses logical horizontal %s alignment in RTL', (alignment, left) => {
    const container = document.createElement('div')
    jest.spyOn(window, 'getComputedStyle').mockReturnValue({ direction: 'rtl' } as CSSStyleDeclaration)
    const target = document.createElement('div')
    container.appendChild(target)
    Object.defineProperty(container, 'clientWidth', { value: 200 })
    container.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect
    target.getBoundingClientRect = () => ({ left: -250, width: 50 }) as DOMRect
    scrollIntoViewWithOffset(container, target, {
      offset: 0, scrollX: true, scrollY: false, alignment, behavior: 'auto',
    })
    expect(scrollTo).toHaveBeenLastCalledWith({ left, behavior: 'auto' })
  })

  it.each([
    { offset: 0, both: false, top: 400, left: 0 },
    { offset: 20, both: false, top: 400, left: 0 },
    { offset: 20, both: true, top: 400, left: 20 },
  ])('honors a newer coordinate before the visible anchor initializes (offset=$offset, both=$both)', ({ offset, both, top, left }) => {
    const view = (scrollTop?: number) => (
      <ScrollView scrollY scrollX={both} scrollWithAnimation={false} scrollIntoView='anchor'
        scrollIntoViewOffset={offset} scrollIntoViewAlignment='start' scrollTop={scrollTop}
      ><div id='anchor' /></ScrollView>
    )
    scrollTo.mockImplementation(function (options) {
      if (options.top !== undefined) this.scrollTop = options.top
      if (options.left !== undefined) this.scrollLeft = options.left
    })
    const { container, rerender } = render(view())
    const root = container.firstElementChild!
    jest.advanceTimersByTime(80)
    rerender(view(400))
    jest.advanceTimersByTime(10)
    expect([root.scrollTop, root.scrollLeft]).toEqual([top, left])
    jest.advanceTimersByTime(500)
    expect([root.scrollTop, root.scrollLeft]).toEqual([top, left])
  })

  function mockResize () {
    const observer = { observe: jest.fn(), unobserve: jest.fn(), disconnect: jest.fn() }
    const resize = jest.spyOn(window, 'ResizeObserver').mockReturnValue(observer)
    return () => resize.mock.calls[0][0]([], observer)
  }

  it('resumes an animation hidden past its original end time', () => {
    const resize = mockResize()
    const { container } = render(<ScrollView scrollY scrollTop={400} scrollWithAnimation />)
    const root = container.firstElementChild!
    let position = 0
    Object.defineProperty(root, 'scrollTop', {
      get: () => root.getClientRects().length ? position : 0,
      set: next => { if (root.getClientRects().length) position = next },
    })
    jest.advanceTimersByTime(120)
    expect(position).toBeGreaterThan(0)
    expect(position).toBeLessThan(400)
    container.dataset.hidden = 'true'
    jest.advanceTimersByTime(650)
    container.dataset.hidden = 'false'
    resize()
    jest.advanceTimersByTime(550)
    expect(root.scrollTop).toBe(400)
  })

  it('keeps retrying hidden coordinates without ResizeObserver and stops on unmount', () => {
    const originalObserver = window.ResizeObserver
    Reflect.deleteProperty(window, 'ResizeObserver')
    try {
      const { container, rerender, unmount } = render(<ScrollView scrollY scrollTop={400} />)
      container.dataset.hidden = 'true'
      jest.advanceTimersByTime(1200)
      container.dataset.hidden = 'false'
      jest.advanceTimersByTime(500)
      expect(container.firstElementChild!.scrollTop).toBe(400)
      container.dataset.hidden = 'true'
      rerender(<ScrollView scrollY scrollTop={200} />)
      jest.advanceTimersByTime(20)
      unmount()
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      window.ResizeObserver = originalObserver
    }
  })

  it.each(['scrollX', 'scrollY'])('discards only the pending coordinate for disabled %s on resize', axis => {
    const resize = mockResize()
    const view = (value?: number, disabled?: string) => (
      <ScrollView scrollX={disabled !== 'scrollX'} scrollY={disabled !== 'scrollY'} scrollIntoView='anchor'
        scrollIntoViewOffset={20} scrollWithAnimation={false} scrollTop={value} scrollLeft={value}
      ><div id='anchor' /></ScrollView>
    )
    const { container, rerender } = render(view())
    const root = container.firstElementChild!
    jest.advanceTimersByTime(500)
    scrollTo.mockClear()
    container.dataset.hidden = 'true'
    rerender(view(400))
    jest.advanceTimersByTime(20)
    rerender(view(400, axis))
    container.dataset.hidden = 'false'
    resize()
    jest.advanceTimersByTime(20)
    expect([root.scrollLeft, root.scrollTop]).toEqual(axis === 'scrollX' ? [0, 400] : [400, 0])
    jest.advanceTimersByTime(500)
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it.each([400, 0])('retains scrollTop=%d until a hidden scrollport has a layout box again', value => {
    const view = (hidden: boolean, top?: number) => (
      <div data-hidden={hidden}>
        <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={20} scrollTop={top}
          scrollIntoViewAlignment='start' scrollWithAnimation={false}
        ><div id='anchor' /></ScrollView>
      </div>
    )
    const { container, rerender } = render(view(false))
    expect(scrollTo).toHaveBeenCalledWith({ top: 170, behavior: 'auto' })
    scrollTo.mockClear()
    const root = container.firstElementChild!.firstElementChild!
    // Hidden scrollports report zero and ignore writes, even when scrolled before hiding.
    let position = 300
    Object.defineProperty(root, 'scrollTop', {
      get: () => root.getClientRects().length ? position : 0,
      set: next => { if (root.getClientRects().length) position = next },
    })
    jest.advanceTimersByTime(80)
    rerender(view(true, value))
    jest.advanceTimersByTime(80)
    rerender(view(false, value))
    jest.advanceTimersByTime(550)
    expect(root.scrollTop).toBe(value)
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it.each(['scrollTop', 'scrollLeft'] as const)('applies %s before retrying a temporarily hidden anchor on the other axis', axis => {
    const view = (hidden: boolean, value?: number) => (
      <ScrollView scrollX scrollY scrollIntoView='anchor' scrollIntoViewOffset={20}
        scrollIntoViewAlignment='start' scrollWithAnimation={false} {...{ [axis]: value }}
      ><div id='anchor' data-hidden={hidden} /></ScrollView>
    )
    scrollTo.mockImplementation(function (options) {
      if (options.top !== undefined) this.scrollTop = options.top
      if (options.left !== undefined) this.scrollLeft = options.left
    })
    const { container, rerender } = render(view(true))
    const root = container.firstElementChild!
    jest.advanceTimersByTime(80)
    rerender(view(true, 400))
    jest.advanceTimersByTime(10)
    expect(root[axis]).toBe(400)
    expect(scrollTo).not.toHaveBeenCalled()
    // A user scroll on the controlled axis must survive the anchor retry.
    root[axis] = 350
    rerender(view(false, 400))
    jest.advanceTimersByTime(500)
    expect([root.scrollTop, root.scrollLeft]).toEqual(axis === 'scrollTop' ? [350, 20] : [170, 350])
  })

  it('keeps an updated coordinate animating while the other axis retries its anchor', () => {
    const view = (hidden: boolean, top?: number) => (
      <ScrollView scrollX scrollY scrollIntoView='anchor' scrollIntoViewOffset={20} scrollWithAnimation scrollTop={top}>
        <div id='anchor' data-hidden={hidden} />
      </ScrollView>
    )
    const { container, rerender } = render(view(true))
    const root = container.firstElementChild!
    jest.advanceTimersByTime(80)
    rerender(view(true, 400))
    jest.advanceTimersByTime(250)
    expect(root.scrollTop).toBeGreaterThan(0)
    rerender(view(true, 600))
    rerender(view(false, 600))
    jest.advanceTimersByTime(300)
    expect(root.scrollLeft).toBeGreaterThan(0)
    expect(root.scrollTop).toBeLessThan(600)
    jest.advanceTimersByTime(250)
    expect(root.scrollTop).toBe(600)
    jest.advanceTimersByTime(300)
    expect(root.scrollLeft).toBe(20)
  })

  it.each(['scrollTop', 'scrollLeft'] as const)('reclaims %s from a hidden anchor when reusing a running animation', axis => {
    const view = (active: boolean, value?: number) => (
      <ScrollView scrollX={axis === 'scrollLeft'} scrollY={axis === 'scrollTop'} scrollWithAnimation
        scrollIntoView={active ? 'anchor' : undefined} scrollIntoViewOffset={0} {...{ [axis]: value }}>
        <div id='anchor' data-hidden='true' />
      </ScrollView>
    )
    const { container, rerender } = render(view(false, 400))
    const root = container.firstElementChild!
    jest.advanceTimersByTime(120)
    expect(root[axis]).toBeGreaterThan(0)
    rerender(view(true))
    rerender(view(true, 400))
    root.firstElementChild!.removeAttribute('data-hidden')
    jest.advanceTimersByTime(420)
    expect(root[axis]).toBe(400)
    jest.advanceTimersByTime(600)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  })

  it('cancels a hidden retry when both coordinates replace the pending anchor', () => {
    const view = (hidden: boolean, top?: number, left?: number) => (
      <ScrollView scrollX scrollY scrollIntoView='anchor' scrollIntoViewOffset={20}
        scrollWithAnimation={false} scrollTop={top} scrollLeft={left}
      ><div id='anchor' data-hidden={hidden} /></ScrollView>
    )
    const { container, rerender } = render(view(true))
    const root = container.firstElementChild!
    jest.advanceTimersByTime(80)
    rerender(view(true, 400))
    jest.advanceTimersByTime(50)
    expect(root.scrollTop).toBe(400)
    rerender(view(false, 400, 500))
    jest.advanceTimersByTime(600)
    expect(scrollTo).not.toHaveBeenCalled()
    expect([root.scrollTop, root.scrollLeft]).toEqual([400, 500])
  })

  it.each([
    { offset: undefined, both: false },
    { offset: undefined, both: true },
    { offset: 0, both: false },
    { offset: 20, both: false },
  ])('stops a native smooth anchor before the first frame (offset=$offset, both=$both)', ({ offset, both }) => {
    const view = (active: boolean, scrollTop?: number) => (
      <ScrollView scrollY scrollX={both} scrollIntoView={active ? 'anchor' : undefined} scrollIntoViewOffset={offset}
        scrollWithAnimation={scrollTop === undefined} scrollIntoViewAlignment='start' scrollTop={scrollTop} scrollLeft={both ? scrollTop : undefined}
      ><div id='anchor' /></ScrollView>
    )
    const { container, rerender } = render(view(false))
    const root = container.firstElementChild!
    // A native smooth scroll has been requested, but the DOM still reports zero.
    let position = 0
    const write = jest.fn(value => { position = value })
    Object.defineProperty(root, 'scrollTop', { get: () => position, set: write })
    rerender(view(true))
    expect(offset === undefined ? nativeScrollIntoView : scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
    expect(write).not.toHaveBeenCalled()
    rerender(view(true, 0))
    expect(write).toHaveBeenCalledWith(0)
    // The compositor can still deliver the frame queued before cancellation.
    position = 2
    if (both) root.scrollLeft = 2
    jest.advanceTimersByTime(32)
    expect([root.scrollTop, root.scrollLeft]).toEqual([0, 0])
  })

  it.each(['clear', 'ended', 'missing'])('stops only a running smooth offset anchor on cancellation (%s)', mode => {
    const view = (id: string) => (
      <ScrollView scrollY scrollWithAnimation scrollIntoView={id} scrollIntoViewOffset={0}>
        <div id='anchor' />
      </ScrollView>
    )
    const { container, rerender } = render(view('anchor'))
    const root = container.firstElementChild!
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
    root.scrollTop = 45
    if (mode === 'ended') root.dispatchEvent(new Event('scrollend'))
    scrollTo.mockClear()
    rerender(view(mode === 'missing' ? 'missing' : ''))
    if (mode !== 'ended') expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 45, behavior: 'instant' })
    jest.advanceTimersByTime(550)
    expect(scrollTo).toHaveBeenCalledTimes(mode === 'ended' ? 0 : 1)
  })

  it.each([undefined, 0])('stops native scrolling at a hidden replacement anchor (offset=%s)', offset => {
    const view = (id: string) => (
      <ScrollView scrollY scrollWithAnimation scrollIntoView={id} scrollIntoViewOffset={offset} scrollIntoViewAlignment='start'>
        <div id='anchor' /><div id='next' data-hidden='true' />
      </ScrollView>
    )
    const { container, rerender } = render(view(''))
    const root = container.firstElementChild!
    rerender(view('anchor'))
    expect(offset === undefined ? nativeScrollIntoView : scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
    root.scrollTop = 45
    rerender(view('next'))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 45, behavior: 'instant' })
  })

  it.each(['smooth', 'auto', 'ended'])('interrupts only an active native anchor while the new axis is collapsed (%s)', mode => {
    const view = (id: string) => (
      <ScrollView scrollY scrollWithAnimation={id !== 'next' || mode !== 'auto'}
        scrollIntoView={id} scrollIntoViewOffset={0} scrollIntoViewAlignment='start'
      ><div id='anchor' /><div id='next' /></ScrollView>
    )
    const { container, rerender } = render(view(''))
    const root = container.firstElementChild!
    let scale = 1
    mockStyle(node => (
      node === root ? { scale: `1 ${scale}` } : {}
    ))
    root.lastElementChild!.getBoundingClientRect = () => ({ top: (300 - root.scrollTop) * scale, height: 20 * scale }) as DOMRect
    rerender(view('anchor'))
    expect(scrollTo).toHaveBeenCalledWith({ top: 150, behavior: 'smooth' })
    if (mode === 'ended') root.dispatchEvent(new Event('scrollend'))
    root.scrollTop = 45
    scale = 0
    scrollTo.mockClear()
    rerender(view('next'))
    if (mode !== 'ended') expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 45, behavior: 'instant' })
    jest.advanceTimersByTime(1050)
    expect(scrollTo).toHaveBeenCalledTimes(mode === 'ended' ? 0 : 1)
    scale = 1
    jest.advanceTimersByTime(500)
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 300, behavior: mode === 'auto' ? 'auto' : 'smooth' })
    expect(jest.getTimerCount()).toBe(0)
  })

  it('does not correct an equal coordinate after native scrolling has ended', () => {
    const view = (top?: number) => (
      <ScrollView scrollY scrollIntoView='anchor' scrollWithAnimation scrollTop={top}><div id='anchor' /></ScrollView>
    )
    const { container, rerender } = render(view())
    const root = container.firstElementChild!
    root.scrollTop = 150
    root.dispatchEvent(new Event('scrollend'))
    rerender(view(150))
    root.scrollTop = 160
    jest.advanceTimersByTime(32)
    expect(root.scrollTop).toBe(160)
  })

  it('does not restore a canceled smooth position over a newer anchor', () => {
    const view = (id?: string, top?: number) => (
      <ScrollView scrollY scrollIntoView={id} scrollWithAnimation={top === undefined} scrollTop={top}>
        <div id='anchor' /><div id='next' />
      </ScrollView>
    )
    const { container, rerender } = render(view())
    const root = container.firstElementChild!
    rerender(view('anchor'))
    rerender(view('anchor', 0))
    nativeScrollIntoView.mockImplementation(() => { root.scrollTop = 250 })
    rerender(view('next', 0))
    jest.advanceTimersByTime(32)
    expect(root.scrollTop).toBe(250)
  })

  it('allows controlled coordinates after an unchanged anchor', () => {
    const content = <div id='anchor' />
    const { container, rerender } = render(
      <ScrollView scrollY scrollWithAnimation={false} scrollIntoView='anchor' scrollIntoViewOffset={0} scrollIntoViewAlignment='start'>{content}</ScrollView>
    )
    jest.advanceTimersByTime(500)
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 150, behavior: 'auto' })
    scrollTo.mockClear()
    rerender(<ScrollView scrollY scrollWithAnimation={false} scrollIntoView='anchor' scrollIntoViewOffset={0} scrollIntoViewAlignment='start' scrollTop={400}>{content}</ScrollView>)
    jest.advanceTimersByTime(10)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(container.firstElementChild!.scrollTop).toBe(400)
  })

  it.each([
    [undefined, 'scrollTop'],
    [undefined, 'scrollLeft'],
    ['anchor', 'scrollTop'],
    ['anchor', 'scrollLeft'],
  ] as const)('cancels a reverted coordinate without delaying the other axis (anchor=%s, axis=%s)', (id, axis) => {
    const view = (top: number, left: number) => (
      <ScrollView scrollX scrollY scrollTop={top} scrollLeft={left} scrollWithAnimation={false}
        scrollIntoView={id} scrollIntoViewOffset={0} scrollIntoViewAlignment='start'
      ><div id='anchor' /></ScrollView>
    )
    scrollTo.mockImplementation(function ({ top, left }) {
      this.scrollTop = top
      this.scrollLeft = left
    })
    const { container, rerender } = render(view(150, 0))
    const root = container.firstElementChild!
    jest.advanceTimersByTime(500)
    expect([root.scrollTop, root.scrollLeft]).toEqual([150, 0])
    rerender(view(400, 400))
    jest.advanceTimersByTime(5)
    const top = axis === 'scrollTop' ? 150 : 400
    const left = axis === 'scrollLeft' ? 0 : 400
    rerender(view(top, left))
    jest.advanceTimersByTime(5)
    expect([root.scrollTop, root.scrollLeft]).toEqual([top, left])
  })

  it('interpolates both directions from the original coordinates for 500ms', () => {
    const { container, rerender } = render(<ScrollView scrollX scrollY />)
    const root = container.firstElementChild!
    root.scrollTop = 100
    root.scrollLeft = 500
    rerender(<ScrollView scrollX scrollY scrollWithAnimation scrollTop={500} scrollLeft={100} />)
    jest.advanceTimersByTime(10 + 250)
    // Allow up to one frame of progress before the midpoint.
    expect(Math.abs(root.scrollTop - 300)).toBeLessThan(16)
    expect(Math.abs(root.scrollLeft - 300)).toBeLessThan(16)
    jest.advanceTimersByTime(250 + 16)
    expect([root.scrollTop, root.scrollLeft]).toEqual([500, 100])
  })

  it.each(['scrollTop', 'scrollLeft'] as const)('interrupts only the superseded %s animation', axis => {
    const view = (top: number, left: number, animated = false) => (
      <ScrollView scrollX scrollY scrollTop={top} scrollLeft={left} scrollWithAnimation={animated} />
    )
    const { container, rerender } = render(view(0, 0))
    const root = container.firstElementChild!
    jest.advanceTimersByTime(10)
    rerender(view(400, 400, true))
    jest.advanceTimersByTime(50)
    fireEvent.scroll(root)
    const other = axis === 'scrollTop' ? 'scrollLeft' : 'scrollTop'
    rerender(view(axis === 'scrollTop' ? 100 : 400, axis === 'scrollLeft' ? 100 : 400))
    jest.advanceTimersByTime(10)
    expect(root[axis]).toBe(100)
    expect(root[other]).toBeGreaterThan(0)
    expect(root[other]).toBeLessThan(400)
    jest.advanceTimersByTime(600)
    expect([root[axis], root[other]]).toEqual([100, 400])
  })

  it.each([
    [undefined, 'scrollLeft'],
    [undefined, 'scrollTop'],
    [0, 'scrollLeft'],
    [0, 'scrollTop'],
  ] as const)('only applies the changed coordinate on the same anchor (offset=%s, axis=%s)', (offset, axis) => {
    const view = (active: boolean, top: number, left: number) => (
      <ScrollView scrollX scrollY scrollTop={top} scrollLeft={left} scrollWithAnimation={false}
        scrollIntoView={active ? 'anchor' : undefined} scrollIntoViewOffset={offset} scrollIntoViewAlignment='start'
      ><div id='anchor' /></ScrollView>
    )
    const { container, rerender } = render(view(false, 400, 500))
    const root = container.firstElementChild!
    root.firstElementChild!.getBoundingClientRect = () => ({
      top: 150 - root.scrollTop, left: 250 - root.scrollLeft, width: 20, height: 20,
    }) as DOMRect
    nativeScrollIntoView.mockImplementation(() => {
      root.scrollTop = 150
      root.scrollLeft = 250
    })
    scrollTo.mockImplementation(({ top, left }) => {
      root.scrollTop = top
      root.scrollLeft = left
    })
    jest.advanceTimersByTime(10)
    rerender(view(true, 400, 500))
    expect([root.scrollTop, root.scrollLeft]).toEqual([150, 250])

    const top = axis === 'scrollTop' ? 50 : 400
    const left = axis === 'scrollLeft' ? 50 : 500
    rerender(view(true, top, left))
    jest.advanceTimersByTime(10)
    expect([root.scrollTop, root.scrollLeft]).toEqual(axis === 'scrollTop' ? [50, 250] : [150, 50])

    rerender(view(false, top, left))
    jest.advanceTimersByTime(10)
    expect([root.scrollTop, root.scrollLeft]).toEqual([top, left])
  })

  it('applies an existing coordinate when its axis is enabled on a native anchor', () => {
    nativeScrollIntoView.mockImplementation(function () { this.parentElement.scrollTop = 150 })
    const view = (scrollX: boolean) => (
      <ScrollView scrollX={scrollX} scrollY scrollTop={400} scrollLeft={200} scrollWithAnimation={false} scrollIntoView='anchor'>
        <div id='anchor' />
      </ScrollView>
    )
    const { container, rerender } = render(view(false))
    const root = container.firstElementChild!
    rerender(view(true))
    jest.advanceTimersByTime(600)
    expect([root.scrollTop, root.scrollLeft]).toEqual([150, 200])
  })

  it.each([
    ['scrollLeft', undefined, 400, 400],
    ['scrollTop', 120, 0, 0],
    ['scrollLeft', 120, 120, 270],
    ['scrollTop', undefined, undefined, 170],
  ] as const)('enables %s on the same offset anchor with a coordinate changing from %s to %s', (axis, before, after, expected) => {
    const view = (enabled: boolean, value?: number) => (
      <ScrollView scrollX={enabled || axis !== 'scrollLeft'} scrollY={enabled || axis !== 'scrollTop'}
        scrollIntoView='anchor' scrollIntoViewOffset={20} scrollIntoViewAlignment='start' scrollWithAnimation={false}
        {...{ [axis]: value }}
      ><div id='anchor' /></ScrollView>
    )
    const rect = HTMLElement.prototype.getBoundingClientRect as jest.Mock
    rect.mockImplementation(function () {
      if (this.id !== 'anchor') return { top: 0, left: 0, width: 100, height: 100 } as DOMRect
      const root = this.parentElement!
      return { top: 150 - root.scrollTop, left: 250 - root.scrollLeft, width: 20, height: 20 } as DOMRect
    })
    scrollTo.mockImplementation(function ({ top, left }) {
      if (top !== undefined) this.scrollTop = top
      if (left !== undefined) this.scrollLeft = left
    })
    const { container, rerender } = render(view(false, before))
    const root = container.firstElementChild!
    root[axis] = 60
    rerender(view(true, after))
    jest.advanceTimersByTime(550)
    expect([root.scrollLeft, root.scrollTop]).toEqual(axis === 'scrollLeft' ? [expected, 170] : [270, expected])
  })

  it.each(['scrollX', 'scrollY'])('finishes a smooth offset anchor while enabling %s', axis => {
    const view = (active: boolean, both = false) => (
      <ScrollView scrollX={both || axis !== 'scrollX'} scrollY={both || axis !== 'scrollY'} scrollWithAnimation
        scrollIntoView={active ? 'anchor' : undefined} scrollIntoViewOffset={20} scrollIntoViewAlignment='start'
      ><div id='anchor' /></ScrollView>
    )
    const { container, rerender } = render(view(false))
    const root = container.firstElementChild!
    root.firstElementChild!.getBoundingClientRect = () => ({
      top: 150 - root.scrollTop, left: 250 - root.scrollLeft, width: 20, height: 20,
    }) as DOMRect
    rerender(view(true))
    // The new axis will interrupt a native smooth scroll already in progress.
    root[axis === 'scrollX' ? 'scrollTop' : 'scrollLeft'] = 60
    rerender(view(true, true))
    jest.advanceTimersByTime(550)
    expect([root.scrollLeft, root.scrollTop]).toEqual([270, 170])
  })

  it.each(['scrollLeft', 'scrollTop'] as const)('finishes the other axis after %s interrupts a smooth anchor', axis => {
    const view = (active: boolean, value?: number) => (
      <ScrollView scrollX scrollY scrollWithAnimation scrollIntoViewOffset={0}
        scrollIntoView={active ? 'anchor' : undefined} scrollIntoViewAlignment='start' {...{ [axis]: value }}
      ><div id='anchor' /></ScrollView>
    )
    const { container, rerender } = render(view(false))
    const root = container.firstElementChild!
    root.firstElementChild!.getBoundingClientRect = () => ({
      top: 150 - root.scrollTop, left: 250 - root.scrollLeft, width: 20, height: 20,
    }) as DOMRect
    rerender(view(true))
    jest.advanceTimersByTime(50)
    expect(root.scrollLeft).toBeGreaterThan(0)
    expect(root.scrollLeft).toBeLessThan(250)
    expect(root.scrollTop).toBeGreaterThan(0)
    expect(root.scrollTop).toBeLessThan(150)
    rerender(view(true, 120))
    jest.advanceTimersByTime(600)
    expect([root.scrollLeft, root.scrollTop]).toEqual(axis === 'scrollLeft' ? [120, 150] : [250, 120])
  })

  it.each([undefined, 'scrollTop', 'scrollLeft'] as const)('stops the previous anchor while its replacement is hidden (controlled=%s)', axis => {
    const view = (id: string, value?: number) => (
      <ScrollView scrollX scrollY scrollWithAnimation scrollIntoView={id} scrollIntoViewOffset={0}
        scrollIntoViewAlignment='start' {...(axis && { [axis]: value })}
      ><div id='anchor' /><div id='next' data-hidden='true' /></ScrollView>
    )
    const { container, rerender } = render(view(''))
    const root = container.firstElementChild!
    const next = root.lastElementChild!
    root.firstElementChild!.getBoundingClientRect = () => ({
      top: 150 - root.scrollTop, left: 250 - root.scrollLeft, width: 20, height: 20,
    }) as DOMRect
    next.getBoundingClientRect = () => ({
      top: 300 - root.scrollTop, left: 350 - root.scrollLeft, width: 20, height: 20,
    }) as DOMRect
    rerender(view('anchor'))
    jest.advanceTimersByTime(80)
    // Even an explicit write to the same destination now owns that axis.
    const value = axis === 'scrollLeft' ? 250 : 150
    if (axis) rerender(view('anchor', value))
    const { scrollLeft, scrollTop } = root
    expect(scrollLeft).toBeGreaterThan(0)
    expect(scrollTop).toBeGreaterThan(0)
    rerender(view('next', value))
    jest.advanceTimersByTime(650)
    expect(root.scrollLeft).toBe(axis === 'scrollLeft' ? value : scrollLeft)
    expect(root.scrollTop).toBe(axis === 'scrollTop' ? value : scrollTop)
    next.removeAttribute('data-hidden')
    jest.advanceTimersByTime(950)
    expect([root.scrollLeft, root.scrollTop]).toEqual([350, 300])
    expect(jest.getTimerCount()).toBe(0)
  })

  it('falls back to controlled coordinates for an absent scoped anchor', () => {
    const { container } = render(
      <ScrollView scrollY scrollTop={300} scrollWithAnimation={false} scrollIntoView='missing' scrollIntoViewOffset={0} />
    )
    jest.advanceTimersByTime(500)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(container.firstElementChild!.scrollTop).toBe(300)
  })

  it.each([0, 20])('keeps CSS scroll-padding with an explicit offset (%d)', offset => {
    jest.spyOn(window, 'getComputedStyle').mockReturnValue({ scrollPaddingTop: '30%', scrollPaddingBottom: '10px' } as CSSStyleDeclaration)
    const container = document.createElement('div')
    const target = document.createElement('div')
    target.id = 'anchor'
    container.appendChild(target)
    Object.defineProperty(container, 'clientHeight', { value: 100 })
    scrollIntoViewWithOffset(container, target, { offset, scrollX: false, scrollY: true, alignment: 'start', behavior: 'auto' })
    expect(scrollTo).toHaveBeenCalledWith({ top: 120 + offset, behavior: 'auto' })
  })

  it('combines target scroll margin with scroll padding at zero offset', () => {
    const container = document.createElement('div')
    const target = document.createElement('div')
    target.id = 'anchor'
    container.appendChild(target)
    Object.defineProperty(container, 'clientHeight', { value: 200 })
    mockStyle(node => (
      node === target ? { scrollMarginTop: '15px' } : { scrollPaddingTop: '30px' }
    ))
    scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: false, scrollY: true, alignment: 'start', behavior: 'auto' })
    expect(scrollTo).toHaveBeenCalledWith({ top: 105, behavior: 'auto' })
  })

  it.each([
    { scale: 'none', zoom: '1', x: 1, y: 1 },
    { scale: '1.0025', zoom: '1', x: 1.0025, y: 1.0025 },
    { scale: '1.2 0.8', zoom: '1.1', x: 1.32, y: 0.88 },
  ])('keeps distant anchors accurate with fractional layout, scale $scale and zoom $zoom', ({ scale, zoom, x, y }) => {
    const parent = document.createElement('div')
    const container = document.createElement('div')
    const target = document.createElement('div')
    parent.appendChild(container)
    container.appendChild(target)
    mockStyle(node => (
      node === parent ? { scale } : node === container ? { getPropertyValue: (name: string) => name === 'zoom' ? zoom : '' } : {}
    ))
    Object.defineProperties(container, { offsetWidth: { value: 100 }, offsetHeight: { value: 100 } })
    container.getBoundingClientRect = () => ({ top: 0, left: 0, width: 100.25 * x, height: 100.25 * y }) as DOMRect
    target.getBoundingClientRect = () => ({ top: 10000 * y, left: 9000 * x, width: 20, height: 20 }) as DOMRect
    scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: true, scrollY: true, alignment: 'start', behavior: 'auto' })
    const [position] = scrollTo.mock.calls[0]
    expect(position.top).toBeCloseTo(10000)
    expect(position.left).toBeCloseTo(9000)
  })

  it.each([
    { style: { rotate: 'x 60deg' }, parent: {}, y: 75, height: 10, expected: 150 },
    { style: { rotate: '1 0 0 60deg' }, parent: {}, y: 75, height: 10, expected: 150 },
    { style: { transform: 'matrix3d(1,0,0,0,0,0.5,0.866025,0,0,-0.866025,0.5,0,0,0,0,1)' }, parent: {}, y: 75, height: 10, expected: 150 },
    { style: { transform: 'matrix(1,0,-1,1,0,0)' }, parent: { transform: 'matrix(1,0,1,1,0,0)' }, y: 150, height: 20, expected: 150 },
    { style: { transform: 'matrix(2,0,0,2,0,0)' }, parent: {}, y: 10000, height: 40, expected: 5000 },
  ])('maps transformed rects into the scrollport without rounded layout sizes %#', ({ style, parent, y, height, expected }) => {
    const wrapper = document.createElement('div')
    const container = document.createElement('div')
    const target = document.createElement('div')
    wrapper.appendChild(container)
    container.appendChild(target)
    mockStyle(node => (
      node === container ? style : node === wrapper ? parent : {}
    ))
    Object.defineProperty(container, 'offsetHeight', { value: 100 })
    container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100.4 * height / 20 }) as DOMRect
    target.getBoundingClientRect = () => ({ left: 0, top: y, width: 20, height }) as DOMRect
    scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: false, scrollY: true, alignment: 'start', behavior: 'auto' })
    expect(scrollTo.mock.calls[0][0].top).toBeCloseTo(expected)
  })

  it.each(['flat', 'preserve-3d', 'same element'])('projects depth only at the flattening boundary (%s)', mode => {
    const parent = document.createElement('div')
    const container = document.createElement('div')
    parent.appendChild(container)
    const target = document.createElement('div')
    const tilt = 'matrix3d(1,0,0,0,0,0.5,-0.8660254,0,0,0.8660254,0.5,0,0,0,0,1)'
    mockStyle(node => (
      node === container ? { transform: tilt, rotate: mode === 'same element' ? 'x 60deg' : 'none' }
        : node === parent && mode !== 'same element' ? { transformStyle: mode, rotate: 'x 60deg' } : {}
    ))
    target.getBoundingClientRect = () => ({ top: mode === 'flat' ? 37.5 : 150, height: 20 }) as DOMRect
    scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: false, scrollY: true, alignment: 'start', behavior: 'auto' })
    expect(scrollTo.mock.calls[0][0].top).toBeCloseTo(150)
  })

  it.each([
    ['start', 200, 300],
    ['end', 145.375, 240.75],
    ['nearest', 145.375, 240.75],
    ['center', 172.6875, 270.375],
  ] as const)('uses transformed anchor bounds for %s inside a skewed scrollport', (alignment, left, top) => {
    const container = document.createElement('div')
    const wrapper = container.appendChild(document.createElement('div'))
    const target = wrapper.appendChild(document.createElement('div'))
    // A classic vertical scrollbar takes 15px out of the computed content width.
    const portStyle = { transform: 'matrix(1,0,1,1,0,0)', width: '85px', height: '100px' }
    const targetStyle = {
      transform: 'matrix(1,0,0,2,0,0)',
      width: '16.25px',
      height: '18.375px',
      paddingLeft: '2px',
      paddingRight: '2px',
      borderTopWidth: '1px',
      borderBottomWidth: '1px',
    }
    mockStyle(node => (
      node === container ? portStyle : node === wrapper ? { scale: '1.5 1' } : targetStyle
    ))
    Object.defineProperties(container, {
      clientWidth: { value: 85 }, clientHeight: { value: 100 }, offsetWidth: { value: 100 }, offsetHeight: { value: 100 },
    })
    Object.defineProperties(target, { offsetWidth: { value: 20 }, offsetHeight: { value: 20 } })
    // The local 30.375 x 40.75 box at (200, 300) gains its height in width under skewX(45deg).
    container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect
    target.getBoundingClientRect = () => ({ left: 500, top: 300, width: 71.125, height: 40.75 }) as DOMRect
    scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: true, scrollY: true, alignment, behavior: 'auto' })
    expect(scrollTo).toHaveBeenCalledWith({ left, top, behavior: 'auto' })
  })

  it('keeps layout zoom but ignores individual transforms on an inline ancestor of the scrollport', () => {
    const wrapper = document.createElement('span')
    const container = wrapper.appendChild(document.createElement('div'))
    const target = container.appendChild(document.createElement('div'))
    const style = { display: 'inline', scale: '2', rotate: '90deg', getPropertyValue: (name: string) => name === 'zoom' ? '1.5' : '' }
    mockStyle(node => (node === wrapper ? style : {}))
    container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 150, height: 150 }) as DOMRect
    target.getBoundingClientRect = () => ({ left: 300, top: 450, width: 30, height: 30 }) as DOMRect
    scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: true, scrollY: true, alignment: 'start', behavior: 'auto' })
    expect(scrollTo).toHaveBeenCalledWith({ left: 200, top: 300, behavior: 'auto' })
  })

  it.each([
    ['span', 'inline', true, 0, 20],
    ['object', 'inline', true, 0, 20],
    ['span', 'inline-block', true, 20, 40],
    ['img', 'inline', false, 20, 40],
    ['canvas', 'inline', false, 20, 40],
    ['input', 'inline', false, 16, 40],
    ['select', 'inline', false, 18, 40],
    ['textarea', 'inline', false, 18, 40],
    ['button', 'inline', false, 18, 40],
    ['button', 'inline', true, 18, 40],
    ['button', 'inline', true, 0, 40],
    ['span', 'inline', false, 0, 20],
  ] as const)('composes effective transforms on %s with display %s (wrapper=%s, client=%i)', (tag, display, wrapper, clientSize, size) => {
    const container = document.createElement('div')
    const node = container.appendChild(document.createElement(tag))
    const target = wrapper ? node.appendChild(document.createElement('span')) : node
    mockStyle(element => (
      element === container ? { transform: 'matrix(1,0,1,1,0,0)' }
        : element === node ? { display, appearance: 'none', transform: 'matrix(2,0,0,2,0,0)' } : {}
    ))
    Object.defineProperties(node, { clientWidth: { value: clientSize }, clientHeight: { value: clientSize } })
    // The child still overflows a zero-sized button, unlike a text wrapper.
    if (wrapper && tag === 'button') Object.defineProperty(node, 'scrollWidth', { value: 20 })
    Object.defineProperties(container, { offsetWidth: { value: 100 }, offsetHeight: { value: 100 } })
    Object.defineProperties(target, { offsetWidth: { value: 20 }, offsetHeight: { value: 20 } })
    container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect
    target.getBoundingClientRect = () => ({ left: 500, top: 300, width: size * 2, height: size }) as DOMRect
    scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: true, scrollY: true, alignment: 'start', behavior: 'auto' })
    expect(scrollTo).toHaveBeenCalledWith({ left: 200, top: 300, behavior: 'auto' })
  })

  it.each([
    ['select', 10, 20, 2, 40],
    ['button', 0, 10, 2, 20],
    ['canvas', 0, 0.25, 40, 10],
    ['span', 0, 10, 2, 10],
    ['progress', 0, 200, 2, 0],
  ] as const)('aligns an inline %s with a zero-sized client area', (tag, border, layout, scale, size) => {
    const container = document.createElement('div')
    const target = container.appendChild(document.createElement(tag))
    const style = { display: 'inline', scale: String(scale), boxSizing: 'border-box', width: `${layout}px`, height: `${layout}px` }
    mockStyle(node => (
      node === container ? { transform: 'matrix(1,0,1,1,0,0)' } : style
    ))
    Object.defineProperties(container, { offsetWidth: { value: 100 }, offsetHeight: { value: 100 } })
    Object.defineProperties(target, {
      offsetWidth: { value: Math.round(layout) },
      offsetHeight: { value: size ? Math.round(layout) : 0 },
      clientLeft: { value: border },
      clientTop: { value: border },
    })
    container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect
    target.getBoundingClientRect = () => ({ left: 500, top: 300, width: size * 2, height: size }) as DOMRect
    scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: true, scrollY: true, alignment: 'start', behavior: 'auto' })
    expect(scrollTo).toHaveBeenCalledWith({ left: 200, top: 300, behavior: 'auto' })
  })

  it.each(['matrix3d', 'ancestor', 'transformed child'])('uses scrollport coordinates before %s perspective', mode => {
    const wrapper = document.createElement('div')
    const container = wrapper.appendChild(document.createElement('div'))
    const target = container.appendChild(document.createElement('div'))
    const perspective = mode === 'ancestor' ? '0' : '-0.001'
    const transform = `matrix3d(1,0,0,0,0,0.866025,0.5,${perspective},0,-0.5,0.866025,0,0,0,0,1)`
    const child = { scale: '2', rotate: '90deg', translate: '50% 30px', transformOrigin: '10px 10px' }
    mockStyle(node => (
      node === container ? { transform } : node === wrapper && mode === 'ancestor' ? { perspective: '500px' }
        : node === target && mode === 'transformed child' ? child : {}
    ))
    Object.defineProperties(target, {
      offsetParent: { value: container },
      offsetLeft: { value: 250 },
      offsetTop: { value: 300 },
      offsetHeight: { value: 20 },
      offsetWidth: { value: 20 },
    })
    container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 361 }) as DOMRect
    target.getBoundingClientRect = () => ({ left: 305.56, top: 240.56, width: 24, height: 22 }) as DOMRect
    scrollIntoViewWithOffset(container, target, { offset: 10, scrollX: true, scrollY: true, alignment: 'start', behavior: 'auto' })
    expect(scrollTo).toHaveBeenCalledWith({ left: 260, top: mode === 'transformed child' ? 330 : 310, behavior: 'auto' })
  })

  it.each([
    ['calc(50% + 10px) 30px', 230, 330],
    ['10px calc(50% + 10px)', 210, 320],
    ['calc(50% - 30px) 25% 0px', 190, 305],
  ] as const)('resolves the full translate expression under perspective (%s)', (translate, left, top) => {
    const outer = document.createElement('div')
    const container = outer.appendChild(document.createElement('div'))
    const target = container.appendChild(document.createElement('div'))
    Object.defineProperties(target, {
      offsetParent: { value: container },
      offsetLeft: { value: 200 },
      offsetTop: { value: 300 },
      offsetWidth: { value: 40 },
      offsetHeight: { value: 20 },
    })
    mockStyle(node => {
      if (node === outer) return { perspective: '500px' }
      if (node === target) return { translate }
      // jsdom has no layout engine. Check the expression and percentage basis passed to CSS.
      const value = (node as HTMLElement).style.left
      if (!value) return {}
      const size = parseFloat(node.parentElement!.style.width)
      expect(value).toBe(translate.match(/calc\([^)]+\)/)![0])
      return { left: `${size / 2 + (value.includes('-') ? -30 : 10)}px` }
    })
    const before = document.body.childElementCount
    scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: true, scrollY: true, alignment: 'start', behavior: 'auto' })
    expect(scrollTo).toHaveBeenCalledWith({ left, top, behavior: 'auto' })
    expect(document.body.childElementCount).toBe(before)
  })

  it.each([true, false])('maps zoomed boxes and intervening scrolls into the port under perspective (positioned=%s)', positioned => {
    const outer = document.createElement('div')
    const container = outer.appendChild(document.createElement('div'))
    const wrapper = container.appendChild(document.createElement('div'))
    const target = wrapper.appendChild(document.createElement('div'))
    mockStyle(node => node === outer ? { perspective: '500px' } : {
      getPropertyValue: key => key === 'zoom' ? node === wrapper ? '2' : node === target ? '1.5' : '1' : '',
    })
    Object.defineProperties(wrapper, { offsetParent: { value: container }, offsetTop: { value: 60 }, clientTop: { value: 6 } })
    Object.defineProperties(target, {
      offsetParent: { value: positioned ? wrapper : container },
      offsetTop: { value: positioned ? 100 : 144 },
      offsetHeight: { value: 20 },
    })
    Object.defineProperty(container, 'clientHeight', { value: 100 })
    wrapper.scrollTop = 24
    container.scrollTop = 50
    // (100 * 1.5 + 6 - 24 + 60) * 2 = 384. The target is 60px tall in the port.
    scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: false, scrollY: true, alignment: 'end', behavior: 'auto' })
    expect(scrollTo).toHaveBeenCalledWith({ top: 344, behavior: 'auto' })
  })

  it.each(['svg', 'static', 'perspective', 'scrollport', 'deferred'])('leaves outer scrolling untouched while measuring %s', mode => {
    const outer = document.createElement('div')
    const wrapper = outer.appendChild(document.createElement('div'))
    const container = wrapper.appendChild(document.createElement('div'))
    outer.scrollTop = 400
    wrapper.scrollLeft = -80
    const effect = jest.fn()
    const transform = mode === 'perspective' ? 'matrix3d(1,0,0,0,0,1,0,-0.001,0,0,1,0,0,0,0,1)' : 'matrix(1,1,0,1,0,0)'
    jest.spyOn(document, 'defaultView', 'get').mockReturnValue({
      HTMLElement,
      KeyframeEffect: effect,
      Animation: jest.fn(),
      getComputedStyle: (node: Element) => node === container
        ? { transform, perspective: mode === 'scrollport' ? '500px' : 'none' } : {},
    } as unknown as typeof window)
    const svg = !['perspective', 'scrollport'].includes(mode)
    const target = container.appendChild(svg
      ? document.createElementNS('http://www.w3.org/2000/svg', 'circle')
      : document.createElement('div'))
    if (svg) {
      // A static port shares the marker's offset parent, including its layout offset.
      const shift = mode === 'static' ? 40 : 0
      Object.defineProperties(container, { offsetLeft: { value: shift }, offsetTop: { value: shift } })
      const origin = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      const base = {
        a: 1,
        b: 1,
        c: 0,
        d: 1,
        inverse: () => ({ multiply: () => ({ a: 1, b: 0, c: 0, d: 1, e: shift, f: shift }) }),
      }
      origin.getScreenCTM = jest.fn(() => base as unknown as DOMMatrix)
      jest.spyOn(document, 'createElementNS').mockReturnValue(origin)
      Object.assign(target, {
        getScreenCTM: () => mode === 'deferred' ? null : base,
        getBBox: () => ({ x: 200, y: 300, width: 40, height: 20 }),
      })
    } else {
      Object.defineProperties(target, {
        offsetParent: { value: container },
        offsetLeft: { value: 200 },
        offsetTop: { value: 300 },
        offsetWidth: { value: 40 },
        offsetHeight: { value: 20 },
      })
    }
    const offset = mode === 'svg' ? 0 : 10
    const retry = scrollIntoViewWithOffset(container, target, { offset, scrollX: true, scrollY: true, alignment: 'start', behavior: 'auto' })
    // Even restoring the same scroll position would cancel a smooth scroll in progress.
    expect(effect).not.toHaveBeenCalled()
    expect([outer.scrollTop, wrapper.scrollLeft]).toEqual([400, -80])
    expect(Array.from(container.children)).toEqual([target])
    if (mode === 'deferred') {
      expect(retry).toEqual({ left: true, top: true })
      expect(scrollTo).not.toHaveBeenCalled()
    } else {
      expect(scrollTo.mock.instances).toEqual([container])
      expect(scrollTo).toHaveBeenCalledWith({ left: 200 + offset, top: 300 + offset, behavior: 'auto' })
    }
  })

  it('defers an unmeasurable SVG anchor without losing an explicit coordinate', () => {
    const container = document.createElement('div')
    const target = container.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'path'))
    mockStyle(node => (
      node === container ? { transform: 'matrix(1,0,1,1,0,0)' } : {}
    ))
    target.getBoundingClientRect = () => ({ left: 500, top: 300, width: 60, height: 20 }) as DOMRect
    const retry = scrollIntoViewWithOffset(container, target, {
      offset: 0, scrollX: true, scrollY: true, left: 90, alignment: 'start', behavior: 'auto',
    })
    expect(retry).toEqual({ left: false, top: true })
    expect(scrollTo).toHaveBeenCalledWith({ left: 90, behavior: 'auto' })
  })

  it('uses the visible axis after skewing a horizontally collapsed scrollport', () => {
    const container = document.createElement('div')
    const target = document.createElement('div')
    mockStyle(node => (
      node === container ? { transform: 'matrix(0,0,1,1,0,0)' } : {}
    ))
    container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
    target.getBoundingClientRect = () => ({ left: 150, top: 150, width: 20, height: 20 }) as DOMRect
    Object.defineProperty(container, 'offsetHeight', { value: 100 })
    Object.defineProperty(target, 'offsetHeight', { value: 20 })
    const retry = scrollIntoViewWithOffset(container, target, { offset: 0, scrollX: true, scrollY: true, alignment: 'start', behavior: 'auto' })
    expect(retry).toEqual({ left: true, top: false })
    expect(scrollTo).toHaveBeenCalledWith({ top: 150, behavior: 'auto' })
  })

  it.each(['resume', 'replace', 'clear', 'unmount'])('keeps a collapsed axis pending until %s', change => {
    let scale = '1 0'
    mockStyle(node => (
      node.id === 'port' ? { scale } : {}
    ))
    const view = (id: string, top?: number) => (
      <ScrollView id='port' scrollX scrollY scrollIntoView={id} scrollIntoViewOffset={10}
        scrollIntoViewAlignment='start' scrollWithAnimation={false} scrollTop={top}>
        <div id='anchor' />
      </ScrollView>
    )
    const { rerender, unmount, container } = render(view('anchor'))
    jest.advanceTimersByTime(1100)
    expect(scrollTo.mock.calls).toEqual([[{ left: 10, behavior: 'auto' }]])
    if (change === 'replace') rerender(view('anchor', 400))
    if (change === 'clear') rerender(view(''))
    if (change === 'unmount') unmount()
    scale = '1'
    jest.advanceTimersByTime(1200)
    if (change === 'resume') {
      expect(scrollTo).toHaveBeenCalledTimes(2)
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 160, behavior: 'auto' })
    } else {
      expect(scrollTo).toHaveBeenCalledTimes(1)
      if (change === 'replace') expect(container.firstElementChild!.scrollTop).toBe(400)
    }
    expect(jest.getTimerCount()).toBe(0)
  })

  it('converges nearest alignment in scaled containers and bypasses instance overrides', () => {
    const container = document.createElement('div')
    const target = document.createElement('div')
    mockStyle(node => (
      node === container ? { transform: 'matrix(2, 0, 0, 2, 0, 0)' } : {}
    ))
    Object.defineProperties(container, {
      offsetHeight: { value: 100 }, offsetWidth: { value: 100 }, clientHeight: { value: 100 },
    })
    container.getBoundingClientRect = () => ({ top: 0, left: 0, width: 200, height: 200 }) as DOMRect
    target.getBoundingClientRect = () => ({
      top: (300 - container.scrollTop) * 2, left: 0, width: 40, height: 40,
    }) as DOMRect
    scrollTo.mockImplementation(function (options) { this.scrollTop = options.top })
    container.scrollTo = jest.fn(() => { throw new Error('adapter called') })
    const options = { offset: 20, scrollY: true, scrollX: false, alignment: 'nearest' as const, behavior: 'auto' as const }
    scrollIntoViewWithOffset(container, target, options)
    const position = container.scrollTop
    scrollIntoViewWithOffset(container, target, options)
    expect(position).toBe(240)
    expect(container.scrollTop).toBe(position)
    expect(container.scrollTo).not.toHaveBeenCalled()
  })

  it('replaces a hidden anchor retry when the offset changes', () => {
    const view = (offset: number, hidden: boolean) => (
      <ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={offset} scrollIntoViewAlignment='start'>
        <div id='anchor' data-hidden={hidden} />
      </ScrollView>
    )
    const { rerender } = render(view(0, true))
    jest.advanceTimersByTime(100)
    expect(scrollTo).not.toHaveBeenCalled()
    rerender(view(200, false))
    jest.advanceTimersByTime(500)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 350, behavior: 'smooth' })
  })
})
