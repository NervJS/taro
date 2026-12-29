import { localAnchorRect } from './scroll-geometry'
import { scrollIntoViewWithOffset, stopNativeScrollAnchor } from './scroll-into-view'

type Axis = 'top' | 'left'
type Axes = Record<Axis, boolean>
type Anchor = () => HTMLElement | undefined

interface ScrollOptions {
  scrollX: boolean
  scrollY: boolean
  animated: boolean
  offset?: number
  alignment?: ScrollLogicalPosition
}

interface Coordinate {
  value: number
  animated?: boolean
  duration?: number
}

export type ScrollCoordinates = Partial<Record<Axis, Coordinate>>

interface Motion {
  command: Coordinate
  anchor?: Anchor
  timer?: ReturnType<typeof setTimeout>
  frame?: number
  paused?: boolean
}

interface AnchorUpdate {
  axes?: Axes
  coordinates?: ScrollCoordinates
  fallback?: ScrollCoordinates
  initial?: boolean
}

interface PendingAnchor {
  find: Anchor
  axes: Axes
  recheck?: 'native' | ReturnType<typeof captureLayout>
  wasHidden?: boolean
}

const axes = ['top', 'left'] as const
const property = { top: 'scrollTop', left: 'scrollLeft' } as const
const inputEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

function hiddenAnchor (el: HTMLElement, target: HTMLElement) {
  return target.getClientRects?.().length === 0 || el.getClientRects?.().length === 0
}

// Measure in content coordinates so scrolling itself doesn't count as layout.
function anchorLayout (el: HTMLElement, target: HTMLElement) {
  const view = el.ownerDocument.defaultView
  const rect = localAnchorRect(el, target, view?.getComputedStyle(el), view?.getComputedStyle(target))
  return {
    top: (rect.top ?? NaN) + el.scrollTop,
    left: (rect.left ?? NaN) + el.scrollLeft,
    height: rect.height,
    width: rect.width,
    clientHeight: el.clientHeight,
    clientWidth: el.clientWidth,
    scrollHeight: el.scrollHeight,
    scrollWidth: el.scrollWidth,
  }
}

// A visible anchor may be clamped at mount. Revisit only axes whose layout
// changed, without reversing subsequent scrolling.
function captureLayout (el: HTMLElement, target: HTMLElement, animated: boolean) {
  const before = anchorLayout(el, target)
  const { scrollTop, scrollLeft } = el
  return (node: HTMLElement, requested: Axes) => {
    const after = anchorLayout(el, node)
    return {
      top: requested.top && (animated || el.scrollTop === scrollTop) &&
        (before.clientHeight !== after.clientHeight || before.scrollHeight !== after.scrollHeight ||
          Math.abs(before.top - after.top) >= 0.5 || before.height !== after.height),
      left: requested.left && (animated || el.scrollLeft === scrollLeft) &&
        (before.clientWidth !== after.clientWidth || before.scrollWidth !== after.scrollWidth ||
          Math.abs(before.left - after.left) >= 0.5 || before.width !== after.width),
    }
  }
}

/** Match a literal ID locally, keeping the legacy document fallback for native scrolling. */
function findScrollAnchor (container: HTMLElement, id: string, localOnly: boolean) {
  if (!id) return
  const target = container.ownerDocument.getElementById(id)
  if (target && target !== container && container.contains(target)) return target
  // Another ScrollView can use the same ID. Only scan descendants on a lookup miss.
  const local = Array.from(container.querySelectorAll<HTMLElement>('[id]')).find(node => node.id === id)
  return local ?? (localOnly ? undefined : target)
}

