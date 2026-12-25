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

// Computed styles can report transforms even on boxes that do not apply them.
function hasTransformBox (node: Element, display?: string) {
  if (display === 'inline' && node.namespaceURI === 'http://www.w3.org/1999/xhtml') {
    // Text fragments have neither a client box nor a scrollable area.
    // An atomic inline can transform its own box and its rendered descendants.
    return node.clientWidth > 0 || node.clientHeight > 0 || node.scrollWidth > 0 || node.scrollHeight > 0
  }
  return display !== 'contents' && display !== 'table-column' && display !== 'table-column-group'
}

function composedParent (node: Element): Element | null {
  const parent = node.parentNode
  return node.assignedSlot || node.parentElement || (parent?.nodeType === 11 ? (parent as ShadowRoot).host : null)
}

function transformMatrix (transform?: string) {
  if (transform?.startsWith('matrix')) return transform.slice(transform.indexOf('(') + 1, -1).split(',').map(Number)
}

// Computed transforms are serialized as matrix() or matrix3d(), including on
// WebViews without DOMMatrix. Translation cancels between the two rects.
function scrollTransform (
  element: Element,
  css?: CSSStyleDeclaration,
  stopBefore?: HTMLElement,
  transformElement = hasTransformBox(element, css?.display)
) {
  const view = element.ownerDocument.defaultView
  type Vector = [number, number, number]
  const horizontal: Vector = [1, 0, 0]
  const vertical: Vector = [0, 1, 0]
  let perspective = false

  // Prepend each ancestor in CSS order. Taking column lengths before this
  // multiplication loses the direction of rotations and cancelling skews.
  function prepend (colX: Vector, colY: Vector, colZ: Vector = [0, 0, 1]) {
    for (const axis of [horizontal, vertical]) {
      const [x, y, z] = axis
      for (let i = 0; i < 3; i++) axis[i] = colX[i] * x + colY[i] * y + colZ[i] * z
    }
  }

  let node: Element | null = element
  while (node && node !== stopBefore) {
    const computed = node === element ? css : view?.getComputedStyle(node)
    const transformable = node === element ? transformElement : hasTransformBox(node, computed?.display)
    const style = transformable ? computed : undefined
    if (node !== element && style?.perspective && style.perspective !== 'none') perspective = true
    if (style?.transformStyle !== 'preserve-3d') {
      horizontal[2] = 0
      vertical[2] = 0
    }
    const m = transformMatrix(style?.transform)
    if (m) {
      if (m.length === 16) {
        if (m[3] || m[7] || m[11] || m[15] !== 1) perspective = true
        prepend([m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]])
      }
      if (m.length === 6) prepend([m[0], m[1], 0], [m[2], m[3], 0])
    }
    // Layout zoom also applies to non-replaced inline wrappers.
    const zoom = Number.parseFloat(computed?.getPropertyValue?.('zoom') || '') || 1
    if (style?.scale && style.scale !== 'none') {
      const [sx, sy = sx, sz = 1] = style.scale.split(' ').map(Number)
      prepend([sx * zoom, 0, 0], [0, sy * zoom, 0], [0, 0, sz])
    } else if (zoom !== 1) {
      prepend([zoom, 0, 0], [0, zoom, 0])
    }
    if (style?.rotate && style.rotate !== 'none') {
      // Computed rotate is an optional axis (keyword or vector) and degrees.
      const parts = style.rotate.split(' ')
      const angle = Number.parseFloat(parts.pop()!) * Math.PI / 180
      const axis = parts.length === 3 ? parts.map(Number)
        : parts[0] === 'x' ? [1, 0, 0] : parts[0] === 'y' ? [0, 1, 0] : [0, 0, 1]
      const length = Math.hypot(...axis)
      if (length) {
        const [x, y, z] = axis.map(n => n / length)
        const cos = Math.cos(angle)
        const sin = Math.sin(angle)
        const k = 1 - cos
        // Axis-angle rotation, with depth retained for preserve-3d ancestors.
        prepend(
          [cos + x * x * k, x * y * k + z * sin, x * z * k - y * sin],
          [x * y * k - z * sin, cos + y * y * k, y * z * k + x * sin],
          [x * z * k + y * sin, y * z * k - x * sin, cos + z * z * k]
        )
      }
    }
    node = composedParent(node)
  }
  return { a: horizontal[0], b: horizontal[1], c: vertical[0], d: vertical[1], perspective }
}

