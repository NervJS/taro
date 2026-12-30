import { render } from '@testing-library/react'
import React from 'react'

import { Swiper, SwiperItem } from '../src/components/swiper'

jest.mock('swiper/bundle', () => jest.fn((el, { initialSlide, on }) => ({
  wrapperEl: el.querySelector('.swiper-wrapper'),
  slides: el.querySelectorAll('.swiper-slide'),
  activeIndex: initialSlide,
  realIndex: initialSlide,
  slideTo (index: number) {
    const previousRealIndex = this.realIndex
    this.activeIndex = index
    this.realIndex = index
    // Swiper 先通知索引变化，动画结束后才会触发 transitionEnd。
    if (index !== previousRealIndex) on.realIndexChange?.call(this, this)
    on.slideChange?.call(this, this)
  },
})))

describe('Swiper', () => {
  it('reports a return to the first slide before the previous transition ends', () => {
    const onChange = jest.fn()
    const slides = (current: number) => (
      <Swiper circular={false} current={current} onChange={onChange}>
        <SwiperItem itemId='first' />
        <SwiperItem itemId='second' />
      </Swiper>
    )

    const { rerender } = render(slides(0))
    rerender(slides(1))
    rerender(slides(0))

    expect(onChange.mock.calls.map(([event]) => event.detail.current)).toEqual([1, 0])
  })
})