/** Allow replacement nodes in the original ScrollView, even if the ID is reused elsewhere. */
function captureScrollAnchorScope (container: HTMLElement, target: HTMLElement | null | undefined, native: boolean) {
  const owner = (node: HTMLElement) => node.parentElement?.closest('taro-scroll-view-core, .taro-scroll')
  // A target missing at dispatch time may only appear in the requesting view.
  const originalOwner = target ? owner(target) : container
  const local = !target || container.contains(target)
  // Native scrollIntoView can scroll ordinary overflow boxes between the target
  // and its owner. A delayed lookup must not pick up another box's copy of the ID.
  const scrollParents = (node: HTMLElement) => {
    const parents: HTMLElement[] = []
    for (let p = node.parentElement; p && p !== container && p.nodeType === 1; p = p.parentElement) {
      const css = container.ownerDocument.defaultView?.getComputedStyle(p)
      if (css && [css.overflow, css.overflowX, css.overflowY].some(value => /auto|scroll|hidden|overlay/.test(value))) parents.push(p)
    }
    return parents
  }
  const original = native && target ? scrollParents(target) : undefined
  return (node: HTMLElement) => {
    if (container.contains(node) !== local || owner(node) !== originalOwner) return false
    if (!original) return true
    const current = scrollParents(node)
    return current.length === original.length && current.every((p, i) => p === original[i])
  }
}

/** One destination per axis and one layout retry per scrollport. */
export class ScrollController {
  private el: HTMLElement
  private options: () => ScrollOptions
  private motions: Partial<Record<Axis, Motion>> = {}
  private readonly userAxes = new Set<Axis>()
  private pending?: PendingAnchor
  private timer?: ReturnType<typeof setInterval>
  private nativeSmooth?: 'scrollIntoView' | 'scrollTo'
  private onScrollEnd = () => { this.nativeSmooth = undefined }

  constructor (el: HTMLElement, options: () => ScrollOptions) {
    this.el = el
    this.options = options
    el.addEventListener('scrollend', this.onScrollEnd)
  }

  get deferred () {
    return this.pending?.recheck ? undefined : this.pending?.axes
  }

  capture (id: string) {
    const find = () => findScrollAnchor(this.el, id, this.options().offset != null)
    const matches = captureScrollAnchorScope(this.el, find(), this.options().offset == null)
    return () => {
      const target = find()
      return target && matches(target) ? target : undefined
    }
  }

  needsNativeDestination (axis: Axis) {
    return !!this.nativeSmooth && !this.motions[axis]
  }

