import { Component, ComponentInterface, Element, Event, EventEmitter, Host, Listen, Method, Prop, Watch, h } from '@stencil/core'
import classNames from 'classnames'
import { scrollIntoViewWithOffset } from '@tarojs/shared'

import { debounce, handleStencilNodes } from '../../utils'

import type { ScrollViewContext } from '@tarojs/taro'

function easeOutScroll (from: number, to: number, duration = 500, callback?, isCurrent = () => true) {
  if (from === to || typeof from !== 'number') {
    return
  }

  const change = to - from
  const sTime = Date.now()
  const isLarger = to >= from

  function linear (t: number, b: number, c: number, d: number): number {
    return c * t / d + b
  }

  function step () {
    if (!isCurrent()) return
    from = linear(Date.now() - sTime, from, change, duration)
    if ((isLarger && from >= to) || (!isLarger && to >= from)) {
      callback(to)
      return
    }
    callback(from)
    requestAnimationFrame(step)
  }

  step()
}

@Component({
  tag: 'taro-scroll-view-core',
  styleUrl: './style/index.scss'
})
export class ScrollView implements ComponentInterface {
  private _scrollLeft = 0
  private _scrollTop = 0
  // Coordinates written after the last queued anchor, before the batch is flushed.
  private pendingAnchor?: ScrollToOptions
  private scrollAxesChanged = false
  private verticalScrollVersion = 0
  private horizontalScrollVersion = 0

  @Element() el: HTMLElement & { __taroLegacyScrollAnchor?: boolean }

  @Prop() scrollX = false
  @Prop() scrollY = false
  @Prop() upperThreshold: number | string = 50
  @Prop() lowerThreshold: number | string = 50
  @Prop({ attribute: 'scroll-top', reflect: true }) mpScrollTop: number | string
  @Prop({ attribute: 'scroll-left', reflect: true }) mpScrollLeft: number | string
  @Prop({ attribute: 'scroll-into-view', reflect: true }) mpScrollIntoView: string
  @Prop({ attribute: 'scroll-into-view-alignment' }) mpScrollIntoViewAlignment: 'start' | 'center' | 'end' | 'nearest'
  @Prop({ attribute: 'scroll-into-view-offset' }) mpScrollIntoViewOffset?: number
  @Prop({ attribute: 'scroll-with-animation' }) animated = false
  @Prop() enhanced = false
  @Prop() showScrollbar = true
  @Prop() stopTouchMovePropagation = true

  @Event({
    eventName: 'scroll',
    bubbles: false
  })
  onScroll: EventEmitter

  @Event({
    eventName: 'scrolltoupper',
    bubbles: false
  })
  onScrollToUpper: EventEmitter

  @Event({
    eventName: 'scrolltolower',
    bubbles: false
  })
  onScrollToLower: EventEmitter

  @Watch('mpScrollLeft')
  watchScrollLeft (newVal) {
    if (this.scrollX) this.setScrollCoordinate('left', Number(newVal), this._scrollLeft)
  }

  @Watch('mpScrollTop')
  watchScrollTop (newVal) {
    if (this.scrollY) this.setScrollCoordinate('top', Number(newVal), this._scrollTop)
  }

  private setScrollCoordinate (axis: 'left' | 'top', value: number, previous: number) {
    if (!Number.isFinite(value)) return
    if (this.pendingAnchor && (this.mpScrollIntoViewOffset == null || this.scrollAxesChanged)) {
      this.pendingAnchor[axis] = value
      return
    }
    // Legacy React applies the native anchor synchronously, before repeating unchanged coordinates.
    if (this.el.__taroLegacyScrollAnchor && this.mpScrollIntoView && value === previous) return
    this.mpScrollToMethod({ [axis]: value, animated: this.animated })
  }

