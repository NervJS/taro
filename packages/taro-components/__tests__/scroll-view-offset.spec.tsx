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
  const scrollTo = jest.spyOn(page.doc.defaultView!.HTMLElement.prototype, 'scrollTo')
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
  const scrollTo = jest.spyOn(page.doc.defaultView!.HTMLElement.prototype, 'scrollTo')
  const computedStyle = jest.spyOn(page.win, 'getComputedStyle').mockReturnValue({ direction: 'rtl' } as CSSStyleDeclaration)
  try {
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    expect(scrollTo).toHaveBeenCalledWith({ left: -400, behavior: 'auto' })
  } finally {
    computedStyle.mockRestore()
    scrollTo.mockRestore()
  }
})

// newSpecPage does not disconnect the component when it discards the mock DOM.
const mountedViews: ScrollView[] = []
afterEach(() => {
  for (const view of mountedViews.splice(0)) view.disconnectedCallback()
})

async function createOffsetFixture (props = {}) {
  const page = await newSpecPage({
    components: [ScrollView],
    template: () => h('taro-scroll-view-core', { scrollY: true, ...props },
      h('div', { id: 'anchor' }, 'target')),
  })
  mountedViews.push(page.rootInstance)
  const root = page.root!
  const target = root.querySelector<HTMLElement>('#anchor')!
  root.scrollTop = 0
  root.scrollLeft = 0
  target.getClientRects = () => ({ length: 1 } as DOMRectList)
  root.getBoundingClientRect = () => ({ top: 0, left: 0, height: 100, width: 100 }) as DOMRect
  target.getBoundingClientRect = () => ({
    top: 150 - root.scrollTop, left: 250 - root.scrollLeft, width: 20, height: 20,
  }) as DOMRect
  Object.defineProperties(root, {
    clientTop: { value: 0 },
    clientHeight: { value: 100, configurable: true },
    clientLeft: { value: 0 },
    clientWidth: { value: 100 },
  })
  target.scrollIntoView = jest.fn()
  const scrollTo = jest.spyOn(page.doc.defaultView!.HTMLElement.prototype, 'scrollTo')
    .mockImplementation((options: any) => {
      if (options.top !== undefined) root.scrollTop = options.top
      if (options.left !== undefined) root.scrollLeft = options.left
    })
  return { page, root, target, scrollTo }
}

function mockScrollFrames () {
  const frames: FrameRequestCallback[] = []
  const requestFrame = jest.spyOn(globalThis, 'requestAnimationFrame')
    .mockImplementation(callback => frames.push(callback))
  const now = jest.spyOn(Date, 'now').mockReturnValue(1000)
  return {
    frames,
    advance (time: number) {
      now.mockReturnValue(time)
      frames.splice(0).forEach(frame => frame(time))
    },
    restore () {
      now.mockRestore()
      requestFrame.mockRestore()
    },
  }
}

it('measures each animated offset frame from the original position', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: true, animated: true, mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  const frames = mockScrollFrames()
  try {
    root.scrollTop = 350
    root.scrollLeft = 50
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    frames.advance(1100)
    frames.advance(1250)
    expect([root.scrollLeft, root.scrollTop]).toEqual([150, 250])
    frames.advance(1500)
    expect([root.scrollLeft, root.scrollTop]).toEqual([250, 150])
    expect(frames.frames).toHaveLength(0)
  } finally {
    frames.restore()
    scrollTo.mockRestore()
  }
})

it.each(['resume', 'replace', 'disable', 'input'])('stops both frames while hidden and respects later writes (%s)', async mode => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: true, animated: true, mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  jest.useFakeTimers()
  const frames = mockScrollFrames()
  let hidden = false
  root.getClientRects = () => ({ length: hidden ? 0 : 1 } as DOMRectList)
  try {
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    frames.advance(1100)
    expect([root.scrollLeft, root.scrollTop]).toEqual([50, 30])
    hidden = true
    if (mode === 'replace') await page.rootInstance.mpScrollToMethod({ top: 0 })
    frames.advance(1200)
    expect(frames.frames).toHaveLength(0)
    expect([root.scrollLeft, root.scrollTop]).toEqual([50, 30])
    if (mode === 'disable') root.setAttribute('scroll-x', 'false')
    jest.advanceTimersByTime(1100)
    hidden = false
    if (mode === 'input') root.dispatchEvent(new Event('touchstart'))
    jest.advanceTimersByTime(500)
    frames.advance(1800)
    const expected = mode === 'input' ? [50, 30] : [mode === 'disable' ? 50 : 250, mode === 'replace' ? 0 : 150]
    expect([root.scrollLeft, root.scrollTop]).toEqual(expected)
    expect(jest.getTimerCount()).toBe(0)
  } finally {
    page.rootInstance.disconnectedCallback()
    frames.restore()
    jest.useRealTimers()
    scrollTo.mockRestore()
  }
})

it.each(['before', 'after'])('cancels only anchor frames when clearing the request %s it pauses', async timing => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: true, animated: true, mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  jest.useFakeTimers()
  const frames = mockScrollFrames()
  root.getClientRects = () => ({ length: root.hidden ? 0 : 1 } as DOMRectList)
  try {
    root.setAttribute('scroll-into-view', 'anchor')
    await Promise.resolve()
    frames.advance(1100)
    expect([root.scrollLeft, root.scrollTop]).toEqual([50, 30])
    root.hidden = true
    if (timing === 'after') frames.advance(1200)
    root.setAttribute('scroll-into-view', '')
    await page.rootInstance.mpScrollToMethod({ top: 400 })
    await Promise.resolve()
    frames.advance(1300)
    root.hidden = false
    jest.advanceTimersByTime(550)
    frames.advance(1900)
    expect([root.scrollLeft, root.scrollTop]).toEqual([50, 400])
    expect(jest.getTimerCount()).toBe(0)
  } finally {
    page.rootInstance.disconnectedCallback()
    frames.restore()
    jest.useRealTimers()
    scrollTo.mockRestore()
  }
})

it('invalidates both animated axes even when reconnected before the next frame', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: true, animated: true, mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  const frames = mockScrollFrames()
  try {
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    frames.advance(1100)
    page.rootInstance.disconnectedCallback()
    frames.advance(1600)
    expect([root.scrollLeft, root.scrollTop]).toEqual([50, 30])
    expect(frames.frames).toHaveLength(0)
  } finally {
    frames.restore()
    scrollTo.mockRestore()
  }
})

it.each([
  { axis: 'top', animated: true },
  { axis: 'left', animated: true },
  { axis: 'top', animated: false },
])('stops a native smooth anchor at the current $axis before its first frame (animated=$animated)', async ({ axis, animated }) => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: axis === 'left', scrollY: axis === 'top', animated: true, mpScrollIntoViewOffset: 20,
  })
  const frames = mockScrollFrames()
  const position = axis === 'top' ? 'scrollTop' : 'scrollLeft'
  try {
    scrollTo.mockImplementation(() => {})
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
    root.setAttribute('scroll-with-animation', String(animated))
    root.setAttribute(`scroll-${axis}`, '0')
    // Simulate the final compositor frame that can arrive after cancellation.
    root[position] = 2
    frames.advance(1016)
    expect(root[position]).toBe(0)
  } finally {
    frames.restore()
    scrollTo.mockRestore()
  }
})

