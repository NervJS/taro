import { h } from '@stencil/core'
import { newSpecPage, SpecPage } from '@stencil/core/testing'

import { MovableArea } from '../src/components/movable-area/movable-area'
import { MovableView } from '../src/components/movable-area/movable-view'

function mockAreaStyle () {
  return jest.spyOn(window, 'getComputedStyle').mockReturnValue({
    borderLeftWidth: '0px',
    borderRightWidth: '0px',
    borderTopWidth: '0px',
    borderBottomWidth: '0px',
    paddingLeft: '0px',
    paddingRight: '0px',
    paddingTop: '0px',
    paddingBottom: '0px',
  } as CSSStyleDeclaration)
}

describe('MovableArea', () => {
  let page: SpecPage

  it('base', async () => {
    page = await newSpecPage({
      components: [MovableArea, MovableView],
      template: () => (<taro-movable-area-core style='height: 200px; width: 200px; background: red;'>
        <taro-movable-view-core style='height: 50px; width: 50px; background: blue;' direction='all'>
          带我走
        </taro-movable-view-core>
      </taro-movable-area-core>),
    })
    expect(page.root).toMatchSnapshot()
  })

  it('measures only new views when children change', async () => {
    const OriginalObserver = globalThis.MutationObserver
    let onMutation: MutationCallback | undefined
    globalThis.MutationObserver = class {
      constructor (callback: MutationCallback) { onMutation = callback }
      observe () {}
      disconnect () {}
    } as unknown as typeof MutationObserver
    let getComputedStyle: jest.SpyInstance
    try {
      page = await newSpecPage({
        components: [MovableArea],
        html: '<taro-movable-area-core></taro-movable-area-core>',
      })
      getComputedStyle = mockAreaStyle()
      page.root.getBoundingClientRect = () => ({ width: 280, height: 80 }) as DOMRect
      const view = document.createElement('taro-movable-view-core')
      const setParent = jest.fn(() => { view.style.transform = 'translateX(0px)' })
      view.setParent = setParent
      page.root.appendChild(view)
      onMutation?.([{ type: 'childList', target: page.root } as MutationRecord], {} as MutationObserver)
      expect(setParent).toHaveBeenCalledWith({ element: page.root, area: { width: 280, height: 80 } })

      view.style.transform = 'translateX(20px)'
      const sibling = document.createElement('div')
      page.root.appendChild(sibling)
      onMutation?.([{ type: 'childList', target: page.root } as MutationRecord], {} as MutationObserver)
      expect(setParent).toHaveBeenCalledTimes(1)
      expect(view.style.transform).toBe('translateX(20px)')

      const added = document.createElement('taro-movable-view-core')
      const setAddedParent = jest.fn()
      added.setParent = setAddedParent
      page.root.appendChild(added)
      onMutation?.([{ type: 'childList', target: page.root } as MutationRecord], {} as MutationObserver)
      expect(setAddedParent).toHaveBeenCalledWith({ element: page.root, area: { width: 280, height: 80 } })
      expect(setParent).toHaveBeenCalledTimes(1)
      expect(view.style.transform).toBe('translateX(20px)')

      page.root.appendChild(document.createElement('div'))
      Object.defineProperty(page.root, 'offsetWidth', { configurable: true, value: 300 })
      page.root.getBoundingClientRect = () => ({ width: 300, height: 80 }) as DOMRect
      onMutation?.([
        { type: 'childList', target: page.root } as MutationRecord,
        { type: 'attributes', attributeName: 'style', target: page.root } as MutationRecord,
      ], {} as MutationObserver)
      expect(setParent).toHaveBeenCalledWith({ element: page.root, area: { width: 300, height: 80 } })
      expect(setAddedParent).toHaveBeenCalledWith({ element: page.root, area: { width: 300, height: 80 } })
    } finally {
      getComputedStyle?.mockRestore()
      globalThis.MutationObserver = OriginalObserver
    }
  })

  describe('remeasuring an ordinary MovableView', () => {
    let onMutation: MutationCallback
    let area: HTMLElement
    let view: HTMLTaroMovableViewCoreElement

    async function resize (width: number, height: number, type: 'attributes' | 'childList' = 'attributes') {
      Object.defineProperties(area, {
        offsetWidth: { configurable: true, value: width },
        offsetHeight: { configurable: true, value: height },
      })
      area.getBoundingClientRect = () => ({ width, height }) as DOMRect
      const mutation: Partial<MutationRecord> = { type, target: area, attributeName: type === 'attributes' ? 'style' : null }
      onMutation([mutation as MutationRecord], {} as MutationObserver)
      await page.waitForChanges()
    }

    beforeEach(async () => {
      jest.spyOn(globalThis, 'MutationObserver').mockImplementation(callback => ({
        observe (element) {
          if (element.nodeName === 'TARO-MOVABLE-AREA-CORE') onMutation = callback
        },
        disconnect () {},
        takeRecords: () => [],
      }))
      page = await newSpecPage({
        components: [MovableArea, MovableView],
        template: () => <taro-movable-area-core>
          <taro-movable-view-core direction='horizontal' animation={false} />
        </taro-movable-area-core>,
      })
      mockAreaStyle()
      area = page.root!
      view = area.querySelector('taro-movable-view-core')!
      view.getBoundingClientRect = () => ({ width: 40, height: 40 }) as DOMRect
      await resize(100, 40)
      const finger = (screenX: number) => ({ screenX, screenY: 0 })
      // Stencil 的模拟窗口未声明原生触摸事件，Host 监听器保留驼峰事件名。
      view.dispatchEvent(Object.assign(new Event('touchStart'), { touches: [finger(0)] }))
      view.dispatchEvent(Object.assign(new Event('touchMove'), { touches: [finger(20)] }))
      view.dispatchEvent(Object.assign(new Event('touchEnd'), { touches: [], changedTouches: [finger(20)] }))
      expect(view.style.transform).toContain('translateX(20px)')
    })

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it('keeps X when a new sibling increases the area height', async () => {
      const setParent = jest.spyOn(MovableView.prototype, 'setParent')
      area.appendChild(document.createElement('div'))
      await resize(100, 80, 'childList')
      expect(setParent).toHaveBeenCalledWith({ element: area, area: { width: 100, height: 80 } })
      expect(view.style.transform).toContain('translateX(20px)')
    })

    it('keeps the dragged position after a style resize', async () => {
      area.style.width = '120px'
      await resize(120, 40)
      expect(view.style.transform).toContain('translateX(20px)')
    })

    it('clamps the dragged position to a smaller area', async () => {
      await resize(50, 40)
      expect(view.style.transform).toContain('translateX(10px)')
    })

    it('uses the property position when switching areas', async () => {
      await view.setParent({ element: document.createElement('div'), area: { width: 100, height: 40 } })
      expect(view.style.transform).toContain('translateX(0px)')
    })

    it('does not emit change when remeasurement clamps the position', async () => {
      const onChange = jest.fn()
      view.addEventListener('change', onChange)
      await resize(50, 40)
      expect(view.style.transform).toContain('translateX(10px)')
      expect(onChange).not.toHaveBeenCalled()
    })

    it('allows the dragged position outside smaller bounds when outOfBounds is set', async () => {
      view.outOfBounds = true
      await resize(50, 40)
      expect(view.style.transform).toContain('translateX(20px)')
    })
  })
})