// Keep fractional pixels before scaling, but trust the layout box when a
// scrollbar or a non-pixel size makes the computed dimensions disagree.
function borderBoxSize (element: HTMLElement, css?: CSSStyleDeclaration) {
  const px = (value: string) => Number.parseFloat(value) || 0
  const borderBox = css?.boxSizing === 'border-box'
  let width = element.offsetWidth
  let height = element.offsetHeight
  if (css?.width?.endsWith('px')) {
    const extra = borderBox ? 0 : px(css.paddingLeft) + px(css.paddingRight) + px(css.borderLeftWidth) + px(css.borderRightWidth)
    const resolved = px(css.width) + extra
    if (Math.abs(resolved - width) <= 0.5) width = resolved
  }
  if (css?.height?.endsWith('px')) {
    const extra = borderBox ? 0 : px(css.paddingTop) + px(css.paddingBottom) + px(css.borderTopWidth) + px(css.borderBottomWidth)
    const resolved = px(css.height) + extra
    if (Math.abs(resolved - height) <= 0.5) height = resolved
  }
  return { width, height }
}

// Screen bounds lose depth under perspective. SVG graphics also lack an HTML
// layout box. Ask the browser for bounds in the scrollport's own plane, keeping
// the target's transforms, SVG viewBox and intermediate scrollers intact.
function measureInScrollport (container: HTMLElement, target: Element) {
  const view = container.ownerDocument.defaultView
  if (!view?.KeyframeEffect || !view.Animation) return
  const effects: Animation[] = []
  const ancestors: Array<{ node: Element, left: number, top: number }> = []
  try {
    for (let node: Element | null = container; node; node = composedParent(node)) {
      if (node !== container) ancestors.push({ node, left: node.scrollLeft, top: node.scrollTop })
      const style = view.getComputedStyle(node)
      const projection = node !== container && style.perspective && style.perspective !== 'none'
      // Keep translations and positive axis-aligned scales. Removing them can
      // shrink an ancestor's scroll range even though the rects share them.
      const m = transformMatrix(style.transform)
      const aligned = !m || (m.length === 6 && m[0] > 0 && m[1] === 0 && m[2] === 0 && m[3] > 0)
      if (!projection && aligned && [style.rotate, style.scale].every(value => !value || value === 'none')) continue
      // A non-playing effect preserves the containing block and leaves inline
      // styles and CSS transitions alone. Never clear transforms inside the port.
      const transform = m?.length === 6 ? `translate(${m[4]}px, ${m[5]}px)` : 'translate(0px)'
      const frame = { transform, rotate: 'none', scale: 'none', ...(projection ? { perspective: 'none' } : {}) }
      effects.push(new view.Animation(new view.KeyframeEffect(node, [frame, frame], 1), null))
    }
    // Batch the effects before reading layout, even across nested transforms.
    for (const effect of effects) effect.currentTime = 0
    const { a, b, c, d, perspective } = scrollTransform(container, view.getComputedStyle(container))
    if (perspective || b || c || !(a > 0 && d > 0)) return
    const outer = container.getBoundingClientRect()
    const inner = target.getBoundingClientRect()
    const left = (inner.left - outer.left) / a
    const top = (inner.top - outer.top) / d
    const width = inner.width / a
    const height = inner.height / d
    if ([left, top, width, height].every(Number.isFinite)) return { left, top, width, height }
  } catch (error) {
    // Some WebViews expose the constructors without supporting a null timeline.
    if (!(error instanceof view.TypeError) && !(error instanceof view.DOMException && error.name === 'NotSupportedError')) throw error
  } finally {
    for (const effect of effects) effect.cancel()
    // Layout can clamp a scroller even for a synchronous measurement. Restore
    // its position only after the original overflow bounds are back.
    for (const { node, left, top } of ancestors) {
      if (node.scrollLeft !== left || node.scrollTop !== top) {
        scrollContainerTo(node, { left, top, behavior: 'instant' as ScrollBehavior })
      }
    }
  }
}

