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

// Computed percentages and calc() expressions need a length basis. Resolve
// mixed values as a CSS inset so negative translations are preserved.
export function cssLength (doc: Document, value: string | undefined, extent: number) {
  if (!value || value === 'auto') return 0
  if (value.endsWith('%')) return extent * parseFloat(value) / 100
  if (!value.includes('(')) return parseFloat(value) || 0
  const host = doc.createElement('div')
  const probe = host.appendChild(doc.createElement('div'))
  host.style.cssText = `all:initial;position:fixed;visibility:hidden;pointer-events:none;contain:strict;width:${extent}px;height:0;left:0;top:0`
  probe.style.cssText = 'all:initial;position:absolute'
  probe.style.left = value
  if (!probe.style.left) return 0
  ;(doc.body || doc.documentElement).appendChild(host)
  try {
    return parseFloat(doc.defaultView?.getComputedStyle(probe).left || '') || 0
  } finally {
    host.remove()
  }
}

function translateParts (value?: string) {
  if (!value || value === 'none') return []
  // Only spaces outside CSS functions separate translation components.
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++
    if (value[i] === ')') depth--
    if (value[i] === ' ' && depth === 0) {
      parts.push(value.slice(start, i))
      start = i + 1
    }
  }
  parts.push(value.slice(start))
  return parts
}

function layoutZoom (css?: CSSStyleDeclaration) {
  return parseFloat(css?.getPropertyValue?.('zoom') || '') || 1
}

function transformMatrix (transform?: string) {
  if (transform?.startsWith('matrix')) return transform.slice(transform.indexOf('(') + 1, -1).split(',').map(Number)
}

type Vector = [number, number, number]

// Apply the same CSS transform order to direction vectors and local corners.
// Translations cancel for directions. Points also need the perspective divide.
function transformVectors (vectors: Vector[], style?: CSSStyleDeclaration, zoom = 1, points = false) {
  const m = transformMatrix(style?.transform)
  if (m) {
    for (const vector of vectors) {
      const [x, y, z] = vector
      if (m.length === 16) {
        const w = points ? m[3] * x + m[7] * y + m[11] * z + m[15] : 1
        for (let i = 0; i < 3; i++) {
          vector[i] = (m[i] * x + m[4 + i] * y + m[8 + i] * z + (points ? m[12 + i] : 0)) / w
        }
      } else if (m.length === 6) {
        vector[0] = m[0] * x + m[2] * y + (points ? m[4] : 0)
        vector[1] = m[1] * x + m[3] * y + (points ? m[5] : 0)
      }
    }
  }

  function prepend (colX: Vector, colY: Vector, colZ: Vector = [0, 0, 1]) {
    for (const axis of vectors) {
      const [x, y, z] = axis
      for (let i = 0; i < 3; i++) axis[i] = colX[i] * x + colY[i] * y + colZ[i] * z
    }
  }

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
  return m?.length === 16 && !!(m[3] || m[7] || m[11] || m[15] !== 1)
}

function scrollTransform (
  element: Element,
  css?: CSSStyleDeclaration,
  stopBefore?: HTMLElement,
  transformElement = hasTransformBox(element, css?.display)
) {
  const view = element.ownerDocument.defaultView
  const horizontal: Vector = [1, 0, 0]
  const vertical: Vector = [0, 1, 0]
  let perspective = false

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
    // Layout zoom also applies to non-replaced inline wrappers.
    const zoom = layoutZoom(computed)
    if (transformVectors([horizontal, vertical], style, zoom)) perspective = true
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

// Walk layout boxes inside the port. Screen rectangles lose the depth needed
// to undo perspective. Project the four corners locally without changing any
// ancestor's transform, scroll range or in-flight scroll.
function projectedRect (container: HTMLElement, target: HTMLElement, style?: CSSStyleDeclaration) {
  const view = container.ownerDocument.defaultView
  const { width, height } = borderBoxSize(target, style)
  const corners: Vector[] = [[0, 0, 0], [width, 0, 0], [0, height, 0], [width, height, 0]]
  let node = target
  while (node !== container) {
    const css = view?.getComputedStyle(node)
    const parent = node.offsetParent as HTMLElement | null
    if (!parent) return
    // Each intervening scroll offset is in that wrapper's CSS pixels. Subtract
    // it before applying the wrapper's zoom, even when it is statically positioned.
    const outside = !container.contains(parent)
    if (outside && parent !== container.offsetParent) return
    const next = outside ? container : parent
    let zoom = layoutZoom(css)
    let x = node.offsetLeft * zoom
    let y = node.offsetTop * zoom
    for (let p = composedParent(node); p && p !== next; p = composedParent(p)) {
      const scale = layoutZoom(view?.getComputedStyle(p))
      x = (x - p.scrollLeft) * scale
      y = (y - p.scrollTop) * scale
      zoom *= scale
    }
    x += (outside ? -container.offsetLeft : next.clientLeft) - next.scrollLeft
    y += (outside ? -container.offsetTop : next.clientTop) - next.scrollTop
    const [ox, oy, oz = 0] = (css?.transformOrigin || '0 0').split(' ').map(parseFloat)
    const projection = view?.getComputedStyle(next)
    const distance = parseFloat(projection?.perspective || '')
    const [px, py] = (projection?.perspectiveOrigin || '0 0').split(' ').map(parseFloat)
    const [tx, ty, tz] = translateParts(css?.translate)
    const box = borderBoxSize(node, css)
    x += (ox + cssLength(node.ownerDocument, tx, box.width)) * zoom
    y += (oy + cssLength(node.ownerDocument, ty, box.height)) * zoom
    const depth = oz + cssLength(node.ownerDocument, tz, 0)
    for (const p of corners) {
      p[0] -= ox
      p[1] -= oy
      p[2] -= oz
    }
    transformVectors(corners, css, 1, true)
    for (const point of corners) {
      const [left, top] = point
      const z = (point[2] + depth) * zoom
      const w = distance ? 1 - z / distance : 1
      point[0] = px + (x + left * zoom - px) / w
      point[1] = py + (y + top * zoom - py) / w
      point[2] = projection?.transformStyle === 'preserve-3d' ? z / w : 0
    }
    node = next
  }
  const xs = corners.map(p => p[0])
  const ys = corners.map(p => p[1])
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  if (corners.every(p => p.every(Number.isFinite))) {
    return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top }
  }
}