it.each(['prop', 'method'])('stops a smooth offset scroll when the %s anchor is cleared', async entry => {
  const { page, root, scrollTo } = await createOffsetFixture({ animated: true, mpScrollIntoViewOffset: 0 })
  try {
    if (entry === 'prop') root.setAttribute('scroll-into-view', 'anchor')
    else await page.rootInstance.mpScrollIntoViewMethod('anchor')
    await Promise.resolve()
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
    root.scrollTop = 45
    if (entry === 'prop') root.setAttribute('scroll-into-view', '')
    else await page.rootInstance.mpScrollIntoViewMethod('')
    await Promise.resolve()
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, top: 45, behavior: 'instant' })
  } finally {
    page.rootInstance.disconnectedCallback()
    scrollTo.mockRestore()
  }
})

it.each([undefined, 0])('stops native scrolling at a hidden replacement anchor (offset=%s)', async offset => {
  const { page, root, target, scrollTo } = await createOffsetFixture({
    scrollX: true, scrollY: false, animated: true, mpScrollIntoViewOffset: offset, mpScrollIntoViewAlignment: 'start',
  })
  const next = root.appendChild(page.doc.createElement('div'))
  next.id = 'next'
  next.scrollIntoView = jest.fn()
  next.getClientRects = () => ({ length: 0 } as DOMRectList)
  try {
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    expect(offset === undefined ? target.scrollIntoView : scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
    root.scrollLeft = 75
    await page.rootInstance.mpScrollIntoViewMethod('next')
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 75, top: 0, behavior: 'instant' })
    expect(next.scrollIntoView).not.toHaveBeenCalled()
  } finally {
    page.rootInstance.disconnectedCallback()
    scrollTo.mockRestore()
  }
})

it.each(['resume', 'replace'])('stops the old native scroll once when the replacement axis collapses (%s)', async mode => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: true, scrollY: false, animated: true, mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  const next = root.appendChild(page.doc.createElement('div'))
  next.id = 'next'
  let scale = 1
  next.getClientRects = () => ({ length: 1 } as DOMRectList)
  next.getBoundingClientRect = () => ({ left: (350 - root.scrollLeft) * scale, width: 20 * scale }) as DOMRect
  const style = jest.spyOn(page.win, 'getComputedStyle').mockImplementation(node => (
    node === root ? { scale: `${scale} 1` } : {}
  ) as CSSStyleDeclaration)
  jest.useFakeTimers()
  try {
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    expect(scrollTo).toHaveBeenCalledWith({ left: 250, behavior: 'smooth' })
    root.scrollLeft = 75
    scale = 0
    scrollTo.mockClear()
    root.setAttribute('scroll-with-animation', 'false')
    root.setAttribute('scroll-into-view', 'next')
    await Promise.resolve()
    expect(scrollTo).toHaveBeenCalledWith({ left: 75, top: 0, behavior: 'instant' })
    jest.advanceTimersByTime(1050)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    if (mode === 'replace') await page.rootInstance.mpScrollToMethod({ left: 400 })
    scale = 1
    jest.advanceTimersByTime(500)
    expect(root.scrollLeft).toBe(mode === 'replace' ? 400 : 350)
    expect(jest.getTimerCount()).toBe(0)
  } finally {
    page.rootInstance.disconnectedCallback()
    jest.useRealTimers()
    style.mockRestore()
    scrollTo.mockRestore()
  }
})

it('does not correct a canceled native animation over a newer coordinate', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({ animated: true, mpScrollIntoViewOffset: 0 })
  const frames = mockScrollFrames()
  try {
    scrollTo.mockImplementation(() => {})
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    root.setAttribute('scroll-top', '0')
    await page.rootInstance.mpScrollToMethod({ top: 400 })
    expect(root.scrollTop).toBe(400)
    root.scrollTop += 2
    frames.advance(1016)
    expect(root.scrollTop).toBe(400)
  } finally {
    frames.restore()
    scrollTo.mockRestore()
  }
})

it.each(['left', 'top'])('finishes the other axis when scroll-%s interrupts an animated offset anchor', async axis => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: true, animated: true, mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  const frames = mockScrollFrames()
  try {
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    frames.advance(1100)
    expect(root.scrollLeft).toBeGreaterThan(0)
    expect(root.scrollLeft).toBeLessThan(250)
    expect(root.scrollTop).toBeGreaterThan(0)
    expect(root.scrollTop).toBeLessThan(150)
    root.setAttribute(`scroll-${axis}`, '120')
    frames.advance(1700)
    expect([root.scrollLeft, root.scrollTop]).toEqual(axis === 'left' ? [120, 150] : [250, 120])
  } finally {
    frames.restore()
    scrollTo.mockRestore()
  }
})

it.each(['scroll-x', 'scroll-into-view-offset'])('stops old anchor frames after removing %s', async attribute => {
  const { page, root, target, scrollTo } = await createOffsetFixture({
    scrollX: true,
    animated: true,
    mpScrollIntoView: 'anchor',
    mpScrollIntoViewOffset: 20,
    mpScrollIntoViewAlignment: 'start',
  })
  const animation = mockScrollFrames()
  target.scrollIntoView = jest.fn(() => {
    root.scrollLeft = 250
    root.scrollTop = 150
  })
  try {
    root.setAttribute('scroll-into-view-offset', '20')
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    animation.advance(1100)
    const left = root.scrollLeft
    root.setAttribute('scroll-with-animation', 'false')
    if (attribute === 'scroll-x') root.setAttribute(attribute, 'false')
    else root.removeAttribute(attribute)
    await page.waitForChanges()
    if (attribute === 'scroll-into-view-offset') expect(target.scrollIntoView).toHaveBeenCalledTimes(1)
    animation.advance(1700)
    expect([root.scrollLeft, root.scrollTop]).toEqual(attribute === 'scroll-x' ? [left, 170] : [250, 150])
  } finally {
    animation.restore()
    scrollTo.mockRestore()
  }
})

it.each([
  { axis: 'x', offset: 0, position: { left: 250 } },
  { axis: 'y', offset: 20, position: { top: 170 } },
])('reapplies the offset anchor after rendering the first scroll-$axis axis', async ({ axis, offset, position }) => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollY: false, mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: offset, mpScrollIntoViewAlignment: 'start',
  })
  let scrollable = false
  scrollTo.mockImplementation(() => { scrollable = root.classList.contains(`taro-scroll-view__scroll-${axis}`) })
  try {
    root.setAttribute(`scroll-${axis}`, 'true')
    await page.waitForChanges()
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith({ ...position, behavior: 'auto' })
    expect(scrollable).toBe(true)
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([
  { axis: 'x', coordinate: 'top', value: 400, offset: 0, left: 250, top: 400, axisFirst: true },
  { axis: 'x', coordinate: 'top', value: 400, offset: 0, left: 250, top: 400, axisFirst: false },
  { axis: 'y', coordinate: 'left', value: 120, offset: 20, left: 120, top: 170, axisFirst: true },
  { axis: 'y', coordinate: 'left', value: 120, offset: 20, left: 120, top: 170, axisFirst: false },
  { axis: 'x', coordinate: 'left', value: 0, offset: 20, left: 0, top: 170, axisFirst: true },
])('keeps scroll-$coordinate=$value when enabling scroll-$axis (axis first=$axisFirst)', async ({
  axis, coordinate, value, offset, left, top, axisFirst
}) => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: axis !== 'x',
    scrollY: axis !== 'y',
    animated: true,
    mpScrollIntoView: 'anchor',
    mpScrollIntoViewOffset: offset,
    mpScrollIntoViewAlignment: 'start',
  })
  const frames = mockScrollFrames()
  try {
    if (axisFirst) root.setAttribute(`scroll-${axis}`, 'true')
    root.setAttribute(`scroll-${coordinate}`, String(value))
    if (!axisFirst) root.setAttribute(`scroll-${axis}`, 'true')
    await page.waitForChanges()
    frames.advance(1100)
    expect(root.scrollTop).toBeGreaterThan(0)
    expect(root.scrollTop).toBeLessThan(top)
    frames.advance(1600)
    expect([root.scrollLeft, root.scrollTop]).toEqual([left, top])
  } finally {
    frames.restore()
    scrollTo.mockRestore()
  }
})