function localAnchorRect (container: HTMLElement, target: Element, css?: CSSStyleDeclaration, targetStyle?: CSSStyleDeclaration) {
  const { a, b, c, d, perspective } = scrollTransform(container, css)
  const pending = { left: undefined, top: undefined, width: 0, height: 0 }
  if (perspective) {
    const measured = measureInScrollport(container, target)
    if (measured) return measured
    // Older WebViews can still expose layout coordinates before projection.
    const html = target as HTMLElement
    if (html.offsetParent === container && Number.isFinite(html.offsetWidth) && Number.isFinite(html.offsetHeight)) {
      return {
        left: html.offsetLeft + container.clientLeft - container.scrollLeft,
        top: html.offsetTop + container.clientTop - container.scrollTop,
        ...borderBoxSize(html, targetStyle),
      }
    }
    return pending
  }
  const outer = container.getBoundingClientRect()
  const inner = target.getBoundingClientRect()
  if (!b && !c) {
    // A collapsed axis has a client rect but no usable screen distance.
    return {
      left: Math.abs(a) > Number.EPSILON ? (a > 0 ? inner.left - outer.left : inner.right - outer.right) / a : undefined,
      top: Math.abs(d) > Number.EPSILON ? (d > 0 ? inner.top - outer.top : inner.bottom - outer.bottom) / d : undefined,
      width: a ? inner.width / Math.abs(a) : 0,
      height: d ? inner.height / Math.abs(d) : 0,
    }
  }

  // An axis-aligned bounding box keeps the projected center even when its
  // corners are rotated. Invert the center displacement in scrollport space.
  const dx = inner.left - outer.left + (inner.width - outer.width) / 2
  const dy = inner.top - outer.top + (inner.height - outer.height) / 2
  const det = a * d - b * c
  // Project both edges into the scrollport before taking their bounding box.
  // The center already accounts for translation and transform origins.
  const transformTarget = hasTransformBox(target, targetStyle?.display)
  let local = scrollTransform(target, targetStyle, container, transformTarget)
  const html = target as HTMLElement
  // Preserve the scrollport's own perspective when measuring its children.
  if (local.perspective || (css?.perspective && css.perspective !== 'none') ||
      !Number.isFinite(html.offsetWidth) || !Number.isFinite(html.offsetHeight)) {
    return measureInScrollport(container, target) ?? pending
  }
  const port = borderBoxSize(container, css)
  // A rendered point stays a point under an invertible transform, even when
  // an empty inline fragment reports a nonzero offsetWidth.
  const box = inner.width === 0 && inner.height === 0 && det !== 0
    ? { width: 0, height: 0 }
    : borderBoxSize(html, targetStyle)
  // Border-only and subpixel controls can have zero integer client dimensions.
  // In that case compare both projections with the actual screen bounds.
  if (!transformTarget && targetStyle?.display === 'inline' &&
      [targetStyle.transform, targetStyle.scale, targetStyle.rotate].some(value => value && value !== 'none')) {
    const error = (m: typeof local) => {
      const w = Math.abs(a * m.a + c * m.b) * box.width + Math.abs(a * m.c + c * m.d) * box.height
      const h = Math.abs(b * m.a + d * m.b) * box.width + Math.abs(b * m.c + d * m.d) * box.height
      return Math.abs(w - inner.width) + Math.abs(h - inner.height)
    }
    const transformed = scrollTransform(target, targetStyle, container, true)
    if (error(transformed) < error(local)) local = transformed
  }
  const width = Math.abs(local.a) * box.width + Math.abs(local.c) * box.height
  const height = Math.abs(local.b) * box.width + Math.abs(local.d) * box.height
  // If exactly one projected axis vanishes, the other is still measurable.
  const x = a * a + b * b
  const y = c * c + d * d
  const collapsedX = x <= Number.EPSILON ** 2
  const collapsedY = y <= Number.EPSILON ** 2
  let left: number | undefined
  let top: number | undefined
  if (collapsedX || collapsedY) {
    if (!collapsedX) left = (a * dx + b * dy) / x
    if (!collapsedY) top = (c * dx + d * dy) / y
  } else if (Math.abs(det) > Number.EPSILON * Math.sqrt(x * y)) {
    left = (d * dx - c * dy) / det
    top = (a * dy - b * dx) / det
  }
  return {
    left: left === undefined ? undefined : left + (port.width - width) / 2,
    top: top === undefined ? undefined : top + (port.height - height) / 2,
    width,
    height,
  }
}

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

/** Scroll only the supplied container. Return the axes that need a new measurement after layout recovers. */
export function scrollIntoViewWithOffset (
  container: HTMLElement,
  target: Element,
  options: {
    offset: number
    scrollX: boolean
    scrollY: boolean
    // A later controlled coordinate can replace either axis of the anchor.
    top?: number
    left?: number
    animateAxes?: (left: number | undefined, top: number | undefined) => void
    alignment?: ScrollLogicalPosition
    behavior: ScrollBehavior
  }
) {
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
  // Writing either coordinate cancels a native smooth scroll on both axes.
  // Use the component's independently cancellable animations for two-axis moves.
  const { left, top } = position
  const pending = { left: scrollX && left === undefined, top: scrollY && top === undefined }
  const deferred = pending.left || pending.top ? pending : undefined
  if (left === undefined && top === undefined) return deferred
  if (behavior === 'smooth' && options.animateAxes && scrollX && scrollY &&
      (deferred || left !== container.scrollLeft || top !== container.scrollTop)) {
    options.animateAxes(left, top)
    return deferred
  }
  scrollContainerTo(container, position)
  return deferred
}
