import { scrollIntoViewWithOffset } from '@tarojs/shared'
import { render } from '@testing-library/react'
import React from 'react'

import ScrollView from '../src/components/scroll-view'

describe('controlled anchor scrolling', () => {
  let scrollTo: jest.Mock
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo')
  beforeEach(() => {
    jest.useFakeTimers()
    scrollTo = jest.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, writable: true, value: scrollTo })
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      return { top: this.id === 'anchor' ? 150 : 0, left: 0, width: 100, height: 20 } as DOMRect
    })
  })
  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollTo', original)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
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

  it('falls back to controlled coordinates for an absent scoped anchor', () => {
    const { container } = render(
      <ScrollView scrollY scrollTop={300} scrollWithAnimation={false} scrollIntoView='missing' scrollIntoViewOffset={0} />
    )
    jest.advanceTimersByTime(500)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(container.firstElementChild!.scrollTop).toBe(300)
  })

  it('converges nearest alignment in scaled containers and bypasses instance overrides', () => {
    const container = document.createElement('div')
    const target = document.createElement('div')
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

  it('cancels delayed initialization when the offset changes', () => {
    const content = <div id='anchor' />
    const { rerender } = render(<ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={0} scrollIntoViewAlignment='start'>{content}</ScrollView>)
    jest.advanceTimersByTime(100)
    rerender(<ScrollView scrollY scrollIntoView='anchor' scrollIntoViewOffset={200} scrollIntoViewAlignment='start'>{content}</ScrollView>)
    jest.advanceTimersByTime(500)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 350, behavior: 'smooth' })
  })
})