it('does not reuse a controlled coordinate from a previous render when enabling an axis', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.setAttribute('scroll-top', '400')
    await page.waitForChanges()
    expect(root.scrollTop).toBe(400)
    root.setAttribute('scroll-x', 'true')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([250, 150])
  } finally {
    scrollTo.mockRestore()
  }
})

it.each(['x', 'y'])('retains a coordinate when both axes start disabled (scroll-%s first)', async first => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollY: false, mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.setAttribute('scroll-top', '400')
    root.setAttribute(`scroll-${first}`, 'true')
    root.setAttribute(first === 'x' ? 'scroll-y' : 'scroll-x', 'true')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([250, 400])
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([
  { axis: 'x', coordinate: 'top', left: 250, top: 400 },
  { axis: 'y', coordinate: 'left', left: 400, top: 150 },
])('keeps a standalone imperative $coordinate before enabling scroll-$axis', async ({
  axis, coordinate, left, top
}) => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: axis !== 'x',
    scrollY: axis !== 'y',
    mpScrollIntoView: 'anchor',
    mpScrollIntoViewOffset: 0,
    mpScrollIntoViewAlignment: 'start',
  })
  try {
    await page.rootInstance.mpScrollToMethod({ [coordinate]: 400 })
    root.setAttribute(`scroll-${axis}`, 'true')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([left, top])
  } finally {
    scrollTo.mockRestore()
  }
})

it('expires a standalone scrollTo even when it causes no render', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor',
    mpScrollIntoViewOffset: 0,
    mpScrollIntoViewAlignment: 'start',
  })
  try {
    await page.rootInstance.mpScrollToMethod({ top: 400 })
    await new Promise(resolve => setTimeout(resolve, 0))
    root.setAttribute('scroll-x', 'true')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([250, 150])
  } finally {
    page.rootInstance.disconnectedCallback()
    scrollTo.mockRestore()
  }
})

it('keeps the latest coordinate when scrollTo follows a prop before enabling another axis', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.setAttribute('scroll-top', '400')
    await page.rootInstance.mpScrollToMethod({ top: 320 })
    root.setAttribute('scroll-x', 'true')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([250, 320])
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([
  { axis: 'x', coordinate: 'top', offset: 0, left: 250, top: 400 },
  { axis: 'y', coordinate: 'left', offset: 20, left: 400, top: 170 },
])('keeps an imperative $coordinate when scroll-$axis is enabled before render', async ({
  axis, coordinate, offset, left, top
}) => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: axis !== 'x',
    scrollY: axis !== 'y',
    mpScrollIntoView: 'anchor',
    mpScrollIntoViewOffset: offset,
    mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.setAttribute(`scroll-${axis}`, 'true')
    await page.rootInstance.mpScrollToMethod({ [coordinate]: 400, animated: false })
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([left, top])
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([
  { anchorFirst: false, alignment: 'start', left: 520, top: 320 },
  { anchorFirst: true, alignment: 'start', left: 520, top: 400 },
  { anchorFirst: false, alignment: 'end', left: 440, top: 240 },
  { anchorFirst: true, alignment: 'end', left: 440, top: 400 },
])('orders imperative scrolling after an axis change (anchor first=$anchorFirst, alignment=$alignment)', async ({
  anchorFirst, alignment, left, top
}) => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 20, mpScrollIntoViewAlignment: 'start',
  })
  const next = page.doc.createElement('div')
  next.id = 'next'
  next.getBoundingClientRect = jest.fn(() => ({
    top: 300 - root.scrollTop, left: 500 - root.scrollLeft, width: 20, height: 20,
  }) as DOMRect)
  root.appendChild(next)
  try {
    root.setAttribute('scroll-x', 'true')
    if (!anchorFirst) await page.rootInstance.mpScrollToMethod({ left: 120, top: 400 })
    await page.rootInstance.mpScrollIntoViewMethod('next')
    if (anchorFirst) await page.rootInstance.mpScrollToMethod({ top: 400 })
    root.setAttribute('scroll-into-view-alignment', alignment)
    expect(next.getBoundingClientRect).not.toHaveBeenCalled()
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([left, top])
  } finally {
    scrollTo.mockRestore()
  }
})

it('preserves a queued fallback when an imperative anchor has one collapsed axis', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  const style = jest.spyOn(page.win, 'getComputedStyle').mockImplementation(node => (
    node === root ? { scale: '1 0' } : {}
  ) as CSSStyleDeclaration)
  try {
    root.setAttribute('scroll-x', 'true')
    await page.rootInstance.mpScrollToMethod({ left: 120, top: 400 })
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([250, 400])
    root.setAttribute('scroll-into-view', '')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([250, 400])
  } finally {
    page.rootInstance.disconnectedCallback()
    style.mockRestore()
    scrollTo.mockRestore()
  }
})

it.each(['prop', 'method', 'replace', 'clear', 'disconnect', 'half scale'])('retries only collapsed axes after scale returns (%s)', async change => {
  const { page, root, target, scrollTo } = await createOffsetFixture({
    scrollX: true, mpScrollIntoViewOffset: 20, mpScrollIntoViewAlignment: 'start',
  })
  let x = 0
  let y = 0
  root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100 * x, height: 100 * y }) as DOMRect
  target.getBoundingClientRect = () => ({
    left: (250 - root.scrollLeft) * x, top: (150 - root.scrollTop) * y, width: 20 * x, height: 20 * y,
  }) as DOMRect
  const style = jest.spyOn(page.win, 'getComputedStyle').mockImplementation(node => (
    node === root ? { transform: `matrix(${x},0,0,${y},0,0)` } : {}
  ) as CSSStyleDeclaration)
  jest.useFakeTimers()
  try {
    if (change === 'method') await page.rootInstance.mpScrollIntoViewMethod('anchor')
    else root.setAttribute('scroll-into-view', 'anchor')
    await Promise.resolve()
    jest.advanceTimersByTime(1050)
    expect(scrollTo).not.toHaveBeenCalled()
    y = change === 'half scale' ? 0.5 : 1
    jest.advanceTimersByTime(500)
    expect(scrollTo.mock.calls).toEqual([[{ top: 170, behavior: 'auto' }]])
    root.scrollTop = 300
    if (change === 'replace') root.setAttribute('scroll-left', '400')
    if (change === 'clear') root.setAttribute('scroll-into-view', '')
    if (change === 'disconnect') page.rootInstance.disconnectedCallback()
    await Promise.resolve()
    x = 1
    y = 1
    jest.advanceTimersByTime(1100)
    const resume = change === 'prop' || change === 'method' || change === 'half scale'
    expect([root.scrollLeft, root.scrollTop]).toEqual([resume ? 270 : change === 'replace' ? 400 : 0, 300])
    expect(scrollTo).toHaveBeenCalledTimes(resume ? 2 : 1)
    expect(jest.getTimerCount()).toBe(0)
  } finally {
    page.rootInstance.disconnectedCallback()
    jest.useRealTimers()
    style.mockRestore()
    scrollTo.mockRestore()
  }
})