  private stop (axis: Axis) {
    const motion = this.motions[axis]
    if (motion?.timer !== undefined) clearTimeout(motion.timer)
    if (motion?.frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(motion.frame)
    delete this.motions[axis]
  }

  // Inspect the final axes after rendering. During a swap both may briefly be off.
  setAxis (axis: Axis, enabled: boolean) {
    if (!enabled) this.stop(axis)
    if (this.pending) this.pending.axes[axis] = enabled
  }

  private queueAnchor (pending: PendingAnchor) {
    this.pending = pending
    for (const event of inputEvents) this.el.addEventListener(event, this.onInput, { passive: true })
    return pending
  }

  private clearPending () {
    if (!this.pending) return
    for (const event of inputEvents) this.el.removeEventListener(event, this.onInput)
    this.pending = undefined
  }

  private onInput = () => {
    // Keep interrupted axes across toggles until a coordinate or new anchor takes over.
    for (const axis of axes) {
      if (this.pending?.axes[axis]) this.userAxes.add(axis)
    }
    this.clearPending()
    this.syncRetry()
  }

  cancelAnchor () {
    this.clearPending()
    this.userAxes.clear()
    // Single-axis offsets use the browser's scrollTo animation.
    if (this.nativeSmooth === 'scrollTo' && this.el.isConnected) {
      stopNativeScrollAnchor(this.el)
      this.nativeSmooth = undefined
    }
    for (const axis of axes) {
      if (this.motions[axis]?.anchor) this.stop(axis)
    }
    this.syncRetry()
  }

  disconnect () {
    this.el.removeEventListener('scrollend', this.onScrollEnd)
    for (const axis of axes) this.stop(axis)
    this.cancelAnchor()
    this.nativeSmooth = undefined
  }

  private retryAnchor () {
    if (!this.pending) return
    const { find, axes, recheck, wasHidden } = this.pending
    const target = find()
    // Restoring layout can move the viewport via browser scroll anchoring.
    // Keep listening for input and remeasure only axes still owned by the anchor.
    if (target && hiddenAnchor(this.el, target)) {
      this.pending.wasHidden = true
      return
    }
    this.clearPending()
    if (target) {
      const changed = typeof recheck === 'function' && !wasHidden ? recheck(target, axes) : axes
      if (changed.top || changed.left) return this.align(find, { axes: changed })
    }
    this.syncRetry()
  }

  private syncRetry () {
    if (this.pending && !this.pending.axes.top && !this.pending.axes.left) this.clearPending()
    if (this.pending || axes.some(axis => this.motions[axis]?.paused)) {
      this.timer ??= setInterval(() => {
        if (!this.el.isConnected) return this.disconnect()
        this.resume()
        this.retryAnchor()
      }, 500)
    } else if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  resume () {
    for (const axis of axes) {
      const motion = this.motions[axis]
      if (motion?.paused && this.el.getClientRects?.().length !== 0) this.run(axis, motion)
    }
    this.syncRetry()
  }

  write (coordinates: ScrollCoordinates, controlled = false) {
    const { scrollX, scrollY } = this.options()
    for (const axis of axes) {
      const command = coordinates[axis]
      if (!command || !(axis === 'top' ? scrollY : scrollX)) continue
      const valid = Number.isFinite(command.value)
      if (valid) this.userAxes.delete(axis)
      const key = property[axis]
      const current = this.motions[axis]
      // Claim the axis even if the same animation can continue. A visible
      // native mount needs no further layout check after a new command.
      if (this.pending?.recheck === 'native') this.clearPending()
      if (this.pending && (this.pending.recheck || valid)) this.pending.axes[axis] = false
      const reuse = controlled && current && current.command.value === command.value
      if (reuse) current.anchor = undefined
      else this.stop(axis)
      this.syncRetry()
      if (reuse || !valid) continue
      // A visible subpixel difference can be rounding. Equal writes still have
      // to interrupt a native smooth scroll before its first frame.
      const close = controlled && Math.abs(this.el[key] - command.value) < 0.5 && this.el.getClientRects().length
      if (close && !this.nativeSmooth) continue
      const motion: Motion = { command }
      this.motions[axis] = motion
      if (controlled && !close) motion.timer = setTimeout(() => this.run(axis, motion), 10)
      else this.run(axis, motion)
    }
  }

  private run (axis: Axis, motion: Motion) {
    const key = property[axis]
    const { value, animated = this.options().animated, duration = 500 } = motion.command
    const from = this.el[key]
    const start = Date.now()
    const animate = animated && from !== value && Number.isFinite(from) && Number.isFinite(duration) && duration > 0
    motion.paused = false
    const step = () => {
      if (this.motions[axis] !== motion || !this.el.isConnected) return
      if (this.el.getClientRects?.().length === 0) {
        // A coordinate keeps its destination. An anchor has to be measured again.
        if (motion.anchor) {
          if (this.pending?.recheck) this.clearPending()
          const pending = this.pending ?? this.queueAnchor({ find: motion.anchor, axes: { top: false, left: false } })
          pending.axes[axis] = true
          delete this.motions[axis]
        } else {
          motion.paused = true
        }
        this.syncRetry()
        return
      }
      const elapsed = Date.now() - start
      if (animate && elapsed < duration) {
        this.el[key] = from + (value - from) * elapsed / duration
        motion.frame = requestAnimationFrame(step)
        return
      }
      this.el[key] = value
      // A compositor frame can still arrive after the first write.
      if (this.nativeSmooth && motion.frame === undefined) {
        motion.frame = requestAnimationFrame(step)
        return
      }
      this.nativeSmooth = undefined
      delete this.motions[axis]
    }
    step()
  }

  private anchorAxes (requested: Axes, coordinates: ScrollCoordinates) {
    if (!this.userAxes.size) return requested
    for (const axis of axes) {
      if (coordinates[axis]) this.userAxes.delete(axis)
    }
    return {
      top: requested.top && !this.userAxes.has('top'),
      left: requested.left && !this.userAxes.has('left'),
    }
  }

  private takeMountRecheck (find: Anchor, target?: HTMLElement) {
    const pending = this.pending
    this.clearPending()
    // Stencil captures a fresh lookup when another axis is enabled.
    if (typeof pending?.recheck === 'function' && (pending.find === find || pending.find() === target)) return pending
  }

  align (find: Anchor, update: AnchorUpdate = {}) {
    const { scrollX, scrollY, animated, alignment, offset } = this.options()
    const { coordinates = {}, fallback, initial } = update
    const requested = this.anchorAxes(update.axes ?? { left: scrollX, top: scrollY }, coordinates)
    const target = find()
    const mount = this.takeMountRecheck(find, target)
    // Only local targets can be aligned on one axis without interrupting the other.
    const partial = (scrollX && !requested.left) || (scrollY && !requested.top)
    if (!target || (partial && !this.el.contains(target))) {
      this.syncRetry()
      return false
    }
    const hidden = hiddenAnchor(this.el, target)
    const wasSmooth = this.nativeSmooth
    const native = offset == null && !partial
    if (hidden && wasSmooth) {
      stopNativeScrollAnchor(this.el)
      this.nativeSmooth = undefined
    }
    if (native && (!hidden || initial)) {
      // A hidden native target cannot replace a pending coordinate.
      if (!hidden) for (const axis of axes) this.stop(axis)
      this.nativeSmooth = animated && !hidden ? 'scrollIntoView' : undefined
      target.scrollIntoView({
        behavior: animated ? 'smooth' : 'auto',
        block: scrollY ? (alignment || 'center') : 'nearest',
        inline: scrollX ? (alignment || 'start') : 'nearest',
      })
      this.write(coordinates)
    }
    if (hidden || (native && initial)) {
      this.write({ ...fallback, ...coordinates })
      this.queueAnchor({
        find,
        recheck: hidden ? mount?.recheck : 'native',
        wasHidden: hidden,
        axes: {
          top: (requested.top || !!mount?.axes.top) && !coordinates.top,
          left: (requested.left || !!mount?.axes.left) && !coordinates.left,
        },
      })
    } else if (!native) {
      const deferred = this.alignOffset(target, find, requested, coordinates)
      if (deferred) {
        if (wasSmooth) stopNativeScrollAnchor(this.el)
        // Keep earlier coordinates as fallbacks until their axes can be measured.
        if (fallback) this.write({ top: deferred.top ? fallback.top : undefined, left: deferred.left ? fallback.left : undefined })
        this.queueAnchor({ find, axes: deferred })
      } else if (mount || (initial && (requested.top || requested.left))) {
        const pending = this.queueAnchor(mount ?? { find, axes: requested, recheck: captureLayout(this.el, target, animated) })
        for (const axis of axes) {
          if (coordinates[axis]) pending.axes[axis] = false
        }
      }
    }
    this.syncRetry()
    return true
  }

  private alignOffset (target: HTMLElement, find: Anchor, requested: Axes, coordinates: ScrollCoordinates) {
    const { animated, offset, alignment, scrollX, scrollY } = this.options()
    const smooth = animated || coordinates.top?.animated || coordinates.left?.animated
    let custom = false
    const deferred = scrollIntoViewWithOffset(this.el, target, {
      top: requested.top ? coordinates.top?.value : this.el.scrollTop,
      left: requested.left ? coordinates.left?.value : this.el.scrollLeft,
      offset: offset != null && Number.isFinite(offset) ? offset : 0,
      scrollX: requested.left || (scrollX && !!smooth),
      scrollY: requested.top || (scrollY && !!smooth),
      alignment,
      behavior: smooth ? 'smooth' : 'auto',
      animateAxes: (left, top) => {
        custom = true
        this.nativeSmooth = undefined
        const values = { left, top }
        for (const axis of axes) {
          const value = values[axis]
          if (!requested[axis] || value === undefined) continue
          this.stop(axis)
          const motion = { command: coordinates[axis] ?? { value }, anchor: coordinates[axis] ? undefined : find }
          this.motions[axis] = motion
          this.run(axis, motion)
        }
      },
    })
    if (!custom) {
      for (const axis of axes) {
        if (requested[axis] && !deferred?.[axis]) this.stop(axis)
      }
      this.nativeSmooth = smooth && !deferred ? 'scrollTo' : undefined
    }
    return deferred
  }
}
