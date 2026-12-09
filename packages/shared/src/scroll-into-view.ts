/** Scroll only the supplied container, applying an offset to the aligned target position. */
export function scrollIntoViewWithOffset (
  container: HTMLElement,
  target: HTMLElement,
  options: {
    offset: number
    scrollX: boolean
    scrollY: boolean
    alignment?: ScrollLogicalPosition
    behavior: ScrollBehavior
  }
) {
  const { offset, scrollX, scrollY, alignment, behavior } = options
  const outer = container.getBoundingClientRect()
  const inner = target.getBoundingClientRect()
  const scaleX = container.offsetWidth ? outer.width / container.offsetWidth : 1
  const scaleY = container.offsetHeight ? outer.height / container.offsetHeight : 1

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

  const css = container.ownerDocument.defaultView?.getComputedStyle(container)

  function scrollPadding (value: string | undefined, extent: number) {
    if (value?.endsWith('%')) return extent * Number.parseFloat(value) / 100
    if (value?.endsWith('px')) return Number.parseFloat(value)
    return 0
  }

  const position: ScrollToOptions = { behavior }
  if (scrollY) {
    const top = scrollPadding(css?.scrollPaddingTop, container.clientHeight)
    const bottom = scrollPadding(css?.scrollPaddingBottom, container.clientHeight)
    position.top = container.scrollTop + delta(
      (inner.top - outer.top) / (scaleY || 1) - container.clientTop - top + offset, inner.height / (scaleY || 1), Math.max(0, container.clientHeight - top - bottom), alignment || 'center'
    )
  }
  if (scrollX) {
    let inline = alignment || 'start'
    const rtl = (inline === 'start' || inline === 'end') &&
      css?.direction === 'rtl'
    if (rtl) inline = inline === 'start' ? 'end' : 'start'
    const left = scrollPadding(css?.scrollPaddingLeft, container.clientWidth)
    const right = scrollPadding(css?.scrollPaddingRight, container.clientWidth)
    position.left = container.scrollLeft + delta(
      (inner.left - outer.left) / (scaleX || 1) - container.clientLeft - left + offset, inner.width / (scaleX || 1), Math.max(0, container.clientWidth - left - right), inline
    )
  }
  // SelectorQuery can replace the instance method with the mini-program adapter.
  const nativeScrollTo = container.ownerDocument.defaultView?.HTMLElement.prototype.scrollTo
  if (nativeScrollTo) nativeScrollTo.call(container, position)
  else container.scrollTo(position)
}