it.each(['resize', 'enable X', 'hidden', 'input', 'coordinate', 'clear', 'disconnect'])('rechecks a clamped offset mount after %s', async mode => {
  const { page, root, target, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  // Start the mount with the fixture's measured geometry and a controlled clock.
  page.rootInstance.disconnectedCallback()
  target.getClientRects = () => ({ length: target.hidden ? 0 : 1 } as DOMRectList)
  scrollTo.mockImplementation((options: ScrollToOptions | number, y?: number) => {
    const { top, left } = typeof options === 'number' ? { left: options, top: y } : options
    if (top !== undefined) root.scrollTop = Math.min(top, 220 - root.clientHeight)
    if (left !== undefined) root.scrollLeft = left
  })
  jest.useFakeTimers()
  try {
    page.rootInstance.componentDidLoad()
    page.rootInstance.componentDidRender()
    expect(root.scrollTop).toBe(120)
    if (mode === 'enable X') {
      root.setAttribute('scroll-x', 'true')
      root.setAttribute('scroll-left', '80')
      page.rootInstance.componentDidRender()
    }
    Object.defineProperty(root, 'clientHeight', { value: 40 })
    if (mode !== 'resize' && mode !== 'enable X') {
      target.hidden = true
      jest.advanceTimersByTime(550)
      expect(root.scrollTop).toBe(120)
      if (mode === 'input') root.dispatchEvent(new Event('wheel'))
      if (mode === 'coordinate') await page.rootInstance.mpScrollToMethod({ top: 80 })
      if (mode === 'clear') root.setAttribute('scroll-into-view', '')
      if (mode === 'disconnect') page.rootInstance.disconnectedCallback()
      await Promise.resolve()
      target.hidden = false
    }
    jest.advanceTimersByTime(1100)
    const resume = mode === 'resize' || mode === 'hidden' || mode === 'enable X'
    if (mode === 'enable X') expect(root.scrollLeft).toBe(80)
    expect(root.scrollTop).toBe(resume ? 150 : mode === 'coordinate' ? 80 : 120)
    expect(scrollTo).toHaveBeenCalledTimes(mode === 'enable X' ? 3 : resume ? 2 : 1)
    expect(jest.getTimerCount()).toBe(0)
  } finally {
    page.rootInstance.disconnectedCallback()
    jest.useRealTimers()
    scrollTo.mockRestore()
  }
})

it.each(['enable', 'coordinate', 'other coordinate', 'new anchor'])('respects input across repeated offset axis changes (%s)', async mode => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.dispatchEvent(new Event('wheel'))
    root.scrollTop = 70
    root.setAttribute('scroll-x', 'true')
    if (mode === 'coordinate') root.setAttribute('scroll-top', '80')
    if (mode === 'other coordinate') root.setAttribute('scroll-left', '90')
    if (mode === 'new anchor') root.setAttribute('scroll-into-view-offset', '20')
    await page.waitForChanges()
    const expected = mode === 'new anchor' ? [270, 170] : [mode === 'other coordinate' ? 90 : 250, mode === 'coordinate' ? 80 : 70]
    expect([root.scrollLeft, root.scrollTop]).toEqual(expected)
    root.setAttribute('scroll-x', 'false')
    await page.waitForChanges()
    root.setAttribute('scroll-x', 'true')
    await page.waitForChanges()
    // A new coordinate ends input protection on its own axis for future renders.
    expect(root.scrollTop).toBe(mode === 'coordinate' ? 150 : expected[1])
  } finally {
    scrollTo.mockRestore()
  }
})

it.each(['mount', 'prop', 'method', 'clear method'])('retries a hidden native anchor only while requested (%s)', async entry => {
  const { page, root, target, scrollTo } = await createOffsetFixture({
    mpScrollIntoViewAlignment: 'start', mpScrollIntoView: entry === 'mount' ? 'anchor' : undefined,
  })
  const hidden = entry === 'prop' ? root : target
  hidden.getClientRects = () => ({ length: hidden.hidden ? 0 : 1 } as DOMRectList)
  target.scrollIntoView = jest.fn(() => { root.scrollTop = 150 })
  jest.useFakeTimers()
  try {
    hidden.hidden = true
    if (entry === 'mount') page.rootInstance.componentDidLoad()
    else if (entry === 'prop') root.setAttribute('scroll-into-view', 'anchor')
    else await page.rootInstance.mpScrollIntoViewMethod('anchor')
    await Promise.resolve()
    jest.advanceTimersByTime(1050)
    expect(target.scrollIntoView).not.toHaveBeenCalled()
    if (entry === 'clear method') await page.rootInstance.mpScrollIntoViewMethod('')
    hidden.hidden = false
    jest.advanceTimersByTime(1050)
    expect(root.scrollTop).toBe(entry === 'clear method' ? 0 : 150)
    expect(target.scrollIntoView).toHaveBeenCalledTimes(entry === 'clear method' ? 0 : 1)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  } finally {
    page.rootInstance.disconnectedCallback()
    jest.useRealTimers()
    scrollTo.mockRestore()
  }
})

