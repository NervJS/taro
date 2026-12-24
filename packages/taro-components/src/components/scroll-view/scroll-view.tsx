import { Component, ComponentInterface, Element, Event, EventEmitter, Host, Listen, Method, Prop, Watch, h } from '@stencil/core'
import classNames from 'classnames'
import { scrollIntoViewWithOffset } from '@tarojs/shared'

import { debounce, handleStencilNodes } from '../../utils'

import type { ScrollViewContext } from '@tarojs/taro'

interface ScrollCoordinate {
  value: number
  animated?: boolean
  duration?: number
}

interface ScrollCoordinates {
  left?: ScrollCoordinate
  top?: ScrollCoordinate
}

function easeOutScroll (from: number, to: number, duration = 500, callback?, isCurrent = () => true) {
  if (from === to || typeof from !== 'number') {
    return
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    callback(to)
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
  // Coordinates written after the last queued anchor, before the batch is flushed.
  private pendingAnchor?: ScrollCoordinates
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
  watchScrollLeft (newVal, oldVal) {
    if (this.scrollX) this.setScrollCoordinate('left', Number(newVal), Number(oldVal ?? 0))
  }

  @Watch('mpScrollTop')
  watchScrollTop (newVal, oldVal) {
    if (this.scrollY) this.setScrollCoordinate('top', Number(newVal), Number(oldVal ?? 0))
  }

  private setScrollCoordinate (axis: 'left' | 'top', value: number, previous: number) {
    if (!Number.isFinite(value)) return
    if (this.pendingAnchor && (this.mpScrollIntoViewOffset == null || this.scrollAxesChanged)) {
      // User scrolling can change the DOM position without changing the controlled prop.
      if (this.mpScrollIntoViewOffset == null && value === previous) return
      this.pendingAnchor[axis] = { value }
      return
    }
    // Legacy React applies the native anchor synchronously, before repeating unchanged coordinates.
    if (this.el.__taroLegacyScrollAnchor && this.mpScrollIntoView && value === previous) return
    this.applyScrollCoordinates({ [axis]: { value } })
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
    if (!this.scrollX) {
      this.horizontalScrollVersion++
      delete this.pendingAnchor?.left
    }
    if (!this.scrollY) {
      this.verticalScrollVersion++
      delete this.pendingAnchor?.top
    }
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
      this.applyScrollCoordinates(this.pendingAnchor)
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
    if ((!left && !top) || (this.scrollX && !left) || (this.scrollY && !top)) {
      this.mpScrollIntoViewMethod(this.mpScrollIntoView)
    }
    this.applyScrollCoordinates(coordinates)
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
    const { left, top, animated = false, duration } = object
    // An imperative scroll must run after the native anchor queued by an earlier prop.
    if (this.pendingAnchor && this.mpScrollIntoViewOffset == null) this.flushAnchorUpdate()
    // An offset anchor may still be waiting for the new overflow classes. Keep
    // each command's animation options on just the axes it replaces.
    const coordinates: ScrollCoordinates = this.pendingAnchor ?? {}
    if (this.scrollY && typeof top === 'number' && Number.isFinite(top)) {
      coordinates.top = { value: top, animated, duration }
    }
    if (this.scrollX && typeof left === 'number' && Number.isFinite(left)) {
      coordinates.left = { value: left, animated, duration }
    }
    if (!this.pendingAnchor) this.applyScrollCoordinates(coordinates)
  }

  private applyScrollCoordinates ({ top, left }: ScrollCoordinates) {
    if (this.scrollY && top && Number.isFinite(top.value)) {
      const version = ++this.verticalScrollVersion
      if (top.animated ?? this.animated) {
        easeOutScroll(this.el.scrollTop, top.value, top.duration, pos => (this.el.scrollTop = pos), () => this.verticalScrollVersion === version)
      } else {
        this.el.scrollTop = top.value
      }
    }

    if (this.scrollX && left && Number.isFinite(left.value)) {
      const version = ++this.horizontalScrollVersion
      if (left.animated ?? this.animated) {
        easeOutScroll(this.el.scrollLeft, left.value, left.duration, pos => (this.el.scrollLeft = pos), () => this.horizontalScrollVersion === version)
      } else {
        this.el.scrollLeft = left.value
      }
    }
  }

  private scrollToOffsetAnchor (selector: string, offset: number, coordinates: ScrollCoordinates = {}) {
    const { left, top } = coordinates
    const needsAnchor = (this.scrollX && !left) || (this.scrollY && !top)
    const target = needsAnchor && selector && Array.from(this.el.querySelectorAll<HTMLElement>('[id]')).find(node => node.id === selector)
    if (!target) {
      this.applyScrollCoordinates(coordinates)
      return
    }
    if (this.scrollY) this.verticalScrollVersion++
    if (this.scrollX) this.horizontalScrollVersion++
    scrollIntoViewWithOffset(this.el, target, {
      left: left?.value,
      top: top?.value,
      offset: Number.isFinite(offset) ? offset : 0,
      scrollX: this.scrollX,
      scrollY: this.scrollY,
      alignment: this.mpScrollIntoViewAlignment,
      behavior: this.animated || left?.animated || top?.animated ? 'smooth' : 'auto',
      animateAxes: (x, y) => this.applyScrollCoordinates({
        left: left ?? { value: x },
        top: top ?? { value: y },
      }),
    })
  }

  @Method()
  async mpScrollIntoViewMethod (selector: string) {
    if (typeof selector !== 'string' || !selector) return
    if (this.mpScrollIntoViewOffset != null) {
      this.scrollToOffsetAnchor(selector, this.mpScrollIntoViewOffset)
    } else {
      const target = document.querySelector(`#${selector}`)
      if (!target) return
      this.verticalScrollVersion++
      this.horizontalScrollVersion++
      // 未开启的滚动轴使用 nearest 避免原生 scrollIntoView 沿该轴滚动整页
      target.scrollIntoView({
        behavior: this.animated ? 'smooth' : 'auto',
        block: this.scrollY ? (this.mpScrollIntoViewAlignment || 'center') : 'nearest',
        inline: this.scrollX ? (this.mpScrollIntoViewAlignment || 'start') : 'nearest'
      })
    }
  }

  componentDidLoad () {
    this.applyScrollCoordinates({
      top: { value: Number(this.mpScrollTop) },
      left: { value: Number(this.mpScrollLeft) },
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
