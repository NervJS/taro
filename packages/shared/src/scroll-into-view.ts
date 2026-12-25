/** Match a literal ID locally, keeping the legacy document fallback for native scrolling. */
export function findScrollAnchor (container: HTMLElement, id: string, localOnly: boolean) {
  if (!id) return
  const target = container.ownerDocument.getElementById(id)
  if (target && target !== container && container.contains(target)) return target
  // Another ScrollView can use the same ID. Only scan descendants on a lookup miss.
  const local = Array.from(container.querySelectorAll<HTMLElement>('[id]')).find(node => node.id === id)
  return local ?? (localOnly ? undefined : target)
}

/** Allow replacement nodes in the original ScrollView, even if the ID is reused elsewhere. */
export function captureScrollAnchorScope (container: HTMLElement, target?: HTMLElement | null) {
  const owner = (node: HTMLElement) => node.parentElement?.closest('taro-scroll-view-core, .taro-scroll')
  // A target missing at dispatch time may only appear in the requesting view.
  const originalOwner = target ? owner(target) : container
  const local = !target || container.contains(target)
  return (node: HTMLElement) => container.contains(node) === local && owner(node) === originalOwner
}

// Rects include ancestor transforms. Using rounded layout dimensions to infer
// the scale would amplify subpixel rounding over long scroll distances.
function scrollScale (container: HTMLElement, outer: DOMRect, css?: CSSStyleDeclaration) {
  const view = container.ownerDocument.defaultView
  if (!view) return { x: 1, y: 1 }
  let x = 1
  let y = 1
  let node: Element | null = container
  while (node) {
    const style = node === container ? css : view.getComputedStyle(node)
    const zoom = Number.parseFloat(style?.getPropertyValue?.('zoom') || '') || 1
    x *= zoom
    y *= zoom
    if (style?.scale && style.scale !== 'none') {
      const [sx, sy = sx] = style.scale.split(' ').map(Number)
      x *= Math.abs(sx)
      y *= Math.abs(sy)
    }
    if (style?.transform && style.transform !== 'none') {
      if (!view.DOMMatrixReadOnly) {
        // Only fall back to the size ratio for transformed legacy WebViews.
        return {
          x: container.offsetWidth ? outer.width / container.offsetWidth : 1,
          y: container.offsetHeight ? outer.height / container.offsetHeight : 1,
        }
      }
      const { a, b, c, d } = new view.DOMMatrixReadOnly(style.transform)
      x *= Math.hypot(a, b)
      y *= Math.hypot(c, d)
    }
    // Follow the rendered tree across slots and shadow boundaries.
    node = node.assignedSlot || node.parentElement || (node.parentNode as ShadowRoot)?.host
  }
  return { x, y }
}

/** Scroll only the supplied container, applying an offset to the aligned target position. */
export function scrollIntoViewWithOffset (
  container: HTMLElement,
  target: HTMLElement,
  options: {
    offset: number
    scrollX: boolean
    scrollY: boolean
    // A later controlled coordinate can replace either axis of the anchor.
    top?: number
    left?: number
    animateAxes?: (left: number, top: number) => void
    alignment?: ScrollLogicalPosition
    behavior: ScrollBehavior
  }
) {
  const { offset, scrollX, scrollY, alignment, behavior } = options
  const outer = container.getBoundingClientRect()
  const inner = target.getBoundingClientRect()
  const css = container.ownerDocument.defaultView?.getComputedStyle(container)
  const { x: scaleX, y: scaleY } = scrollScale(container, outer, css)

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

  const targetStyle = container.ownerDocument.defaultView?.getComputedStyle(target)
  const margin = (value?: string) => Number.parseFloat(value || '') || 0
  const position: ScrollToOptions = { behavior }
  if (scrollY) {
    const top = scrollPadding(css?.scrollPaddingTop, container.clientHeight)
    const bottom = scrollPadding(css?.scrollPaddingBottom, container.clientHeight)
    const marginStart = margin(targetStyle?.scrollMarginTop)
    const marginEnd = margin(targetStyle?.scrollMarginBottom)
    position.top = options.top ?? container.scrollTop + delta(
      (inner.top - outer.top) / (scaleY || 1) - container.clientTop - top - marginStart + offset,
      inner.height / (scaleY || 1) + marginStart + marginEnd, Math.max(0, container.clientHeight - top - bottom), alignment || 'center'
    )
  }
  if (scrollX) {
    let inline = alignment || 'start'
    const rtl = (inline === 'start' || inline === 'end') &&
      css?.direction === 'rtl'
    if (rtl) inline = inline === 'start' ? 'end' : 'start'
    const left = scrollPadding(css?.scrollPaddingLeft, container.clientWidth)
    const right = scrollPadding(css?.scrollPaddingRight, container.clientWidth)
    const marginStart = margin(targetStyle?.scrollMarginLeft)
    const marginEnd = margin(targetStyle?.scrollMarginRight)
    position.left = options.left ?? container.scrollLeft + delta(
      (inner.left - outer.left) / (scaleX || 1) - container.clientLeft - left - marginStart + offset,
      inner.width / (scaleX || 1) + marginStart + marginEnd, Math.max(0, container.clientWidth - left - right), inline
    )
  }
  // Writing either coordinate cancels a native smooth scroll on both axes.
  // Use the component's independently cancellable animations for two-axis moves.
  const { left, top } = position
  if (behavior === 'smooth' && options.animateAxes && left !== undefined && top !== undefined &&
      (left !== container.scrollLeft || top !== container.scrollTop)) {
    options.animateAxes(left, top)
    return
  }
  // SelectorQuery can replace the instance method with the mini-program adapter.
  const nativeScrollTo = container.ownerDocument.defaultView?.HTMLElement.prototype.scrollTo
  if (nativeScrollTo) nativeScrollTo.call(container, position)
  else container.scrollTo(position)
}