describe('hidden offset anchors', () => {
  let fixture: Awaited<ReturnType<typeof createOffsetFixture>>

  beforeEach(async () => {
    fixture = await createOffsetFixture({
      scrollX: true, mpScrollIntoViewOffset: 20, mpScrollIntoViewAlignment: 'start',
    })
    const { target } = fixture
    target.hidden = true
    target.getClientRects = () => ({ length: target.hidden ? 0 : 1 } as DOMRectList)
    jest.useFakeTimers()
  })

  afterEach(() => {
    fixture.scrollTo.mockRestore()
    jest.clearAllTimers()
    jest.useRealTimers()
  })

  it.each(['prop', 'method'])('cancels an initially hidden %s anchor on input but accepts a new request', async entry => {
    const { page, root, target, scrollTo } = fixture
    if (entry === 'prop') root.setAttribute('scroll-into-view', 'anchor')
    else await page.rootInstance.mpScrollIntoViewMethod('anchor')
    await Promise.resolve()
    jest.advanceTimersByTime(550)
    root.dispatchEvent(new Event('wheel'))
    root.scrollTop = 70
    target.hidden = false
    jest.advanceTimersByTime(550)
    expect(jest.getTimerCount()).toBe(0)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(root.scrollTop).toBe(70)
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    expect([root.scrollLeft, root.scrollTop]).toEqual([270, 170])
  })

  it.each(['prop', 'method'])('resumes a hidden %s anchor on the axis without a newer coordinate', async entry => {
    const { page, root, target, scrollTo } = fixture
    if (entry === 'prop') root.setAttribute('scroll-into-view', 'anchor')
    else await page.rootInstance.mpScrollIntoViewMethod('anchor')
    await Promise.resolve()
    jest.advanceTimersByTime(1100)
    expect(scrollTo).not.toHaveBeenCalled()

    if (entry === 'prop') root.setAttribute('scroll-top', '400')
    else await page.rootInstance.mpScrollToMethod({ left: 120 })
    await Promise.resolve()
    target.hidden = false
    jest.advanceTimersByTime(1100)
    expect([root.scrollLeft, root.scrollTop]).toEqual(entry === 'prop' ? [270, 400] : [120, 170])
    expect(scrollTo).toHaveBeenCalledTimes(1)
  })

  it('keeps a hidden imperative anchor when swapping axes in one render', async () => {
    const { root, target, page, scrollTo } = fixture
    root.setAttribute('scroll-x', 'false')
    // Flush the batch without advancing the layout retry clock.
    page.rootInstance.componentDidRender()
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    root.setAttribute('scroll-y', 'false')
    root.setAttribute('scroll-x', 'true')
    page.rootInstance.componentDidRender()
    target.hidden = false
    jest.advanceTimersByTime(550)
    expect(scrollTo.mock.calls).toEqual([[{ left: 270, behavior: 'auto' }]])
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each([0, 400])('keeps scroll-top=%s written in the same batch as a hidden anchor', async top => {
    const { root, target } = fixture
    root.scrollTop = 300
    root.setAttribute('scroll-into-view', 'anchor')
    root.setAttribute('scroll-top', String(top))
    await Promise.resolve()
    expect([root.scrollLeft, root.scrollTop]).toEqual([0, top])
    target.hidden = false
    jest.advanceTimersByTime(500)
    expect([root.scrollLeft, root.scrollTop]).toEqual([270, top])
  })

  it('replaces only the fallback coordinate when a queued imperative anchor appears', async () => {
    const { page, root, target } = fixture
    root.setAttribute('scroll-into-view', 'previous')
    const fallback = page.rootInstance.mpScrollToMethod({ left: 120, top: 400 })
    const anchor = page.rootInstance.mpScrollIntoViewMethod('anchor')
    root.setAttribute('scroll-top', '350')
    await Promise.all([fallback, anchor])
    expect([root.scrollLeft, root.scrollTop]).toEqual([120, 350])
    target.hidden = false
    jest.advanceTimersByTime(500)
    expect([root.scrollLeft, root.scrollTop]).toEqual([270, 350])
  })

  it.each(['same batch', 'removed target', 'cleared request', 'removed offset'])('retains coordinates while the scrollport is hidden (%s)', async mode => {
    const { root, target, scrollTo } = fixture
    let hidden = true
    root.getClientRects = () => ({ length: hidden ? 0 : 1 } as DOMRectList)
    let position = 0
    Object.defineProperty(root, 'scrollTop', {
      get: () => hidden ? 0 : position,
      set: value => { if (!hidden) position = value },
    })
    root.setAttribute('scroll-into-view-offset', '20')
    root.setAttribute('scroll-into-view', 'anchor')
    if (mode !== 'same batch') await Promise.resolve()
    root.setAttribute('scroll-top', '400')
    if (mode === 'same batch') root.setAttribute('scroll-left', '120')
    if (mode === 'removed target') target.remove()
    if (mode === 'cleared request') root.setAttribute('scroll-into-view', '')
    if (mode === 'removed offset') root.removeAttribute('scroll-into-view-offset')
    await Promise.resolve()
    jest.advanceTimersByTime(650)
    hidden = false
    target.hidden = false
    jest.advanceTimersByTime(550)
    expect(root.scrollTop).toBe(400)
    expect(scrollTo).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  })

  it('rejects an imperative target moved into a nested view before the batch runs', async () => {
    const { page, root, target, scrollTo } = fixture
    const nested = page.doc.createElement('taro-scroll-view-core')
    root.appendChild(nested)
    root.setAttribute('scroll-into-view', 'previous')
    const coordinate = page.rootInstance.mpScrollToMethod({ top: 400 })
    const anchor = page.rootInstance.mpScrollIntoViewMethod('anchor')
    nested.appendChild(target)
    target.hidden = false
    await Promise.all([coordinate, anchor])
    expect(root.scrollTop).toBe(400)
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('rechecks a hidden zero-offset anchor by ID when its node is replaced', async () => {
    const { page, root, target, scrollTo } = fixture
    root.setAttribute('scroll-into-view-offset', '0')
    root.setAttribute('scroll-into-view', 'anchor')
    await Promise.resolve()
    jest.advanceTimersByTime(1100)
    const replacement = page.doc.createElement('div')
    replacement.id = target.id
    replacement.getClientRects = () => ({ length: 1 } as DOMRectList)
    replacement.getBoundingClientRect = target.getBoundingClientRect
    root.replaceChild(replacement, target)
    jest.advanceTimersByTime(500)
    expect(scrollTo).toHaveBeenCalledWith({ left: 250, top: 150, behavior: 'auto' })
  })

  it.each(['clear', 'scrollTo', 'disconnect'])('cancels a hidden anchor on %s', async change => {
    const { page, root, target, scrollTo } = fixture
    root.setAttribute('scroll-into-view', 'anchor')
    await Promise.resolve()
    jest.advanceTimersByTime(600)
    expect(jest.getTimerCount()).toBe(1)
    if (change === 'clear') root.setAttribute('scroll-into-view', '')
    else if (change === 'scrollTo') await page.rootInstance.mpScrollToMethod({ left: 100, top: 200 })
    else {
      root.remove()
      // newSpecPage does not deliver native disconnection callbacks.
      page.rootInstance.disconnectedCallback()
    }
    await Promise.resolve()
    expect(jest.getTimerCount()).toBe(0)
    target.hidden = false
    jest.advanceTimersByTime(1100)
    expect(scrollTo).not.toHaveBeenCalled()
  })
})

it.each([0, 20])('defers an anchor without a layout box at offset %s but keeps independent coordinates', async offset => {
  const { page, root, target, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: offset,
  })
  target.getClientRects = () => ({ length: 0 } as DOMRectList)
  target.getBoundingClientRect = jest.fn(() => ({ top: 0, left: 0, width: 0, height: 0 }) as DOMRect)
  try {
    root.scrollTop = 300
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    expect(root.scrollTop).toBe(300)
    root.setAttribute('scroll-x', 'true')
    root.setAttribute('scroll-left', '120')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([120, 300])
    expect(target.getBoundingClientRect).not.toHaveBeenCalled()
    expect(scrollTo).not.toHaveBeenCalled()
  } finally {
    page.rootInstance.disconnectedCallback()
    scrollTo.mockRestore()
  }
})

it.each([false, true])('checks an imperative anchor after the axis renders (visible=%s)', async visible => {
  const { page, root, target, scrollTo } = await createOffsetFixture({
    mpScrollIntoViewOffset: 20, mpScrollIntoViewAlignment: 'start',
  })
  target.getClientRects = jest.fn(() => ({
    length: visible && root.classList.contains('taro-scroll-view__scroll-x') ? 1 : 0,
  }) as DOMRectList)
  try {
    root.setAttribute('scroll-x', 'true')
    await page.rootInstance.mpScrollToMethod({ left: 120, top: 400 })
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    root.setAttribute('scroll-top', '350')
    expect(target.getClientRects).not.toHaveBeenCalled()
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([visible ? 270 : 120, 350])
  } finally {
    page.rootInstance.disconnectedCallback()
    scrollTo.mockRestore()
  }
})

it('rejects a target moved into a nested view after enabling an axis', async () => {
  const { page, root, target, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    const nested = page.doc.createElement('taro-scroll-view-core')
    root.appendChild(nested)
    root.setAttribute('scroll-x', 'true')
    nested.appendChild(target)
    root.setAttribute('scroll-top', '400')
    await page.waitForChanges()
    expect(scrollTo).not.toHaveBeenCalled()
    expect([root.scrollLeft, root.scrollTop]).toEqual([0, 400])
  } finally {
    scrollTo.mockRestore()
  }
})

it.each(['', 'missing', 'next'])('retains fallback coordinates unless a replacement anchor resolves (%s)', async selector => {
  const { page, root, target, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    const next = page.doc.createElement('div')
    next.id = 'next'
    next.getBoundingClientRect = target.getBoundingClientRect
    root.appendChild(next)
    root.setAttribute('scroll-x', 'true')
    await page.rootInstance.mpScrollToMethod({ left: 120, top: 400 })
    await page.rootInstance.mpScrollIntoViewMethod('anchor')
    root.setAttribute('scroll-into-view', selector)
    root.setAttribute('scroll-left', '0')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([0, selector === 'next' ? 150 : 400])
  } finally {
    scrollTo.mockRestore()
  }
})

it('ignores a missing imperative anchor without losing the queued scrollTo', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.setAttribute('scroll-x', 'true')
    await page.rootInstance.mpScrollToMethod({ top: 400 })
    await page.rootInstance.mpScrollIntoViewMethod('missing')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([250, 400])
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([false, true])('retains per-axis animation settings for queued scrollTo (animated=%s)', async animated => {
  const { page, root, scrollTo } = await createOffsetFixture({
    animated: !animated, mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 20, mpScrollIntoViewAlignment: 'start',
  })
  const animation = mockScrollFrames()
  try {
    root.setAttribute('scroll-x', 'true')
    await page.rootInstance.mpScrollToMethod({ top: 400, animated, duration: 200 })
    await page.waitForChanges()
    animation.advance(1100)
    expect([root.scrollLeft, root.scrollTop]).toEqual(animated ? [270, 200] : [54, 400])
    animation.advance(1600)
    expect([root.scrollLeft, root.scrollTop]).toEqual([270, 400])
  } finally {
    animation.restore()
    scrollTo.mockRestore()
  }
})

it('keeps separate scrollTo options across multiple writes before the first scrollable render', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollY: false, mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0,
  })
  const animation = mockScrollFrames()
  try {
    root.setAttribute('scroll-x', 'true')
    root.setAttribute('scroll-y', 'true')
    await page.rootInstance.mpScrollToMethod({ top: 400, animated: true, duration: 200 })
    await page.rootInstance.mpScrollToMethod({ left: 120, animated: false })
    await page.waitForChanges()
    animation.advance(1100)
    expect([root.scrollLeft, root.scrollTop]).toEqual([120, 200])
    animation.advance(1600)
    expect([root.scrollLeft, root.scrollTop]).toEqual([120, 400])
  } finally {
    animation.restore()
    scrollTo.mockRestore()
  }
})

it('applies a queued zero-duration scroll immediately without starting animation frames', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollY: false, mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0,
  })
  const animation = mockScrollFrames()
  try {
    root.setAttribute('scroll-x', 'true')
    await page.rootInstance.mpScrollToMethod({ left: 120, animated: true, duration: 0 })
    await page.waitForChanges()
    expect(root.scrollLeft).toBe(120)
    expect(animation.frames).toHaveLength(0)
  } finally {
    animation.restore()
    scrollTo.mockRestore()
  }
})