  @Watch('mpScrollIntoView')
  watchScrollIntoView () {
    if (this.el.__taroLegacyScrollAnchor && this.mpScrollIntoViewOffset == null && !this.pendingAnchor) {
      this.mpScrollIntoViewMethod(this.mpScrollIntoView)
      return
    }
    this.scheduleAnchorUpdate()
  }

  @Watch('mpScrollIntoViewOffset')
  watchScrollIntoViewOffset () {
    this.scheduleAnchorUpdate()
  }

  @Watch('scrollX')
  @Watch('scrollY')
  watchScrollAxes () {
    this.scrollAxesChanged = true
    if (this.mpScrollIntoViewOffset != null) this.pendingAnchor ??= {}
  }

  @Watch('mpScrollIntoViewAlignment')
  watchScrollIntoViewAlignment () {
    if (this.mpScrollIntoViewOffset != null) this.scheduleAnchorUpdate()
  }

  private scheduleAnchorUpdate () {
    if (this.pendingAnchor) {
      // A newer anchor (or an explicit offset) takes precedence over earlier writes.
      const { left, top } = this.pendingAnchor
      if (left !== undefined || top !== undefined) this.mpScrollToMethod({ left, top, animated: this.animated })
      this.pendingAnchor = {}
      return
    }

    this.pendingAnchor = {}
    Promise.resolve().then(() => this.flushAnchorUpdate())
  }

  private flushAnchorUpdate () {
    // Wait for the new overflow classes before measuring the scrollport.
    if (!this.pendingAnchor || (this.scrollAxesChanged && this.mpScrollIntoViewOffset != null)) return
    const coordinates = this.pendingAnchor
    this.pendingAnchor = undefined
    if (!this.el.isConnected) return
    if (this.mpScrollIntoViewOffset != null) {
      this.scrollToOffsetAnchor(this.mpScrollIntoView, this.mpScrollIntoViewOffset, coordinates)
      return
    }

    // Native scrollIntoView may move both axes. Apply only changed coordinates last.
    const { left, top } = coordinates
    const overrideX = left !== undefined && left !== this._scrollLeft
    const overrideY = top !== undefined && top !== this._scrollTop
    if ((!overrideX && !overrideY) || (this.scrollX && !overrideX) || (this.scrollY && !overrideY)) {
      this.mpScrollIntoViewMethod(this.mpScrollIntoView)
    }
    if (overrideX || overrideY) {
      this.mpScrollToMethod({
        left: overrideX ? left : undefined,
        top: overrideY ? top : undefined,
        animated: this.animated
      })
    }
  }

  @Listen('scroll')
  handleScroll (e: Event) {
    if (e instanceof CustomEvent) return
    e.stopPropagation()
    e.stopImmediatePropagation?.()

    const {
      scrollLeft,
      scrollTop,
      scrollHeight,
      scrollWidth
    } = this.el
    this._scrollLeft = scrollLeft
    this._scrollTop = scrollTop

    this.upperAndLower()

    this.onScroll.emit({
      scrollLeft,
      scrollTop,
      scrollHeight,
      scrollWidth
    })
  }

  @Listen('touchmove')
  handleTouchMove (e: Event) {
    if (e instanceof CustomEvent) return
    if (this.stopTouchMovePropagation) {
      e.stopPropagation()
    }
  }

  @Method()
  async mpScrollToMethod (object: ScrollViewContext.scrollTo.Option) {
    const { top, left, duration, animated = false } = object

    if (this.scrollY && typeof top === 'number' && Number.isFinite(top)) {
      const version = ++this.verticalScrollVersion
      if (animated) {
        easeOutScroll(this.el.scrollTop, top, duration, pos => (this.el.scrollTop = pos), () => this.verticalScrollVersion === version)
      } else {
        this.el.scrollTop = top
      }
      this._scrollTop = top
    }

    if (this.scrollX && typeof left === 'number' && Number.isFinite(left)) {
      const version = ++this.horizontalScrollVersion
      if (animated) {
        easeOutScroll(this.el.scrollLeft, left, duration, pos => (this.el.scrollLeft = pos), () => this.horizontalScrollVersion === version)
      } else {
        this.el.scrollLeft = left
      }
      this._scrollLeft = left
    }
  }

