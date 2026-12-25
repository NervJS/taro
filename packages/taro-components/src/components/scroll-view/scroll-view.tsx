import { Component, ComponentInterface, Element, Event, EventEmitter, h, Host, Listen, Method, Prop, Watch } from '@stencil/core'
import { captureScrollAnchorScope, findScrollAnchor, scrollIntoViewWithOffset, stopNativeScrollAnchor } from '@tarojs/shared'
import classNames from 'classnames'

import { debounce, handleStencilNodes } from '../../utils'

import type { ScrollViewContext } from '@tarojs/taro'

interface ScrollCoordinate {
  value: number
  animated?: boolean
  duration?: number
  anchor?: AnchorRequest
}

interface ScrollCoordinates {
  left?: ScrollCoordinate
  top?: ScrollCoordinate
}

interface AnchorRequest {
  selector: string
  matchesScope: (node: HTMLElement) => boolean
}

interface PendingAnchor extends ScrollCoordinates, AnchorRequest {
  beforeAnchor?: ScrollCoordinates
}

interface DeferredAnchor extends AnchorRequest {
  scrollX: boolean
  scrollY: boolean
}

const LAYOUT_RETRY_DELAY = 500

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
  private animatedAnchor?: AnchorRequest
  // The scrollport and its target can regain layout independently.
  private deferredAnchor?: DeferredAnchor
  private deferredCoordinates?: ScrollCoordinates
  private layoutTimer?: ReturnType<typeof setInterval>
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
    // Repeating the same numeric prop is not a new scroll command.
    if ((this.pendingAnchor || this.deferredAnchor) && value === previous) return
    if (this.pendingAnchor) {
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
    if (this.deferredAnchor) {
      const coordinate = axis === 'scrollX' ? 'left' : 'top'
      this.deferredAnchor[axis] = enabled
      if (enabled && this.renderCoordinates?.[coordinate]) {
        this.deferredAnchor[axis] = false
        this.deferredCoordinates ??= {}
        this.deferredCoordinates[coordinate] = this.renderCoordinates[coordinate]
      }
    } else if (this.mpScrollIntoViewOffset != null) {
      this.pendingAnchor ??= this.createPendingAnchor()
      if (this.renderCoordinates) Object.assign(this.pendingAnchor, this.renderCoordinates)
      this.renderCoordinates = undefined
    }
    // Only discard a disabled axis, since the other one may be enabled next.
    if (!enabled && axis === 'scrollX') {
      this.horizontalScrollVersion++
      delete this.deferredCoordinates?.left
      delete this.pendingAnchor?.left
      delete this.pendingAnchor?.beforeAnchor?.left
    } else if (!enabled) {
      this.verticalScrollVersion++
      delete this.deferredCoordinates?.top
      delete this.pendingAnchor?.top
      delete this.pendingAnchor?.beforeAnchor?.top
    }
    this.scrollAxesChanged = true
  }

  @Watch('mpScrollIntoViewAlignment')
  watchScrollIntoViewAlignment () {
    // A pending command reads the final alignment when it runs.
    if (this.mpScrollIntoViewOffset != null && !this.pendingAnchor && !this.deferredAnchor) this.scheduleAnchorUpdate()
  }

  private createPendingAnchor (selector = this.mpScrollIntoView, target = this.findAnchorTarget(selector)): PendingAnchor {
    const pending: PendingAnchor = { selector, matchesScope: captureScrollAnchorScope(this.el, target) }
    // A new anchor takes precedence, but a missing or cleared target must
    // still honor the latest coordinate on each axis, even across replacements.
    if (this.pendingAnchor) {
      const { left, top, beforeAnchor } = this.pendingAnchor
      pending.beforeAnchor = { left: left ?? beforeAnchor?.left, top: top ?? beforeAnchor?.top }
    }
    return pending
  }

  private clearAnchor () {
    this.animatedAnchor = undefined
    this.deferredAnchor = undefined
    this.syncLayoutRetry()
    this.renderCoordinates = undefined
  }

  private scheduleAnchorUpdate () {
    this.clearAnchor()
    if (!this.pendingAnchor) Promise.resolve().then(() => this.flushAnchorUpdate())
    this.pendingAnchor = this.createPendingAnchor()
  }

  private flushAnchorUpdate () {
    // Wait for the new overflow classes before measuring the scrollport.
    if (!this.pendingAnchor || (this.scrollAxesChanged && this.mpScrollIntoViewOffset != null)) return
    const { selector, beforeAnchor, matchesScope, ...coordinates } = this.pendingAnchor
    this.pendingAnchor = undefined
    if (!this.el.isConnected) return
    const { left, top } = coordinates
    const needsAnchor = (this.scrollX && !left) || (this.scrollY && !top)
    if (this.mpScrollIntoViewOffset != null) {
      const target = needsAnchor && this.findAnchorTarget(selector)
      if (target && matchesScope(target)) {
        return this.alignOffsetAnchor(target, this.mpScrollIntoViewOffset, coordinates, beforeAnchor)
      }
      if (beforeAnchor) return this.applyScrollCoordinates({ ...beforeAnchor, ...coordinates })
    } else if (needsAnchor || (!left && !top)) {
      // Native scrollIntoView may move both axes. Apply only changed coordinates last.
      const target = this.findAnchorTarget(selector)
      if (target && matchesScope(target)) this.scrollToNativeAnchor(target)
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
    const deferred = this.deferredAnchor
    if (deferred) {
      if (top && this.scrollY) deferred.scrollY = false
      if (left && this.scrollX) deferred.scrollX = false
    }
    this.writeCoordinates({ top, left })
  }

  private writeCoordinates (coordinates: ScrollCoordinates) {
    const top = this.scrollY ? coordinates.top ?? this.deferredCoordinates?.top : undefined
    const left = this.scrollX ? coordinates.left ?? this.deferredCoordinates?.left : undefined
    // Removing the offset cancels the anchor, but not an independent pending write.
    if ((this.mpScrollIntoViewOffset != null || this.deferredCoordinates) &&
        (Number.isFinite(top?.value) || Number.isFinite(left?.value)) && this.el.getClientRects?.().length === 0) {
      // Supersede queued frames now, before they can replace these destinations.
      if (top) this.verticalScrollVersion++
      if (left) this.horizontalScrollVersion++
      this.deferredCoordinates = { top, left }
      this.syncLayoutRetry()
      return
    }
    this.deferredCoordinates = undefined
    this.syncLayoutRetry()
    if (top && Number.isFinite(top.value)) {
      const version = ++this.verticalScrollVersion
      this.applyScrollCoordinate('scrollTop', top, () => this.verticalScrollVersion === version)
    }

    if (left && Number.isFinite(left.value)) {
      const version = ++this.horizontalScrollVersion
      this.applyScrollCoordinate('scrollLeft', left, () => this.horizontalScrollVersion === version)
    }
  }

  private applyScrollCoordinate (axis: 'scrollTop' | 'scrollLeft', coordinate: ScrollCoordinate, isCurrent: () => boolean) {
    const { value, animated = this.animated, duration = 500, anchor } = coordinate
    const from = this.el[axis]
    const canWriteFrame = () => {
      if (!isCurrent() || !this.el.isConnected || (anchor && anchor !== this.animatedAnchor)) return false
      if (this.el.getClientRects?.().length !== 0) return true
      // Remeasure an anchor when layout returns. A coordinate command has
      // its own destination and must survive cancellation of the anchor.
      if (anchor) {
        this.deferredAnchor ??= { ...anchor, scrollX: false, scrollY: false }
        this.deferredAnchor[axis === 'scrollTop' ? 'scrollY' : 'scrollX'] = true
      } else {
        this.deferredCoordinates ??= {}
        this.deferredCoordinates[axis === 'scrollTop' ? 'top' : 'left'] = coordinate
      }
      this.syncLayoutRetry()
      return false
    }
    if (animated && from !== value && Number.isFinite(from) && Number.isFinite(duration) && duration > 0) {
      easeOutScroll(from, value, duration, pos => (this.el[axis] = pos), canWriteFrame)
      return
    }
    // Even an equal write must stop a pending native animation. One compositor
    // frame can still arrive before the next paint.
    this.el[axis] = value
    if (this.nativeSmoothScroll) {
      requestAnimationFrame(() => {
        if (!canWriteFrame()) return
        this.nativeSmoothScroll = false
        if (this.el[axis] !== value) this.el[axis] = value
      })
    }
  }

  private findAnchorTarget (selector: string) {
    return findScrollAnchor(this.el, selector, this.mpScrollIntoViewOffset != null)
  }

  private syncLayoutRetry () {
    if (!this.deferredAnchor?.scrollX && !this.deferredAnchor?.scrollY) this.deferredAnchor = undefined
    if (this.deferredAnchor || this.deferredCoordinates?.top || this.deferredCoordinates?.left) {
      this.layoutTimer ??= setInterval(() => this.retryLayout(), LAYOUT_RETRY_DELAY)
    } else if (this.layoutTimer !== undefined) {
      clearInterval(this.layoutTimer)
      this.layoutTimer = undefined
    }
  }

  disconnectedCallback () {
    this.verticalScrollVersion++
    this.horizontalScrollVersion++
    this.nativeSmoothScroll = false
    this.scrollAxesChanged = false
    this.pendingAnchor = undefined
    this.deferredCoordinates = undefined
    this.clearAnchor()
  }

  private retryLayout () {
    if (!this.el.isConnected) return this.disconnectedCallback()
    if (this.el.getClientRects?.().length === 0) return
    if (this.deferredCoordinates) this.writeCoordinates(this.deferredCoordinates)
    const deferred = this.deferredAnchor
    if (!deferred) return
    const target = this.findAnchorTarget(deferred.selector)
    const valid = target && deferred.matchesScope(target)
    if (valid && target.getClientRects?.().length === 0) return
    this.deferredAnchor = undefined
    if (valid && this.mpScrollIntoViewOffset != null) {
      this.scrollToOffsetAnchor(target, this.mpScrollIntoViewOffset, {}, deferred.scrollX, deferred.scrollY)
    }
    this.syncLayoutRetry()
  }

  private alignOffsetAnchor (target: HTMLElement, offset: number, coordinates: ScrollCoordinates = {}, beforeAnchor?: ScrollCoordinates) {
    this.animatedAnchor = undefined
    if (target.getClientRects?.().length !== 0) {
      const earlier = this.deferredCoordinates
      this.deferredCoordinates = undefined
      this.syncLayoutRetry()
      const deferred = this.scrollToOffsetAnchor(target, offset, coordinates)
      if (deferred && (beforeAnchor || earlier)) {
        this.writeCoordinates({
          left: deferred.left ? beforeAnchor?.left ?? earlier?.left : undefined,
          top: deferred.top ? beforeAnchor?.top ?? earlier?.top : undefined,
        })
      }
      return
    }
    if (this.nativeSmoothScroll) {
      stopNativeScrollAnchor(this.el)
      this.nativeSmoothScroll = false
    }
    // Earlier writes are a fallback while hidden. Later writes supersede the anchor.
    this.deferredAnchor = {
      selector: target.id,
      matchesScope: captureScrollAnchorScope(this.el, target),
      scrollX: this.scrollX && !coordinates.left,
      scrollY: this.scrollY && !coordinates.top,
    }
    this.writeCoordinates({ ...beforeAnchor, ...coordinates })
  }

  private scrollToNativeAnchor (target: HTMLElement) {
    this.verticalScrollVersion++
    this.horizontalScrollVersion++
    // Native scrollIntoView does nothing for a hidden node, leaving the old animation running.
    const hidden = target.getClientRects?.().length === 0
    if (hidden && this.nativeSmoothScroll) stopNativeScrollAnchor(this.el)
    this.nativeSmoothScroll = this.animated && !hidden
    // 未开启的滚动轴使用 nearest 避免原生 scrollIntoView 沿该轴滚动整页
    target.scrollIntoView({
      behavior: this.animated ? 'smooth' : 'auto',
      block: this.scrollY ? (this.mpScrollIntoViewAlignment || 'center') : 'nearest',
      inline: this.scrollX ? (this.mpScrollIntoViewAlignment || 'start') : 'nearest'
    })
  }

  private scrollToOffsetAnchor (
    target: HTMLElement, offset: number, coordinates: ScrollCoordinates,
    scrollX = this.scrollX, scrollY = this.scrollY
  ) {
    const { left, top } = coordinates
    let animatedAxes = false
    const wasNativeSmooth = this.nativeSmoothScroll
    this.nativeSmoothScroll = !!(this.animated || left?.animated || top?.animated)
    const deferred = scrollIntoViewWithOffset(this.el, target, {
      left: scrollX ? left?.value : this.el.scrollLeft,
      top: scrollY ? top?.value : this.el.scrollTop,
      offset: Number.isFinite(offset) ? offset : 0,
      scrollX: scrollX || (this.scrollX && this.nativeSmoothScroll),
      scrollY: scrollY || (this.scrollY && this.nativeSmoothScroll),
      alignment: this.mpScrollIntoViewAlignment,
      behavior: this.nativeSmoothScroll ? 'smooth' : 'auto',
      animateAxes: (x, y) => {
        animatedAxes = true
        this.nativeSmoothScroll = false
        this.animatedAnchor ??= { selector: target.id, matchesScope: captureScrollAnchorScope(this.el, target) }
        const anchor = this.animatedAnchor
        this.applyScrollCoordinates({
          left: scrollX && x !== undefined ? left ?? { value: x, anchor } : undefined,
          top: scrollY && y !== undefined ? top ?? { value: y, anchor } : undefined,
        })
      },
    })
    // Custom animations already invalidate their own axes in writeCoordinates.
    // A measurement retry must not interrupt an independent fallback animation.
    if (!animatedAxes) {
      if (scrollY && !deferred?.top) this.verticalScrollVersion++
      if (scrollX && !deferred?.left) this.horizontalScrollVersion++
    }
    if (deferred) {
      if (wasNativeSmooth) stopNativeScrollAnchor(this.el)
      this.nativeSmoothScroll = false
      this.deferredAnchor = {
        selector: target.id,
        matchesScope: captureScrollAnchorScope(this.el, target),
        scrollX: deferred.left,
        scrollY: deferred.top,
      }
      this.syncLayoutRetry()
    }
    return deferred
  }

  @Method()
  async mpScrollIntoViewMethod (selector: string) {
    if (typeof selector !== 'string') return
    const target = this.findAnchorTarget(selector)
    if (!target) return
    this.clearAnchor()
    if (this.pendingAnchor) {
      this.pendingAnchor = this.createPendingAnchor(selector, target)
      return
    }
    if (this.mpScrollIntoViewOffset != null) {
      if (this.scrollX || this.scrollY) this.alignOffsetAnchor(target, this.mpScrollIntoViewOffset)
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
      this.syncLayoutRetry()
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