it.each([
  ['scroll-x', 'scroll-top', 'scrollTop'],
  ['scroll-y', 'scroll-left', 'scrollLeft'],
] as const)('keeps the other coordinate when disabling %s', async (axis, attr, prop) => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: true, mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.setAttribute('scroll-into-view', 'anchor')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([250, 150])
    root.setAttribute(attr, '400')
    await page.waitForChanges()
    expect(root[prop]).toBe(400)
    root.setAttribute(axis, 'false')
    await page.waitForChanges()
    expect(root[prop]).toBe(400)
    expect(scrollTo).toHaveBeenCalledTimes(1)
  } finally {
    scrollTo.mockRestore()
  }
})

it('drops the animation request for an axis disabled before render', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.setAttribute('scroll-x', 'true')
    await page.rootInstance.mpScrollToMethod({ left: 120, animated: true })
    root.setAttribute('scroll-x', 'false')
    await page.waitForChanges()
    expect(scrollTo).toHaveBeenCalledWith({ top: 150, behavior: 'auto' })
  } finally {
    scrollTo.mockRestore()
  }
})

it('keeps a queued coordinate if the offset anchor is missing after an axis change', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'missing', mpScrollIntoViewOffset: 0,
  })
  try {
    root.setAttribute('scroll-x', 'true')
    root.setAttribute('scroll-top', '400')
    await page.waitForChanges()
    expect(scrollTo).not.toHaveBeenCalled()
    expect(root.scrollTop).toBe(400)
  } finally {
    scrollTo.mockRestore()
  }
})

it('lets a newer offset supersede a coordinate queued after an axis change', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.setAttribute('scroll-x', 'true')
    root.setAttribute('scroll-top', '400')
    root.setAttribute('scroll-into-view-offset', '20')
    await page.waitForChanges()
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect([root.scrollLeft, root.scrollTop]).toEqual([270, 170])
  } finally {
    scrollTo.mockRestore()
  }
})

it('coalesces axis changes with the final offset and alignment', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'center',
  })
  try {
    root.setAttribute('scroll-into-view-offset', '20')
    root.setAttribute('scroll-x', 'true')
    root.setAttribute('scroll-into-view-alignment', 'start')
    await page.waitForChanges()
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith({ left: 270, top: 170, behavior: 'auto' })
  } finally {
    scrollTo.mockRestore()
  }
})