  private scrollToOffsetAnchor (selector: string, offset: number, coordinates: ScrollToOptions = {}) {
    const target = selector && Array.from(this.el.querySelectorAll<HTMLElement>('[id]')).find(node => node.id === selector)
    if (!target) {
      this.mpScrollToMethod({ ...coordinates, animated: this.animated })
      return
    }
    if (this.scrollY) this.verticalScrollVersion++
    if (this.scrollX) this.horizontalScrollVersion++
    scrollIntoViewWithOffset(this.el, target, {
      ...coordinates,
      offset: Number.isFinite(offset) ? offset : 0,
      scrollX: this.scrollX,
      scrollY: this.scrollY,
      alignment: this.mpScrollIntoViewAlignment,
      behavior: this.animated ? 'smooth' : 'auto',
    })
    if (this.scrollY) this._scrollTop = this.el.scrollTop
    if (this.scrollX) this._scrollLeft = this.el.scrollLeft
  }

  @Method()
  async mpScrollIntoViewMethod (selector: string) {
    if (typeof selector !== 'string' || !selector) return
    if (this.mpScrollIntoViewOffset != null) {
      this.scrollToOffsetAnchor(selector, this.mpScrollIntoViewOffset)
    } else {
      // 未开启的滚动轴使用 nearest 避免原生 scrollIntoView 沿该轴滚动整页
      document.querySelector(`#${selector}`)?.scrollIntoView({
        behavior: this.animated ? 'smooth' : 'auto',
        block: this.scrollY ? (this.mpScrollIntoViewAlignment || 'center') : 'nearest',
        inline: this.scrollX ? (this.mpScrollIntoViewAlignment || 'start') : 'nearest'
      })
    }
  }

  componentDidLoad () {
    const top = Number(this.mpScrollTop)
    const left = Number(this.mpScrollLeft)
    const { animated } = this

    this.mpScrollToMethod({
      top, left, animated
    })
    if (this.mpScrollIntoViewOffset != null) this.mpScrollIntoViewMethod(this.mpScrollIntoView)
  }

  upperAndLower = debounce(() => {
    const {
      offsetWidth,
      offsetHeight,
      scrollLeft,
      scrollTop,
      scrollHeight,
      scrollWidth
    } = this.el

    const lowerThreshold = Number(this.lowerThreshold)
    const upperThreshold = Number(this.upperThreshold)

    if (
      !isNaN(lowerThreshold) &&
      ((this.scrollY && offsetHeight + scrollTop + lowerThreshold >= scrollHeight) ||
      (this.scrollX && offsetWidth + scrollLeft + lowerThreshold >= scrollWidth))
    ) {
      this.onScrollToLower.emit({
        direction: this.scrollX ? 'right' : (this.scrollY ? 'bottom' : '')
      })
    }

    if (
      !isNaN(upperThreshold) &&
      ((this.scrollY && scrollTop <= upperThreshold) ||
      (this.scrollX && scrollLeft <= upperThreshold))
    ) {
      this.onScrollToUpper.emit({
        direction: this.scrollX ? 'left' : (this.scrollY ? 'top' : '')
      })
    }
  }, 200)

  componentDidRender () {
    handleStencilNodes(this.el)
    if (this.scrollAxesChanged) {
      this.scrollAxesChanged = false
      this.flushAnchorUpdate()
    }
  }

  render () {
    const { scrollX, scrollY, enhanced, showScrollbar } = this

    const cls = classNames({
      'taro-scroll-view__scroll-x': scrollX,
      'taro-scroll-view__scroll-y': scrollY,
      'taro-scroll--hidebar': enhanced === true && showScrollbar === false,
      'taro-scroll--enhanced': enhanced === true
    })
    return (
      <Host class={cls}>
        <slot />
      </Host>
    )
  }
}
