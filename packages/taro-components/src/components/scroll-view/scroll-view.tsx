import { Component, ComponentInterface, Element, Event, EventEmitter, h, Host, Listen, Method, Prop, Watch } from '@stencil/core'
import { captureScrollAnchorScope, findScrollAnchor, scrollIntoViewWithOffset } from '@tarojs/shared'
import classNames from 'classnames'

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

interface PendingAnchor extends ScrollCoordinates {
  selector?: string
  beforeAnchor?: ScrollCoordinates
  matchesScope?: (node: HTMLElement) => boolean
}

type ScrollCoordinateProp = number | string | null | undefined

function parseScrollCoordinate (value: ScrollCoordinateProp) {
  // A missing or removed attribute is distinct from an explicit zero.
  return value == null ? NaN : Number(value)
}

function easeOutScroll (from: number, to: number, duration: number, callback: (value: number) => void, isCurrent: () => boolean) {
  const change = to - from
  const sTime = Date.now()
  const isLarger = to >= from

  function linear (t: number, b: number, c: number, d: number): number {
    return c * t / d + b
  }

  function step () {
    if (!isCurrent()) return
    const position = linear(Date.now() - sTime, from, change, duration)
    if ((isLarger && position >= to) || (!isLarger && to >= position)) {
      callback(to)
      return
    }
    callback(position)
    requestAnimationFrame(step)
  }

  step()
}