it('does not reapply a native anchor when the scroll axes change without an offset', async () => {
  const { page, root, target, scrollTo } = await createOffsetFixture({ mpScrollIntoView: 'anchor' })
  try {
    root.setAttribute('scroll-x', 'true')
    await page.waitForChanges()
    expect(target.scrollIntoView).not.toHaveBeenCalled()
    expect(scrollTo).not.toHaveBeenCalled()
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([false, true])('coalesces anchor and offset updates regardless of write order (%s)', async offsetFirst => {
  const { page, root, target, scrollTo } = await createOffsetFixture({ mpScrollIntoViewAlignment: 'start' })
  try {
    if (offsetFirst) {
      root.setAttribute('scroll-into-view-offset', '20')
      root.setAttribute('scroll-into-view', 'anchor')
    } else {
      root.setAttribute('scroll-into-view', 'anchor')
      root.setAttribute('scroll-into-view-offset', '20')
    }
    await page.waitForChanges()
    expect(target.scrollIntoView).not.toHaveBeenCalled()
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(root.scrollTop).toBe(170)
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([false, true])('uses the final offset and alignment together (%s)', async offsetFirst => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'center',
  })
  try {
    if (offsetFirst) {
      root.setAttribute('scroll-into-view-offset', '20')
      root.setAttribute('scroll-into-view-alignment', 'start')
    } else {
      root.setAttribute('scroll-into-view-alignment', 'start')
      root.setAttribute('scroll-into-view-offset', '20')
    }
    await page.waitForChanges()
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(root.scrollTop).toBe(170)
  } finally {
    scrollTo.mockRestore()
  }
})

it('ignores a repeated numeric coordinate after an offset change', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.setAttribute('scroll-top', '400')
    await page.waitForChanges()
    root.setAttribute('scroll-into-view-offset', '20')
    root.setAttribute('scroll-top', '400.0')
    await page.waitForChanges()
    expect(root.scrollTop).toBe(170)
  } finally {
    scrollTo.mockRestore()
  }
})

it('applies the new offset after a wrapper repeats the controlled coordinate', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  try {
    root.scrollTop = 400
    root.setAttribute('scroll-into-view-offset', '20')
    root.scrollTop = 400
    await page.waitForChanges()
    expect(root.scrollTop).toBe(170)
    root.setAttribute('scroll-top', '350')
    await page.waitForChanges()
    expect(root.scrollTop).toBe(350)
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([
  { next: { top: 100 }, left: 400, top: 100 },
  { next: { left: 120 }, left: 120, top: 400 },
  { next: { left: 400, top: 0 }, left: 400, top: 0 },
  { next: { top: 100, left: 120, animated: true }, left: 120, top: 100 },
])('interrupts only the animations superseded by $next', async ({ next, left, top }) => {
  const { page, root, scrollTo } = await createOffsetFixture({ scrollX: true })
  const animation = mockScrollFrames()
  try {
    await page.rootInstance.mpScrollToMethod({ top: 400, left: 400, animated: true })
    await page.rootInstance.mpScrollToMethod(next)
    expect([root.scrollLeft, root.scrollTop]).toEqual(next.animated ? [0, 0] : [next.left ?? 0, next.top ?? 0])
    animation.advance(1600)
    expect([root.scrollLeft, root.scrollTop]).toEqual([left, top])
    expect(animation.frames).toHaveLength(0)
  } finally {
    animation.restore()
    scrollTo.mockRestore()
  }
})

it('does not let an earlier animated coordinate overwrite the latest offset', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 0, mpScrollIntoViewAlignment: 'start',
  })
  const animation = mockScrollFrames()
  try {
    await page.rootInstance.mpScrollToMethod({ top: 100 })
    await page.rootInstance.mpScrollToMethod({ top: 400, animated: true })
    expect(animation.frames).toHaveLength(1)
    root.setAttribute('scroll-into-view-offset', '20')
    await page.waitForChanges()
    expect(root.scrollTop).toBe(170)
    animation.advance(1600)
    expect(root.scrollTop).toBe(170)
    expect(animation.frames).toHaveLength(0)
  } finally {
    animation.restore()
    scrollTo.mockRestore()
  }
})

it('restores native lookup for an external anchor after removing the offset', async () => {
  const { page, root, scrollTo } = await createOffsetFixture({
    mpScrollIntoView: 'anchor', mpScrollIntoViewOffset: 20, mpScrollIntoViewAlignment: 'start',
  })
  try {
    const external = page.doc.createElement('div')
    external.id = 'external'
    external.scrollIntoView = jest.fn()
    page.body.appendChild(external)
    root.setAttribute('scroll-into-view-offset', '20')
    root.setAttribute('scroll-into-view', 'external')
    root.removeAttribute('scroll-into-view-offset')
    await page.waitForChanges()
    expect(external.scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'start', inline: 'nearest' })
  } finally {
    scrollTo.mockRestore()
  }
})

it.each(['move', 'nested', 'reuse', 'late'])('rejects a queued native anchor in another scroll view (%s)', async change => {
  const { page, root, target, scrollTo } = await createOffsetFixture({ scrollX: true })
  const other = page.doc.createElement('taro-scroll-view-core')
  const replacement = page.doc.createElement('div')
  replacement.id = 'anchor'
  replacement.scrollIntoView = jest.fn()
  try {
    if (change === 'nested') root.appendChild(other)
    else page.body.appendChild(other)
    if (change === 'late') target.remove()
    root.setAttribute('scroll-into-view', 'anchor')
    root.setAttribute('scroll-left', '120')
    if (change === 'reuse' || change === 'late') {
      target.remove()
      other.appendChild(replacement)
    } else {
      other.appendChild(target)
    }
    await page.waitForChanges()
    expect(target.scrollIntoView).not.toHaveBeenCalled()
    expect(replacement.scrollIntoView).not.toHaveBeenCalled()
    expect(root.scrollLeft).toBe(120)
  } finally {
    scrollTo.mockRestore()
  }
})

it('keeps a same-ID replacement in the original scroll view when a sibling reuses the ID', async () => {
  const { page, root, target, scrollTo } = await createOffsetFixture()
  const sibling = page.doc.createElement('taro-scroll-view-core')
  const replacement = page.doc.createElement('div')
  replacement.id = target.id
  replacement.scrollIntoView = jest.fn()
  try {
    page.body.insertBefore(sibling, root)
    root.setAttribute('scroll-into-view', 'anchor')
    sibling.appendChild(target)
    root.appendChild(replacement)
    await page.waitForChanges()
    expect(target.scrollIntoView).not.toHaveBeenCalled()
    expect(replacement.scrollIntoView).toHaveBeenCalledTimes(1)
  } finally {
    scrollTo.mockRestore()
  }
})