// SVG graphics lack offsetParent. Compare their CTM to an empty SVG viewport
// at the scroll origin, so browser viewBox and intermediate transforms cancel.
function svgRect (container: HTMLElement, target: SVGGraphicsElement, css?: CSSStyleDeclaration) {
  if (!target.getScreenCTM || !target.getBBox) return
  const doc = container.ownerDocument
  const marker = doc.createElement('div')
  marker.style.cssText = 'all:initial;position:absolute;left:0;top:0;width:0;height:0;contain:strict;visibility:hidden;pointer-events:none'
  const origin = marker.appendChild(doc.createElementNS('http://www.w3.org/2000/svg', 'svg'))
  origin.style.cssText = 'all:initial;display:block;width:0;height:0'
  container.appendChild(marker)
  try {
    const base = origin.getScreenCTM()
    const screen = target.getScreenCTM()
    if (!base || !screen || !(base.a * base.d - base.b * base.c)) return
    let matrix = base.inverse().multiply(screen)
    const viewport = target.localName === 'svg' && !target.ownerSVGElement
    if (viewport) {
      const ctm = target.getCTM()
      if (!ctm || !(ctm.a * ctm.d - ctm.b * ctm.c)) return
      matrix = matrix.multiply(ctm.inverse())
    }
    const box = viewport
      ? { x: 0, y: 0, width: parseFloat(css?.width || ''), height: parseFloat(css?.height || '') }
      : target.getBBox()
    const { a, b, c, d, e, f } = matrix
    const left = e + a * box.x + c * box.y + Math.min(0, a * box.width) + Math.min(0, c * box.height)
    const top = f + b * box.x + d * box.y + Math.min(0, b * box.width) + Math.min(0, d * box.height)
    const width = Math.abs(a * box.width) + Math.abs(c * box.height)
    const height = Math.abs(b * box.width) + Math.abs(d * box.height)
    if (![left, top, width, height].every(Number.isFinite)) return
    // A static port shares its offset parent with the absolute marker.
    if (marker.offsetParent !== container) return { left: left - container.offsetLeft, top: top - container.offsetTop, width, height }
    return { left: left + container.clientLeft - container.scrollLeft, top: top + container.clientTop - container.scrollTop, width, height }
  } finally {
    marker.remove()
  }
}

export function localAnchorRect (container: HTMLElement, target: Element, css?: CSSStyleDeclaration, targetStyle?: CSSStyleDeclaration) {
  const { a, b, c, d, perspective } = scrollTransform(container, css)
  const pending = { left: undefined, top: undefined, width: 0, height: 0 }
  const html = target as HTMLElement
  if ((perspective || b || c) && !Number.isFinite(html.offsetWidth)) {
    return svgRect(container, target as SVGGraphicsElement, targetStyle) ?? pending
  }
  if (perspective) return projectedRect(container, html, targetStyle) ?? pending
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
  if (local.perspective || (css?.perspective && css.perspective !== 'none')) {
    return projectedRect(container, html, targetStyle) ?? pending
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
