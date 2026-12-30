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
      (global as any).BigInt = savedBigInt
    }
  })

  const drag = async (min: number, max: number, step: number, pageX: number) => {
    page = await newSpecPage({
      components: [Slider],
      template: () => (<taro-slider-core min={min} max={max} step={step} value={min} />),
    })
    const handler = page.root?.querySelector<AnyHTMLElement>('.weui-slider__handler')
    handler?.dispatchEvent(new Event('touchstart', {
      // @ts-ignore
      targetTouches: [{ identifier: 0, target: handler, pageX: 0 }]
    }))
    handler?.dispatchEvent(new Event('touchmove', {
      // @ts-ignore
      targetTouches: [{ identifier: 0, target: handler, pageX }]
    }))
    return page.root?.value
  }

  it('touch: rounds a midpoint up when the step does not divide the percentage evenly', async () => {
    // 87.5% of [0, 2.8] is 2.45, halfway between 2.1 and 2.8
    expect(await drag(0, 2.8, 0.7, 0.875)).toEqual(2.8)
  })

  it('touch: rounds an integer midpoint up', async () => {
    // 57.5% of [0, 20] is 11.5
    expect(await drag(0, 20, 1, 0.575)).toEqual(12)
  })

  it('touch: does not overflow with a huge range', async () => {
    expect(await drag(0, 1e308, 1e307, 0.5)).toEqual(5e307)
  })

  const withoutBigInt = async (fn: () => Promise<void>) => {
    const savedBigInt = (global as any).BigInt
    ;(global as any).BigInt = undefined
    try {
      await fn()
    } finally {
      (global as any).BigInt = savedBigInt
    }
  }

  it('keeps the nearest step below a midpoint without BigInt', async () => {
    await withoutBigInt(async () => {
      page = await newSpecPage({
        components: [Slider],
        template: () => (<taro-slider-core min={0} max={100} step={1} value={99.4999999999999} />),
      })
      expect(page.root?.value).toEqual(99)
      page = await newSpecPage({
        components: [Slider],
        template: () => (<taro-slider-core min={0} max={1e15} step={1e14} value={449999999999999} />),
      })
      expect(page.root?.value).toEqual(4e14)
    })
  })

  it('keeps a value already on a step without BigInt', async () => {
    await withoutBigInt(async () => {
      page = await newSpecPage({
        components: [Slider],
        template: () => (<taro-slider-core min={0} max={1e15} step={1} value={1e14} />),
      })
      expect(page.root?.value).toEqual(1e14)
    })
  })

  it('touch: rounds a midpoint up without BigInt', async () => {
    await withoutBigInt(async () => {
      expect(await drag(0, 2.8, 0.1, 0.875)).toEqual(2.5)
      expect(await drag(0, 2.8, 0.7, 0.875)).toEqual(2.8)
    })
  })

  const checkDrag = async (max: number, value: number, width: number, origin: number,
    delta: number, update: (slider: HTMLElement) => void, expected: number, step = 1) => {
    const page = await newSpecPage({
      components: [Slider],
      template: () => <taro-slider-core max={max} value={value} step={step} />
    })
    const slider = page.root!
    const inner = slider.querySelector('.weui-slider__inner')!
    const handle = slider.querySelector('.weui-slider__handler')!
    Object.defineProperty(inner, 'clientWidth', { value: width })
    update(slider)
    await page.waitForChanges()
    const events: unknown[] = []
    for (const name of ['changing', 'change']) {
      slider.addEventListener(name, event => events.push([name, (event as CustomEvent).detail.value]))
    }
    const touch = (type: string, pageX: number) => handle.dispatchEvent(Object.assign(new Event(type), {
      targetTouches: [{ identifier: 0, target: handle, pageX }]
    }))
    touch('touchstart', origin)
    touch('touchmove', origin + delta)
    touch('touchend', origin + delta)
    await page.waitForChanges()
    expect(slider.value).toBe(expected)
    expect(events).toEqual([['changing', expected], ['change', expected]])
  }

  it('keeps the drag origin after value is removed', () =>
    checkDrag(100, 50, 200, 128, 20, el => el.removeAttribute('value'), 60))

  it('drags from the visible thumb after max changes', () =>
    checkDrag(100, 50, 200, 128, 20, el => el.setAttribute('max', '200'), 120))

  it('rounds a midpoint up after max changes from 100 to 99', () =>
    checkDrag(100, 24, 200, 76, 52, el => el.setAttribute('max', '99'), 50))

  it('rounds a reverse drag up after max changes without BigInt', () =>
    withoutBigInt(() => checkDrag(100, 65, 240, 184, -116, el => el.setAttribute('max', '99'), 17)))

  it('drags from the visible thumb after both bounds change without BigInt', () =>
    withoutBigInt(() => checkDrag(200, 130, 240, 184, -116, el => {
      el.setAttribute('min', '1')
      el.setAttribute('max', '199')
    }, 35, 2)))

  it('rounds a midpoint up from a fractional origin without BigInt', () =>
    withoutBigInt(() => checkDrag(45, 0, 100, 128.3333282470703, 70, () => {}, 32)))

  it('handles minutes in milliseconds without BigInt', () =>
    withoutBigInt(() => checkDrag(
      6000000, 5100000, 200, 198, -32,
      el => el.setAttribute('max', '9000000'),
      6240000, 60000
    )))

  it('handles hours in milliseconds without BigInt', () =>
    withoutBigInt(() => checkDrag(
      360000000, 0, 200, 28, 70,
      el => el.setAttribute('max', '180000000'),
      64800000, 3600000
    )))

  it('rounds long durations in step units without BigInt', () =>
    withoutBigInt(async () => {
      const halveMonth = (el: HTMLElement) => el.setAttribute('max', '1296000000')
      await checkDrag(2592000000, 1166460000, 200, 118, 77, halveMonth, 1082220000, 60000)
      await checkDrag(2592000000, 2591940000, 200, 228, -98, halveMonth, 660960000, 60000)
      await checkDrag(604800000, 11000, 200, 28, 60,
        el => el.setAttribute('max', '302400000'), 90726000, 1000)
      await checkDrag(31536000000, 39600000, 200, 28, 100,
        el => el.setAttribute('max', '15768000000'), 7905600000, 3600000)
    }))

  it('keeps half steps on odd tracks after reduction without BigInt', () =>
    withoutBigInt(() => checkDrag(200, 0, 101, 28.25, 50.5,
      el => el.setAttribute('max', '198'), 100, 2)))

  it('cancels the old denominator even with a unit step without BigInt', () =>
    withoutBigInt(() => checkDrag(86400000, 1, 200, 28, 25,
      el => el.setAttribute('max', '43200000'), 5400001)))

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