@Component({
  tag: 'taro-scroll-view-core',
  styleUrl: './style/index.scss'
})
export class ScrollView implements ComponentInterface {
  // An imperative anchor can override the prop for this batch only.
  private pendingAnchor?: PendingAnchor
  // A later axis change in the same render must preserve these prop writes.
  private renderCoordinates?: ScrollCoordinates
  private scrollAxesChanged = false
  private verticalScrollVersion = 0
  private horizontalScrollVersion = 0
  private nativeSmoothScroll = false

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
    if (this.scrollX || this.mpScrollIntoViewOffset != null) this.setScrollCoordinate('left', newVal, oldVal)
  }

  @Watch('mpScrollTop')
  watchScrollTop (newVal, oldVal) {
    if (this.scrollY || this.mpScrollIntoViewOffset != null) this.setScrollCoordinate('top', newVal, oldVal)
  }

  private setScrollCoordinate (axis: 'left' | 'top', newVal: ScrollCoordinateProp, oldVal: ScrollCoordinateProp) {
    const value = parseScrollCoordinate(newVal)
    if (!Number.isFinite(value)) return
    const previous = parseScrollCoordinate(oldVal)
    if (this.pendingAnchor && (this.mpScrollIntoViewOffset == null || this.scrollAxesChanged || this.pendingAnchor.selector)) {
      // User scrolling can change the DOM position without changing the controlled prop.
      if (this.mpScrollIntoViewOffset == null && value === previous) return
      this.pendingAnchor[axis] = { value }
      return
    }
    // Legacy React applies the native anchor synchronously, before repeating unchanged coordinates.
    if (this.el.__taroLegacyScrollAnchor && this.mpScrollIntoView && value === previous) return
    const coordinate = { value }
    if (this.mpScrollIntoViewOffset != null) {
      this.renderCoordinates ??= {}
      this.renderCoordinates[axis] = coordinate
    }
    this.applyScrollCoordinates({ [axis]: coordinate })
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
  watchScrollAxes (enabled: boolean, _previous: boolean, axis: 'scrollX' | 'scrollY') {
    if (this.mpScrollIntoViewOffset != null) {
      this.pendingAnchor = { ...this.pendingAnchor, ...this.renderCoordinates }
      this.renderCoordinates = undefined
    }
    // Only discard a disabled axis, since the other one may be enabled next.
    if (!enabled && axis === 'scrollX') {
      this.horizontalScrollVersion++
      delete this.pendingAnchor?.left
      delete this.pendingAnchor?.beforeAnchor?.left
    } else if (!enabled) {
      this.verticalScrollVersion++
      delete this.pendingAnchor?.top
      delete this.pendingAnchor?.beforeAnchor?.top
    }
    this.scrollAxesChanged = true
  }

  @Watch('mpScrollIntoViewAlignment')
  watchScrollIntoViewAlignment () {
    // A pending command reads the final alignment when it runs.
    if (this.mpScrollIntoViewOffset != null && !this.pendingAnchor) this.scheduleAnchorUpdate()
  }

  private scheduleAnchorUpdate () {
    this.renderCoordinates = undefined
    const pending: PendingAnchor = {}
    if (this.mpScrollIntoViewOffset == null) {
      pending.matchesScope = captureScrollAnchorScope(this.el, this.findAnchorTarget(this.mpScrollIntoView))
    }
    if (this.pendingAnchor) {
      // A newer anchor (or an explicit offset) takes precedence over earlier writes.
      this.applyScrollCoordinates(this.pendingAnchor)
      this.pendingAnchor = pending
      return
    }

    this.pendingAnchor = pending
    Promise.resolve().then(() => this.flushAnchorUpdate())
  }

  private flushAnchorUpdate () {
    // Wait for the new overflow classes before measuring the scrollport.
    if (!this.pendingAnchor || (this.scrollAxesChanged && this.mpScrollIntoViewOffset != null)) return
    const { selector = this.mpScrollIntoView, beforeAnchor, matchesScope, ...coordinates } = this.pendingAnchor
    this.pendingAnchor = undefined
    if (!this.el.isConnected) return
    const { left, top } = coordinates
    const needsAnchor = (this.scrollX && !left) || (this.scrollY && !top)
    if (this.mpScrollIntoViewOffset != null) {
      const target = needsAnchor && this.findAnchorTarget(selector)
      if (target) return this.scrollToOffsetAnchor(target, this.mpScrollIntoViewOffset, coordinates)
      if (beforeAnchor) return this.applyScrollCoordinates({ ...beforeAnchor, ...coordinates })
    } else if (needsAnchor || (!left && !top)) {
      // Native scrollIntoView may move both axes. Apply only changed coordinates last.
      const target = this.findAnchorTarget(selector)
      if (target && matchesScope?.(target)) this.scrollToNativeAnchor(target)
      else if (beforeAnchor) return this.applyScrollCoordinates({ ...beforeAnchor, ...coordinates })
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

  @Listen('scrollend')
  handleScrollEnd () {
    this.nativeSmoothScroll = false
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
    if (this.renderCoordinates) Object.assign(this.renderCoordinates, coordinates)
    if (!this.pendingAnchor) this.applyScrollCoordinates(coordinates)
  }

  private applyScrollCoordinates ({ top, left }: ScrollCoordinates) {
    if (this.scrollY && top && Number.isFinite(top.value)) {
      const version = ++this.verticalScrollVersion
      this.applyScrollCoordinate('scrollTop', top, () => this.verticalScrollVersion === version)
    }

    if (this.scrollX && left && Number.isFinite(left.value)) {
      const version = ++this.horizontalScrollVersion
      this.applyScrollCoordinate('scrollLeft', left, () => this.horizontalScrollVersion === version)
    }
  }

  private applyScrollCoordinate (axis: 'scrollTop' | 'scrollLeft', coordinate: ScrollCoordinate, isCurrent: () => boolean) {
    const { value, animated = this.animated, duration = 500 } = coordinate
    const from = this.el[axis]
    if (animated && from !== value && Number.isFinite(from) && Number.isFinite(duration) && duration > 0) {
      easeOutScroll(from, value, duration, pos => (this.el[axis] = pos), isCurrent)
      return
    }
    // Even an equal write must stop a pending native animation. One compositor
    // frame can still arrive before the next paint.
    this.el[axis] = value
    if (this.nativeSmoothScroll) {
      requestAnimationFrame(() => {
        if (!isCurrent() || !this.el.isConnected) return
        this.nativeSmoothScroll = false
        if (this.el[axis] !== value) this.el[axis] = value
      })
    }
  }

  private findAnchorTarget (selector: string) {
    const target = findScrollAnchor(this.el, selector, this.mpScrollIntoViewOffset != null)
    // A queued target may not have a layout box until the new axis renders.
    if (this.mpScrollIntoViewOffset != null && !this.pendingAnchor && target?.getClientRects?.().length === 0) return
    return target
  }

  private scrollToNativeAnchor (target: HTMLElement) {
    this.verticalScrollVersion++
    this.horizontalScrollVersion++
    this.nativeSmoothScroll = this.animated
    // 未开启的滚动轴使用 nearest 避免原生 scrollIntoView 沿该轴滚动整页
    target.scrollIntoView({
      behavior: this.animated ? 'smooth' : 'auto',
      block: this.scrollY ? (this.mpScrollIntoViewAlignment || 'center') : 'nearest',
      inline: this.scrollX ? (this.mpScrollIntoViewAlignment || 'start') : 'nearest'
    })
  }

  private scrollToOffsetAnchor (target: HTMLElement, offset: number, coordinates: ScrollCoordinates = {}) {
    const { left, top } = coordinates
    if (this.scrollY) this.verticalScrollVersion++
    if (this.scrollX) this.horizontalScrollVersion++
    this.nativeSmoothScroll = !!(this.animated || left?.animated || top?.animated)
    scrollIntoViewWithOffset(this.el, target, {
      left: left?.value,
      top: top?.value,
      offset: Number.isFinite(offset) ? offset : 0,
      scrollX: this.scrollX,
      scrollY: this.scrollY,
      alignment: this.mpScrollIntoViewAlignment,
      behavior: this.nativeSmoothScroll ? 'smooth' : 'auto',
      animateAxes: (x, y) => {
        this.nativeSmoothScroll = false
        this.applyScrollCoordinates({
          left: left ?? { value: x },
          top: top ?? { value: y },
        })
      },
    })
  }

  @Method()
  async mpScrollIntoViewMethod (selector: string) {
    if (typeof selector !== 'string') return
    const target = this.findAnchorTarget(selector)
    if (!target) return
    this.renderCoordinates = undefined
    if (this.pendingAnchor) {
      // Keep earlier coordinates only as a fallback if the anchor has no box at render time.
      const { left, top, beforeAnchor } = this.pendingAnchor
      this.pendingAnchor = {
        selector,
        matchesScope: this.mpScrollIntoViewOffset == null ? captureScrollAnchorScope(this.el, target) : undefined,
        beforeAnchor: { left: left ?? beforeAnchor?.left, top: top ?? beforeAnchor?.top },
      }
      return
    }
    if (this.mpScrollIntoViewOffset != null) {
      if (this.scrollX || this.scrollY) this.scrollToOffsetAnchor(target, this.mpScrollIntoViewOffset)
    } else {
      this.scrollToNativeAnchor(target)
    }
  }

  componentDidLoad () {
    this.applyScrollCoordinates({
      top: { value: parseScrollCoordinate(this.mpScrollTop) },
      left: { value: parseScrollCoordinate(this.mpScrollLeft) },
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
    this.renderCoordinates = undefined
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