it('rejects a queued native anchor moved out together with its nested scroll view', async () => {
  const { page, root, target, scrollTo } = await createOffsetFixture()
  const nested = page.doc.createElement('taro-scroll-view-core')
  try {
    root.appendChild(nested)
    nested.appendChild(target)
    root.setAttribute('scroll-into-view', 'anchor')
    page.body.appendChild(nested)
    await page.waitForChanges()
    expect(target.scrollIntoView).not.toHaveBeenCalled()
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([false, true])('accepts a late local ID with special characters (offset added=%s)', async offset => {
  const { page, root, target, scrollTo } = await createOffsetFixture({ mpScrollIntoViewAlignment: 'start' })
  try {
    root.setAttribute('scroll-into-view', 'item.1')
    if (offset) root.setAttribute('scroll-into-view-offset', '20')
    target.id = 'item.1'
    await page.waitForChanges()
    expect(target.scrollIntoView).toHaveBeenCalledTimes(offset ? 0 : 1)
    expect(root.scrollTop).toBe(offset ? 170 : 0)
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([[false, false], [false, true], [true, false], [true, true]])('keeps no-offset write order (React marker=%s, anchor first=%s)', async (marker, anchorFirst) => {
  const { page, root, target, scrollTo } = await createOffsetFixture({ mpScrollIntoViewAlignment: 'start' })
  const el = root as HTMLElement & { __taroLegacyScrollAnchor?: boolean }
  const anchor = () => el.setAttribute('scroll-into-view', 'anchor')
  const coordinate = () => el.setAttribute('scroll-top', '400')
  target.scrollIntoView = jest.fn(() => { el.scrollTop = 150 })
  try {
    if (marker) el.__taroLegacyScrollAnchor = true
    if (anchorFirst) {
      anchor()
      coordinate()
    } else {
      coordinate()
      anchor()
    }
    el.__taroLegacyScrollAnchor = false
    await page.waitForChanges()
    expect(target.scrollIntoView).toHaveBeenCalledTimes(!marker && anchorFirst ? 0 : 1)
    expect(el.scrollTop).toBe(anchorFirst ? 400 : 150)
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([
  { scrollX: false, scrollY: true, attribute: 'scroll-left', value: '400', left: 0, top: 150 },
  { scrollX: true, scrollY: false, attribute: 'scroll-top', value: '400', left: 250, top: 0 },
  { scrollX: true, scrollY: true, attribute: 'scroll-left', value: '400', left: 400, top: 150 },
  { scrollX: true, scrollY: true, attribute: 'scroll-top', value: '400', left: 250, top: 400 },
  { scrollX: true, scrollY: true, attribute: 'scroll-left', value: '0', left: 0, top: 150 },
  { scrollX: true, scrollY: true, attribute: 'scroll-top', value: '0', left: 250, top: 0 },
  { scrollX: true, scrollY: true, attribute: 'scroll-top', value: 'invalid', left: 250, top: 150 },
])('preserves anchor axes not changed by $attribute=$value (x=$scrollX, y=$scrollY)', async ({
  scrollX, scrollY, attribute, value, left, top
}) => {
  const { page, root, target, scrollTo } = await createOffsetFixture({
    scrollX, scrollY, mpScrollIntoViewAlignment: 'start',
  })
  root.scrollLeft = 0
  target.scrollIntoView = jest.fn(() => {
    if (scrollX) root.scrollLeft = 250
    if (scrollY) root.scrollTop = 150
  })
  try {
    root.setAttribute('scroll-into-view', 'anchor')
    root.setAttribute(attribute, value)
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([left, top])
  } finally {
    scrollTo.mockRestore()
  }
})

it('does not let a queued native anchor override a newer imperative anchor', async () => {
  const { page, root, target, scrollTo } = await createOffsetFixture()
  const next = page.doc.createElement('div')
  next.id = 'next'
  next.scrollIntoView = jest.fn(() => { root.scrollTop = 300 })
  root.appendChild(next)
  target.scrollIntoView = jest.fn(() => { root.scrollTop = 150 })
  try {
    root.setAttribute('scroll-into-view', 'anchor')
    await page.rootInstance.mpScrollIntoViewMethod('next')
    await page.waitForChanges()
    expect(root.scrollTop).toBe(300)
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([
  { axis: 'top', left: 250, top: 400 },
  { axis: 'left', left: 400, top: 150 },
])('preserves an imperative $axis write after a queued native anchor', async ({ axis, left, top }) => {
  const { page, root, target, scrollTo } = await createOffsetFixture({ scrollX: true })
  target.scrollIntoView = jest.fn(() => {
    root.scrollLeft = 250
    root.scrollTop = 150
  })
  try {
    root.setAttribute('scroll-into-view', 'anchor')
    await page.rootInstance.mpScrollToMethod({ [axis]: 400, animated: false })
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([left, top])
  } finally {
    scrollTo.mockRestore()
  }
})

it.each(['left', 'top'])('keeps a return to zero after an intervening scroll-%s write', async axis => {
  const { page, root, target, scrollTo } = await createOffsetFixture({ scrollX: true })
  target.scrollIntoView = jest.fn(() => {
    root.scrollLeft = 250
    root.scrollTop = 150
  })
  try {
    root.setAttribute('scroll-into-view', 'anchor')
    root.setAttribute(`scroll-${axis}`, '400')
    root.setAttribute(`scroll-${axis}`, '0')
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual(axis === 'left' ? [0, 150] : [250, 0])
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([
  { axis: 'left', marker: false },
  { axis: 'top', marker: false },
  { axis: 'left', marker: true },
  { axis: 'top', marker: true },
])('keeps a changed scroll-$axis after the user scrolls back to zero (React marker=$marker)', async ({ axis, marker }) => {
  const { page, root, target, scrollTo } = await createOffsetFixture({ scrollX: true })
  const el = root as HTMLElement & { __taroLegacyScrollAnchor?: boolean }
  target.scrollIntoView = jest.fn(() => {
    root.scrollLeft = 250
    root.scrollTop = 150
  })
  try {
    root.setAttribute(`scroll-${axis}`, '400')
    await page.waitForChanges()
    page.rootInstance.upperAndLower = jest.fn()
    root.scrollLeft = root.scrollTop = 0
    root.dispatchEvent(new page.doc.defaultView!.Event('scroll'))

    el.__taroLegacyScrollAnchor = marker
    root.setAttribute('scroll-into-view', 'anchor')
    root.setAttribute(`scroll-${axis}`, '0')
    el.__taroLegacyScrollAnchor = false
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual(axis === 'left' ? [0, 150] : [250, 0])
  } finally {
    scrollTo.mockRestore()
  }
})

it.each(['left', 'top'])('applies the first scroll-%s=0 when clearing a native anchor', async axis => {
  const { page, root, scrollTo } = await createOffsetFixture({
    scrollX: axis === 'left', scrollY: axis === 'top', mpScrollIntoView: 'anchor',
  })
  const position = axis === 'left' ? 'scrollLeft' : 'scrollTop'
  try {
    root[position] = 300
    root.setAttribute('scroll-into-view', '')
    root.setAttribute(`scroll-${axis}`, '0')
    await page.waitForChanges()
    expect(root[position]).toBe(0)
  } finally {
    scrollTo.mockRestore()
  }
})

it('distinguishes removing a coordinate from setting it back to zero', async () => {
  const { page, root, target, scrollTo } = await createOffsetFixture()
  target.scrollIntoView = jest.fn(() => { root.scrollTop = 150 })
  try {
    root.setAttribute('scroll-top', '400')
    await page.waitForChanges()
    root.setAttribute('scroll-into-view', 'anchor')
    root.removeAttribute('scroll-top')
    await page.waitForChanges()
    expect(root.scrollTop).toBe(150)
    root.setAttribute('scroll-into-view', '')
    root.setAttribute('scroll-top', '0')
    await page.waitForChanges()
    expect(root.scrollTop).toBe(0)
  } finally {
    scrollTo.mockRestore()
  }
})

it.each([false, true])('ignores a repeated zero on one axis of a native anchor (React marker=%s)', async marker => {
  const { page, root, target, scrollTo } = await createOffsetFixture({ scrollX: true, mpScrollLeft: 0 })
  const el = root as HTMLElement & { __taroLegacyScrollAnchor?: boolean }
  target.scrollIntoView = jest.fn(() => {
    root.scrollLeft = 250
    root.scrollTop = 150
  })
  try {
    el.__taroLegacyScrollAnchor = marker
    root.setAttribute('scroll-into-view', 'anchor')
    root.setAttribute('scroll-left', '0.0')
    root.setAttribute('scroll-top', '400')
    el.__taroLegacyScrollAnchor = false
    await page.waitForChanges()
    expect([root.scrollLeft, root.scrollTop]).toEqual([250, 400])
  } finally {
    scrollTo.mockRestore()
  }
})

it('gives an offset added after a controlled coordinate the final position', async () => {
  const { page, root, target, scrollTo } = await createOffsetFixture({ mpScrollIntoViewAlignment: 'start' })
  try {
    root.setAttribute('scroll-into-view', 'anchor')
    root.setAttribute('scroll-top', '400')
    root.setAttribute('scroll-into-view-offset', '20')
    await page.waitForChanges()
    expect(target.scrollIntoView).not.toHaveBeenCalled()
    expect(root.scrollTop).toBe(170)
  } finally {
    scrollTo.mockRestore()
  }
})
