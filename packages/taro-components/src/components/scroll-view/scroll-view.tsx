import { Component, ComponentInterface, Element, Event, EventEmitter, h, Host, Listen, Method, Prop, Watch } from '@stencil/core'
import { ScrollController } from '@tarojs/shared'
import classNames from 'classnames'

import { debounce, handleStencilNodes } from '../../utils'

import type { ScrollCoordinates } from '@tarojs/shared'
import type { ScrollViewContext } from '@tarojs/taro'

interface PendingAnchor extends ScrollCoordinates {
  find: ReturnType<ScrollController['capture']>
  fallback?: ScrollCoordinates
}

type ScrollCoordinateProp = number | string | null | undefined

function parseScrollCoordinate (value: ScrollCoordinateProp) {
  // A missing or removed attribute is distinct from an explicit zero.
  return value == null ? NaN : Number(value)
}

@Component({
  tag: 'taro-scroll-view-core',
  styleUrl: './style/index.scss'
})
export class ScrollView implements ComponentInterface {
  // An imperative anchor can override the prop for this batch only.
  private pendingAnchor?: PendingAnchor
  private controller?: ScrollController
  // An axis enabled in the same batch must preserve later coordinates.
  private renderCoordinates?: ScrollCoordinates
  private scrollAxesChanged = false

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

  private get scroll () {
    this.controller ??= new ScrollController(this.el, () => ({
      scrollX: this.scrollX,
      scrollY: this.scrollY,
      animated: this.animated,
      offset: this.mpScrollIntoViewOffset,
      alignment: this.mpScrollIntoViewAlignment,
    }))
    return this.controller
  }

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
    if ((this.pendingAnchor || this.scroll.deferred) && value === previous) return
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
    this.scroll.write({ [axis]: coordinate })
  }

  @Watch('mpScrollIntoView')
  watchScrollIntoView () {
    if (this.el.__taroLegacyScrollAnchor && this.mpScrollIntoViewOffset == null && !this.pendingAnchor) {
      this.scroll.cancelAnchor()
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
    const key = axis === 'scrollX' ? 'left' : 'top'
    this.scroll.setAxis(key, enabled)
    if (this.scroll.deferred) {
      if (enabled && this.renderCoordinates?.[key]) this.scroll.write({ [key]: this.renderCoordinates[key] })
    } else if (enabled && this.mpScrollIntoViewOffset != null) {
      this.pendingAnchor ??= this.createPendingAnchor()
      Object.assign(this.pendingAnchor, this.renderCoordinates)
      this.renderCoordinates = undefined
    }
    if (!enabled) {
      delete this.pendingAnchor?.[key]
      delete this.pendingAnchor?.fallback?.[key]
    }
    this.scrollAxesChanged = true
  }

  @Watch('mpScrollIntoViewAlignment')
  watchScrollIntoViewAlignment () {
    // A pending command reads the final alignment when it runs.
    if (this.mpScrollIntoViewOffset != null && !this.pendingAnchor && !this.scroll.deferred) this.scheduleAnchorUpdate()
  }

  private createPendingAnchor (find = this.scroll.capture(this.mpScrollIntoView)): PendingAnchor {
    const pending: PendingAnchor = { find }
    // Earlier coordinates are fallbacks if the new target is missing or hidden.
    if (this.pendingAnchor) {
      const { left, top, fallback } = this.pendingAnchor
      pending.fallback = { left: left ?? fallback?.left, top: top ?? fallback?.top }
    }
    return pending
  }

  private scheduleAnchorUpdate () {
    this.scroll.cancelAnchor()
    this.renderCoordinates = undefined
    if (!this.pendingAnchor) Promise.resolve().then(() => this.flushAnchorUpdate())
    this.pendingAnchor = this.createPendingAnchor()
  }

  private flushAnchorUpdate () {
    // Wait for the new overflow classes before measuring the scrollport.
    if (!this.pendingAnchor || (this.scrollAxesChanged && this.mpScrollIntoViewOffset != null)) return
    const { find, fallback, ...coordinates } = this.pendingAnchor
    this.pendingAnchor = undefined
    if (!this.el.isConnected) return
    const { left, top } = coordinates
    const needsAnchor = (this.scrollX && !left) || (this.scrollY && !top)
    if (needsAnchor || (this.mpScrollIntoViewOffset == null && !left && !top)) {
      if (this.scroll.align(find, { coordinates, fallback })) return
    }
    this.scroll.write({ ...fallback, ...coordinates })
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
    if (this.pendingAnchor) return
    if (this.renderCoordinates) {
      Object.assign(this.renderCoordinates, coordinates)
    } else if (this.mpScrollIntoViewOffset != null && this.mpScrollIntoView &&
      (!this.scrollX || !this.scrollY) && (coordinates.top || coordinates.left)) {
      // Awaiting this method can be followed by an axis change in the same task.
      // A standalone method need not render, so expire only its own batch.
      this.renderCoordinates = coordinates
      setTimeout(() => {
        if (this.renderCoordinates === coordinates) this.renderCoordinates = undefined
      }, 0)
    }
    this.scroll.write(coordinates)
  }

  disconnectedCallback () {
    this.controller?.disconnect()
    this.controller = undefined
    this.pendingAnchor = this.renderCoordinates = undefined
    this.scrollAxesChanged = false
  }

  @Method()
  async mpScrollIntoViewMethod (selector: string) {
    if (typeof selector !== 'string') return
    if (!selector) {
      this.scroll.cancelAnchor()
      if (this.pendingAnchor) this.pendingAnchor.find = () => undefined
      return
    }
    const find = this.scroll.capture(selector)
    if (!find()) return
    this.scroll.cancelAnchor()
    this.renderCoordinates = undefined
    if (this.pendingAnchor) {
      this.pendingAnchor = this.createPendingAnchor(find)
    } else if (this.mpScrollIntoViewOffset == null || this.scrollX || this.scrollY) {
      this.scroll.align(find)
    }
  }

  componentDidLoad () {
    this.scroll.write({
      top: { value: parseScrollCoordinate(this.mpScrollTop) },
      left: { value: parseScrollCoordinate(this.mpScrollLeft) },
    })
    if (!this.mpScrollIntoView || (!this.scrollX && !this.scrollY)) return
    const find = this.scroll.capture(this.mpScrollIntoView)
    // Preserve native timing on visible mounts, but keep hidden requests alive.
    if (this.mpScrollIntoViewOffset != null || this.el.getClientRects?.().length === 0 || find()?.getClientRects?.().length === 0) {
      this.scroll.align(find, { initial: this.mpScrollIntoViewOffset != null })
    }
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
      this.scroll.resume()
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
