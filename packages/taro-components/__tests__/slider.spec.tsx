import { h } from '@stencil/core'
import { AnyHTMLElement } from '@stencil/core/internal'
import { newSpecPage, SpecPage } from '@stencil/core/testing'

import { Slider } from '../src/components/slider/slider'

describe('Slider', () => {
  let page: SpecPage

  it('should be max', async () => {
    const max = 200
    const current = 300
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core
        max={max}
        value={current}
      />),
    })
    await page.waitForChanges()

    expect(page.root?.value).toEqual(max)

    expect(page.root).toMatchSnapshot()
  })

  it('should be min', async () => {
    const min = 50
    const current = 0
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core
        min={min}
        value={current}
      />),
    })

    expect(page.root?.value).toEqual(min)

    expect(page.root).toMatchSnapshot()
  })

  it('steps', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={50} max={200} step={2} value={79} />),
    })
    const track = page.root?.querySelector<AnyHTMLElement>('.weui-slider__track')
    const handler = page.root?.querySelector<AnyHTMLElement>('.weui-slider__handler')

    expect(page.root?.value).toEqual(80)
    expect(track?.style.width).toEqual('20%')
    expect(handler?.style.left).toEqual('20%')

    expect(page.root).toMatchSnapshot()
  })

  it('keeps decimal steps exact', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0} max={1} step={0.1} value={0.3} />),
    })

    expect(page.root?.value).toEqual(0.3)
  })

  it('reaches max when max - min is a multiple of a decimal step', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0} max={0.3} step={0.1} value={0.3} />),
    })
    const track = page.root?.querySelector<AnyHTMLElement>('.weui-slider__track')

    expect(page.root?.value).toEqual(0.3)
    expect(track?.style.width).toEqual('100%')
  })

  it('reaches max when max - min rounds below a whole number of steps', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={10} max={10.2} step={0.1} value={10.2} />),
    })
    const track = page.root?.querySelector<AnyHTMLElement>('.weui-slider__track')

    expect(page.root?.value).toEqual(10.2)
    expect(track?.style.width).toEqual('100%')
  })

  it('snaps to the steps counted from a decimal min', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0.125} max={2} step={0.5} value={0.6} />),
    })

    expect(page.root?.value).toEqual(0.625)
  })

  it('stops at the last step below a max that is just under a step', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0} max={0.9999999999999} step={0.1} value={0.9999999999999} />),
    })

    expect(page.root?.value).toEqual(0.9)
  })

  it('stops at the last step when the rounded step count would pass max', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={1125899906842624} max={1125899906842625.5} step={1} value={1125899906842625.5} />),
    })

    expect(page.root?.value).toEqual(1125899906842625)
  })
  it('keeps steps smaller than 1e-100', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0} max={3e-101} step={1e-101} value={2e-101} />),
    })

    expect(page.root?.value).toEqual(2e-101)
  })

  it('reaches max with steps smaller than 1e-100', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0} max={9e-101} step={1e-101} value={9e-101} />),
    })

    expect(page.root?.value).toEqual(9e-101)
  })

  it('rounds a decimal midpoint up with a non-zero min', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0.3} max={1.3} step={0.1} value={1.25} />),
    })

    expect(page.root?.value).toEqual(1.3)
  })

  it('rounds a midpoint near zero up with a large negative min', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={-7.8} max={5.3} step={0.1} value={-0.75} />),
    })

    expect(page.root?.value).toEqual(-0.7)
  })

  it('snaps a small value even when the total step count exceeds the safe integer range', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0} max={1e16} step={1} value={1.6} />),
    })

    expect(page.root?.value).toEqual(2)
  })

  it('does not pass max with steps far below the precision of max', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={1e-100} max={1.0000000000000015e-100} step={1e-115} value={1.0000000000000015e-100} />),
    })

    expect(page.root?.value).toEqual(1.000000000000001e-100)
  })

  it('does not pass max by one step far below the precision of max', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={1e-100} max={1.0000000000000009e-100} step={1e-115} value={1.0000000000000009e-100} />),
    })

    expect(page.root?.value).toEqual(1e-100)
  })

  it('does not overflow to Infinity when max is the largest number', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={1e-101} max={Number.MAX_VALUE} step={1e308} value={Number.MAX_VALUE} />),
    })

    expect(page.root?.value).toEqual(1e308)
  })

  it('selects the closer step with a large integer min', async () => {
    const min = 1000000000000000
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={min} max={min + 8} step={4} value={min + 1} />),
    })

    expect(page.root?.value).toEqual(min)
  })

  it('keeps a value that is already on a step near 2 ** 52', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={4503599627370496} max={4503599627370498} step={1} value={4503599627370496} />),
    })

    expect(page.root?.value).toEqual(4503599627370496)
  })

  it('preserves a reachable max after shifting decimal places', async () => {
    const max = 6.000000000000003e-100
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0} max={max} step={2.000000000000001e-100} value={max} />),
    })

    expect(page.root?.value).toEqual(max)
  })

  it('keeps the value when step is 0', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0} max={100} step={0} value={37} />),
    })

    expect(page.root?.value).toEqual(37)
  })

  it('touch: rounds a decimal midpoint up', async () => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={0} max={2.8} step={0.1} value={0} />),
    })

    const handler = page.root?.querySelector<AnyHTMLElement>('.weui-slider__handler')

    handler?.dispatchEvent(new Event('touchstart', {
      // @ts-ignore
      targetTouches: [{ identifier: 0, target: handler, pageX: 0 }]
    }))

    // 87.5% of a [0, 2.8] range = 2.45, the exact midpoint between 2.4 and 2.5; must round up
    handler?.dispatchEvent(new Event('touchmove', {
      // @ts-ignore
      targetTouches: [{ identifier: 0, target: handler, pageX: 0.875 }]
    }))

    expect(page.root?.value).toEqual(2.5)
  })

  it('rounds a midpoint up without BigInt', async () => {
    const savedBigInt = (global as any).BigInt
    ;(global as any).BigInt = undefined
    try {
      page = await newSpecPage({
        components: [Slider],
        template: () => (<taro-slider-core min={0.3} max={1.3} step={0.1} value={1.25} />),
      })
      expect(page.root?.value).toEqual(1.3)
    } finally {
      ;(global as any).BigInt = savedBigInt
    }
  })

  it('events', async () => {
    const onChange = jest.fn()
    const onChanging = jest.fn()
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core onChange={onChange} onChanging={onChanging} />),
    })

    const inner = page.root?.querySelector<AnyHTMLElement>('.weui-slider__inner')
    const handler = page.root?.querySelector<AnyHTMLElement>('.weui-slider__handler')
    const innerWidth = inner?.getBoundingClientRect().width || 0
    const rect = handler?.getBoundingClientRect() || { left: 0, right: 0 }
    const centerPoint = (rect.left + rect.right) / 2

    await page.waitForChanges()
    handler?.dispatchEvent(new Event('touchstart', {
      // @ts-ignore
      targetTouches: [{
        identifier: 0,
        target: handler,
        pageX: centerPoint
      }]
    }))

    handler?.dispatchEvent(new Event('touchmove', {
      // @ts-ignore
      targetTouches: [{
        identifier: 0,
        target: handler,
        pageX: centerPoint + innerWidth / 2
      }]
    }))

    handler?.dispatchEvent(new Event('touchend'))

    const step = 0 // 50
    expect(onChanging).toBeCalledTimes(1)
    expect(onChanging.mock.instances[0].value).toEqual(step)
    expect(page.root?.value).toEqual(step)

    expect(page.root).toMatchSnapshot()
  })
})
