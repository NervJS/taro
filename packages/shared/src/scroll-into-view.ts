import { localAnchorRect } from './scroll-geometry'

function scrollContainerTo (container: Element, position: ScrollToOptions) {
  // SelectorQuery can replace the instance method with the mini-program adapter.
  const nativeScrollTo = container.ownerDocument.defaultView?.HTMLElement.prototype.scrollTo
  if (nativeScrollTo) nativeScrollTo.call(container, position)
  else container.scrollTo(position)
}

/** Interrupt a native anchor animation while its replacement has no layout box. */
export function stopNativeScrollAnchor (container: HTMLElement) {
  scrollContainerTo(container, {
    left: container.scrollLeft,
    top: container.scrollTop,
    behavior: 'instant' as ScrollBehavior,
  })
}

interface ScrollTarget {
  offset: number
  scrollX: boolean
  scrollY: boolean
  // A later controlled coordinate can replace either axis of the anchor.
  top?: number
  left?: number
  alignment?: ScrollLogicalPosition
  behavior: ScrollBehavior
  animateAxes?: (left: number | undefined, top: number | undefined) => void
}

function anchorPosition (container: HTMLElement, target: Element, options: ScrollTarget) {
  const { offset, scrollX, scrollY, alignment, behavior } = options
  const view = container.ownerDocument.defaultView
  const css = view?.getComputedStyle(container)
  const targetStyle = view?.getComputedStyle(target)
  const rect = localAnchorRect(container, target, css, targetStyle)

  function delta (start: number, size: number, extent: number, align: ScrollLogicalPosition) {
    if (align === 'center') return start - (extent - size) / 2
    if (align === 'end') return start - extent + size
    if (align === 'nearest') {
      if (start >= 0 && start + size <= extent) return 0
      if (start < 0 && start + size > extent) return 0
      return (start < 0 && size <= extent) || (start >= 0 && size > extent) ? start : start + size - extent
    }
    return start
  }

  function scrollPadding (value: string | undefined, extent: number) {
    if (value?.endsWith('%')) return extent * Number.parseFloat(value) / 100
    if (value?.endsWith('px')) return Number.parseFloat(value)
    if (!value || value === 'auto') return 0
    // Computed scroll-padding can retain length-percentage expressions. Resolve
    // those using layout, with the corresponding scrollport extent as the basis.
    // Read computed width rather than a rect so transforms do not scale it twice.
    const doc = container.ownerDocument
    const host = doc.createElement('div')
    const probe = doc.createElement('div')
    host.style.cssText = `all:initial;position:fixed;visibility:hidden;pointer-events:none;contain:strict;width:${extent}px;height:0;left:0;top:0`
    probe.style.cssText = 'all:initial;display:block;box-sizing:content-box;min-width:0;max-width:none'
    probe.style.width = value
    if (!probe.style.width) return 0
    host.appendChild(probe)
    ;(doc.body || doc.documentElement).appendChild(host)
    try {
      return Number.parseFloat(doc.defaultView?.getComputedStyle(probe).width || '') || 0
    } finally {
      host.remove()
    }
  }

  const margin = (value?: string) => Number.parseFloat(value || '') || 0
  const position: ScrollToOptions = { behavior }
  if (scrollY && options.top !== undefined) {
    position.top = options.top
  } else if (scrollY && rect.top !== undefined) {
    const top = scrollPadding(css?.scrollPaddingTop, container.clientHeight)
    const bottom = scrollPadding(css?.scrollPaddingBottom, container.clientHeight)
    const marginStart = margin(targetStyle?.scrollMarginTop)
    const marginEnd = margin(targetStyle?.scrollMarginBottom)
    position.top = container.scrollTop + delta(
      rect.top - container.clientTop - top - marginStart + offset,
      rect.height + marginStart + marginEnd, Math.max(0, container.clientHeight - top - bottom), alignment || 'center'
    )
  }
  if (scrollX && options.left !== undefined) {
    position.left = options.left
  } else if (scrollX && rect.left !== undefined) {
    let inline = alignment || 'start'
    const rtl = (inline === 'start' || inline === 'end') &&
      css?.direction === 'rtl'
    if (rtl) inline = inline === 'start' ? 'end' : 'start'
    const left = scrollPadding(css?.scrollPaddingLeft, container.clientWidth)
    const right = scrollPadding(css?.scrollPaddingRight, container.clientWidth)
    const marginStart = margin(targetStyle?.scrollMarginLeft)
    const marginEnd = margin(targetStyle?.scrollMarginRight)
    position.left = container.scrollLeft + delta(
      rect.left - container.clientLeft - left - marginStart + offset,
      rect.width + marginStart + marginEnd, Math.max(0, container.clientWidth - left - right), inline
    )
  }
  return position
}

/** Scroll only the supplied container. Retry just the axes that could not be measured. */
export function scrollIntoViewWithOffset (container: HTMLElement, target: Element, options: ScrollTarget) {
  const position = anchorPosition(container, target, options)
  const { left, top, behavior } = position
  const { scrollX, scrollY } = options
  const pending = { left: scrollX && left === undefined, top: scrollY && top === undefined }
  const deferred = pending.left || pending.top ? pending : undefined
  if (left === undefined && top === undefined) return deferred
  // A native smooth scroll couples the axes. Independent animations let a new
  // coordinate replace one destination without stopping the other.
  if (behavior === 'smooth' && options.animateAxes && scrollX && scrollY &&
      (deferred || left !== container.scrollLeft || top !== container.scrollTop)) {
    options.animateAxes(left, top)
    return deferred
  }
  scrollContainerTo(container, position)
  return deferred
}
