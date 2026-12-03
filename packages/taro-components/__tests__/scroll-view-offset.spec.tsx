import { h } from '@stencil/core'
import { newSpecPage } from '@stencil/core/testing'

import { ScrollView } from '../src/components/scroll-view/scroll-view'

it('scrolls the stencil container with an offset', async () => {
  const page = await newSpecPage({
    components: [ScrollView],
    template: () => h('taro-scroll-view-core', {
      scrollY: true, mpScrollIntoViewOffset: -20, mpScrollIntoViewAlignment: 'start',
    }, h('div', { id: 'anchor' }, 'target')),
  })
  const root = page.root!
  const target = root.querySelector<HTMLElement>('#anchor')!
  root.getBoundingClientRect = () => ({ top: 10, left: 0 }) as DOMRect
  target.getBoundingClientRect = () => ({ top: 160, left: 0, width: 20, height: 20 }) as DOMRect
  Object.defineProperty(root, 'clientTop', { value: 0 })
  Object.defineProperty(root, 'clientHeight', { value: 100 })
  root.scrollTop = 0
  const scrollTo = jest.spyOn(page.win.HTMLElement.prototype, 'scrollTo')
  try {
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    expect(scrollTo).toHaveBeenCalledWith({ top: 130, behavior: 'auto' })
  } finally {
    scrollTo.mockRestore()
  }
})

it('aligns a zero-offset stencil anchor to the RTL inline start', async () => {
  const page = await newSpecPage({
    components: [ScrollView],
    template: () => h('taro-scroll-view-core', {
      scrollX: true, mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
    }, h('div', { id: 'anchor' }, 'target')),
  })
  const root = page.root!
  const target = root.querySelector<HTMLElement>('#anchor')!
  root.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect
  target.getBoundingClientRect = () => ({ left: -250, width: 50 }) as DOMRect
  Object.defineProperty(root, 'clientLeft', { value: 0 })
  Object.defineProperty(root, 'clientWidth', { value: 200 })
  root.scrollLeft = 0
  const scrollTo = jest.spyOn(page.win.HTMLElement.prototype, 'scrollTo')
  const computedStyle = jest.spyOn(page.win, 'getComputedStyle').mockReturnValue({ direction: 'rtl' } as CSSStyleDeclaration)
  try {
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    expect(scrollTo).toHaveBeenCalledWith({ left: -400, behavior: 'auto' })
  } finally {
    computedStyle.mockRestore()
    scrollTo.mockRestore()
  }
})
