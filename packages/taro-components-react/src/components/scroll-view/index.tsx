import './style/index.scss'

import { captureScrollAnchorScope, findScrollAnchor, isFunction, scrollIntoViewWithOffset, stopNativeScrollAnchor } from '@tarojs/shared'
import classNames from 'classnames'

import { ScrollElementContext } from '../../contexts/ScrollElementContext'
import { createForwardRefComponent, throttle } from '../../utils'
import { useEffect, useRef, useState } from '../../utils/hooks'

import type React from 'react'

const SCROLL_DURATION = 500
const LAYOUT_RETRY_DELAY = 500

type ScrollAxis = 'scrollTop' | 'scrollLeft'

interface PendingScroll {
  target: number
  anchorKey?: string
  timer?: ReturnType<typeof setTimeout>
  frame?: number
  resume?: VoidFunction
}

interface IProps extends React.HTMLAttributes<HTMLDivElement> {
  scrollX: boolean
  scrollY: boolean
  upperThreshold: number
  lowerThreshold: number
  scrollTop: number
  scrollLeft: number
  scrollIntoView?: string
  scrollIntoViewAlignment?: ScrollLogicalPosition
  scrollIntoViewOffset?: number
  scrollWithAnimation: boolean
  enableBackToTop?: boolean
  forwardedRef?: React.MutableRefObject<HTMLDivElement>
  onScrollToUpper: (e: React.SyntheticEvent<HTMLDivElement, Event>) => void
  onScrollToLower: (e: React.SyntheticEvent<HTMLDivElement, Event>) => void
  onScroll: (e: React.SyntheticEvent<HTMLDivElement, Event>) => void
  onScrollStart?: (e: React.SyntheticEvent<HTMLDivElement, Event>) => void
  onScrollEnd?: (e: React.SyntheticEvent<HTMLDivElement, Event>) => void
  onTouchMove: (e: React.SyntheticEvent<HTMLDivElement, Event>) => void
  onTouchStart?: (e: React.SyntheticEvent<HTMLDivElement, Event>) => void
  onTouchEnd?: (e: React.SyntheticEvent<HTMLDivElement, Event>) => void
  stopTouchMovePropagation?: boolean
  showScrollbar?: boolean // 新增参数，默认true
  enhanced?: boolean // 新增参数，默认false
  /** 嵌套滚动：内容在滚动容器中的起始偏移（固定头部等场景） */
  startOffset?: number
}

interface ScrollAnchor {
  key: string
  scrollX: boolean
  scrollY: boolean
  top?: number
  left?: number
  deferred?: { top: boolean, left: boolean }
}

/** H5 等环境下 scrollTop 为整数，与带亚像素的受控值比较时允许该误差，避免反复 set scrollTop 与 scrollIntoView 打架 */
const CONTROLLED_SCROLL_EPSILON = 0.5

function ScrollView (props: IProps) {
  const container = useRef<any>(null)
  const scrollEndTimerRef = useRef<NodeJS.Timeout | null>(null)
  const isScrollingRef = useRef<boolean>(false)
  const isInitializedRef = useRef<boolean>(false)
  const lastAnchorRef = useRef<ScrollAnchor | null>(null)
  const nativeSmoothScrollRef = useRef(false)
  const anchorRetryRef = useRef<{
    key: string
    timer: ReturnType<typeof setInterval>
    matchesScope: ReturnType<typeof captureScrollAnchorScope>
    retry: VoidFunction
  } | null>(null)
  const pendingScrollRef = useRef<Partial<Record<ScrollAxis, PendingScroll>>>({})
  const offset = props.scrollIntoViewOffset ?? undefined
  const [containerHeight, setContainerHeight] = useState(0)
  const onTouchMove = (e) => {
    if (props.stopTouchMovePropagation !== false) {
      e.stopPropagation()
    }
  }

  const cancelScroll = (axis: ScrollAxis) => {
    const pending = pendingScrollRef.current[axis]
    if (pending?.timer !== undefined) clearTimeout(pending.timer)
    if (pending?.frame !== undefined) cancelAnimationFrame(pending.frame)
    delete pendingScrollRef.current[axis]
  }

  const scheduleScroll = (axis: ScrollAxis, target: number | undefined, animated: boolean, anchorKey?: string) => {
    const current = pendingScrollRef.current[axis]
    if (current && current.target === target) {
      // A controlled write can take ownership without restarting the animation.
      current.anchorKey = anchorKey
      return
    }
    // A return to the current position must still cancel the previous timer or animation.
    cancelScroll(axis)
    const root = container.current as HTMLElement
    if (typeof target !== 'number' || !Number.isFinite(target)) return
    const atTarget = Math.abs(target - root[axis]) < CONTROLLED_SCROLL_EPSILON && root.getClientRects().length > 0
    if (atTarget && !nativeSmoothScrollRef.current) return

    const pending: PendingScroll = { target, anchorKey }
    pendingScrollRef.current[axis] = pending
    let animation: { from: number, start: number } | undefined
    const step = () => {
      if (pendingScrollRef.current[axis] !== pending) return
      // A hidden scrollport ignores writes. Stop the frame chain and resume
      // from the actual position once layout returns.
      if (!root.getClientRects().length) {
        animation = undefined
        if (!pending.resume || typeof ResizeObserver === 'undefined') {
          pending.timer = setTimeout(step, LAYOUT_RETRY_DELAY)
        }
        pending.resume = step
        return
      }
      if (pending.resume) {
        clearTimeout(pending.timer)
        pending.resume = undefined
      }
      nativeSmoothScrollRef.current = false
      if (animated && !atTarget) {
        const now = Date.now()
        animation ??= { from: root[axis], start: now }
        const elapsed = now - animation.start
        if (animation.from !== target && elapsed < SCROLL_DURATION) {
          root[axis] = animation.from + (target - animation.from) * elapsed / SCROLL_DURATION
          pending.frame = requestAnimationFrame(step)
          return
        }
      }
      root[axis] = target
      delete pendingScrollRef.current[axis]
    }
    if (atTarget) {
      // Abort native smooth scrolling and correct any final compositor frame.
      root[axis] = target
      pending.frame = requestAnimationFrame(step)
    } else if (anchorKey !== undefined) {
      step()
    } else {
      pending.timer = setTimeout(step, 10)
    }
  }

  const cancelAnchorRetry = () => {
    const pending = anchorRetryRef.current
    if (pending) clearInterval(pending.timer)
    anchorRetryRef.current = null
  }
  useEffect(() => {
    const root = container.current as HTMLElement | null
    const onNativeScrollEnd = () => { nativeSmoothScrollRef.current = false }
    root?.addEventListener('scrollend', onNativeScrollEnd)
    return () => {
      root?.removeEventListener('scrollend', onNativeScrollEnd)
      cancelAnchorRetry()
      // StrictMode replays mount effects with the same refs after clearing the initial retry.
      isInitializedRef.current = false
      lastAnchorRef.current = null
      nativeSmoothScrollRef.current = false
    }
  }, [])

  useEffect(() => {
    const root = container.current as HTMLElement | null
    if (!root) return
    const initial = !isInitializedRef.current
    isInitializedRef.current = true
    const id = typeof props.scrollIntoView === 'string' ? props.scrollIntoView : ''
    // Without an offset, only a new anchor ID should interrupt controlled scrolling.
    const key = offset === undefined ? JSON.stringify([id]) : JSON.stringify([id, offset, props.scrollIntoViewAlignment])
    // Retire old anchor frames before looking up a possibly hidden replacement.
    for (const axis of ['scrollTop', 'scrollLeft'] as const) {
      const enabled = axis === 'scrollTop' ? props.scrollY : props.scrollX
      const owner = pendingScrollRef.current[axis]?.anchorKey
      if (!enabled || (owner !== undefined && owner !== key)) cancelScroll(axis)
    }
    if (anchorRetryRef.current?.key !== key) cancelAnchorRetry()
    const pending = anchorRetryRef.current
    const previous = lastAnchorRef.current?.key === key ? lastAnchorRef.current : null

    // Preserve the initial anchor when an unmeasured scrollport reports its default zero.
    const mountedHidden = initial && !!id && !root.getClientRects().length
    // Keep raw coordinates even on disabled axes to distinguish a new write from a re-enable.
    const anchor = {
      key,
      scrollX: !!props.scrollX,
      scrollY: !!props.scrollY,
      top: props.scrollTop ?? (mountedHidden && props.scrollY ? 0 : undefined),
      left: props.scrollLeft ?? (mountedHidden && props.scrollX ? 0 : undefined),
    }
    // Remember the request without deferred axes. A later coordinate must not
    // start a fresh document lookup for a native anchor that left its scope.
    const finishAnchor = () => {
      cancelAnchorRetry()
      lastAnchorRef.current = anchor
    }
    const axes = { top: anchor.scrollY, left: anchor.scrollX }
    if (previous) {
      // Adding a second axis interrupts the first axis's native smooth scroll.
      // Carry its destination into the two-axis animation unless a coordinate took over.
      const resumeNative = offset !== undefined && nativeSmoothScrollRef.current &&
        anchor.scrollX && anchor.scrollY && (!previous.scrollX || !previous.scrollY)
      const needsAnchor = (coord: 'top' | 'left', wasEnabled: boolean) => {
        const axis = coord === 'top' ? 'scrollTop' : 'scrollLeft'
        const value = anchor[coord]
        // Decide once per axis. A new coordinate (including zero) wins over
        // alignment, even when the axis is enabled in the same render.
        if (value !== previous[coord] || (!wasEnabled && offset === undefined)) {
          scheduleScroll(axis, value, props.scrollWithAnimation)
          if (Number.isFinite(value)) return false
        }
        if (!wasEnabled) return offset !== undefined
        if (previous.deferred?.[coord]) return true
        return resumeNative && !pendingScrollRef.current[axis]
      }
      axes.top = anchor.scrollY && needsAnchor('top', previous.scrollY)
      axes.left = anchor.scrollX && needsAnchor('left', previous.scrollX)
      if (!axes.top && !axes.left) return finishAnchor()
    }

    const findTarget = () => findScrollAnchor(root, id, offset !== undefined)
    const target = findTarget()
    if (!target || (pending && !pending.matchesScope(target))) {
      if (previous) return finishAnchor()
      lastAnchorRef.current = null
      if (axes.top) scheduleScroll('scrollTop', props.scrollTop, props.scrollWithAnimation)
      if (axes.left) scheduleScroll('scrollLeft', props.scrollLeft, props.scrollWithAnimation)
      return
    }

    const applyAnchor = (element: HTMLElement) => {
      const { scrollX, scrollY, scrollIntoViewAlignment: alignment, scrollWithAnimation = true } = props
      if (axes.top) cancelScroll('scrollTop')
      if (axes.left) cancelScroll('scrollLeft')
      const behavior = scrollWithAnimation ? 'smooth' : 'auto'
      const wasNativeSmooth = nativeSmoothScrollRef.current
      nativeSmoothScrollRef.current = scrollWithAnimation
      // Native scrollIntoView can also move an axis superseded by a newer coordinate.
      const partial = (scrollY && !axes.top) || (scrollX && !axes.left)
      if (offset !== undefined || (partial && root.contains(element))) {
        const deferred = scrollIntoViewWithOffset(root, element, {
          // Keep two-axis animations independently cancellable, without restarting
          // an ongoing controlled animation when retrying the other axis.
          top: axes.top ? undefined : root.scrollTop,
          left: axes.left ? undefined : root.scrollLeft,
          offset: offset !== undefined && Number.isFinite(offset) ? offset : 0,
          scrollX: axes.left || (!!scrollX && scrollWithAnimation),
          scrollY: axes.top || (!!scrollY && scrollWithAnimation),
          alignment,
          behavior,
          animateAxes (left, top) {
            nativeSmoothScrollRef.current = false
            if (axes.left && left !== undefined) scheduleScroll('scrollLeft', left, true, key)
            if (axes.top && top !== undefined) scheduleScroll('scrollTop', top, true, key)
          },
        })
        if (deferred) {
          // An unmeasurable replacement may not have issued a scroll to interrupt the old one.
          if (wasNativeSmooth) stopNativeScrollAnchor(root)
          // Keep only unmeasurable axes in this retry's closure.
          nativeSmoothScrollRef.current = false
          Object.assign(axes, deferred)
          lastAnchorRef.current = { ...anchor, deferred: axes }
          return false
        }
      } else {
        // 未开启的滚动轴使用 nearest 避免原生 scrollIntoView 沿该轴滚动整页
        element.scrollIntoView({
          behavior,
          block: scrollY ? (alignment || 'center') : 'nearest',
          inline: scrollX ? (alignment || 'start') : 'nearest'
        })
      }
      lastAnchorRef.current = anchor
      return true
    }
    const hidden = !target.getClientRects().length
    if (hidden && nativeSmoothScrollRef.current) {
      stopNativeScrollAnchor(root)
      nativeSmoothScrollRef.current = false
    }
    if (!initial && !hidden && applyAnchor(target)) {
      cancelAnchorRetry()
      return
    }
    // Preserve the immediate native mount attempt and its delayed layout check.
    if (initial && offset === undefined) applyAnchor(target)
    if (hidden || offset !== undefined) lastAnchorRef.current = { ...anchor, deferred: axes }

    // Both initial alignment and a hidden anchor can outlive the first layout check.
    // Updating one axis replaces the callback without restarting the other's delay.
    const matchesScope = pending?.matchesScope ?? captureScrollAnchorScope(root, target)
    const retry = () => {
      const current = findTarget()
      if (!root.isConnected || !current?.isConnected || !matchesScope(current)) return finishAnchor()
      if (!current.getClientRects().length) return
      if (applyAnchor(current)) cancelAnchorRetry()
    }
    if (pending) {
      pending.retry = retry
    } else {
      const timer = setInterval(() => anchorRetryRef.current?.retry(), LAYOUT_RETRY_DELAY)
      anchorRetryRef.current = { key, timer, matchesScope, retry }
    }
  }, [
    props.scrollTop,
    props.scrollLeft,
    props.scrollIntoView,
    props.scrollIntoViewAlignment,
    offset,
    // Animation changes the next scroll, not the current position.
    props.scrollX,
    props.scrollY
  ])

  const {
    className,
    style = {},
    onScroll,
    onScrollToUpper,
    onScrollToLower,
    scrollX,
    scrollY,
    showScrollbar = true, // 默认显示滚动条
    enhanced = false // 默认不增强
  } = props
  let { upperThreshold = 50, lowerThreshold = 50 } = props
  const cls = classNames(
    'taro-scroll',
    {
      'taro-scroll-view__scroll-x': scrollX,
      'taro-scroll-view__scroll-y': scrollY,
      'taro-scroll--hidebar': enhanced === true && showScrollbar === false,
      'taro-scroll--enhanced': enhanced === true
    },
    className
  )
  upperThreshold = Number(upperThreshold)
  lowerThreshold = Number(lowerThreshold)
  const upperAndLower = e => {
    if (!container.current) return
    const { offsetWidth, offsetHeight, scrollLeft, scrollTop, scrollHeight, scrollWidth } = container.current
    if (
      onScrollToLower &&
      ((props.scrollY && offsetHeight + scrollTop + lowerThreshold >= scrollHeight) ||
        (props.scrollX && offsetWidth + scrollLeft + lowerThreshold >= scrollWidth))
    ) {
      onScrollToLower(e)
    }
    if (
      onScrollToUpper &&
      ((props.scrollY && scrollTop <= upperThreshold) || (props.scrollX && scrollLeft <= upperThreshold))
    ) {
      onScrollToUpper(e)
    }
  }
  const upperAndLowerThrottle = throttle(upperAndLower, 200)
  const _onScroll = e => {
    const { scrollLeft, scrollTop, scrollHeight, scrollWidth } = container.current
    Object.defineProperty(e, 'detail', {
      enumerable: true,
      writable: true,
      value: {
        scrollLeft,
        scrollTop,
        scrollHeight,
        scrollWidth
      }
    })

    // 处理滚动开始
    if (!isScrollingRef.current) {
      isScrollingRef.current = true
      if (props.onScrollStart) {
        props.onScrollStart(e)
      }
    }

    // 清除滚动结束定时器
    if (scrollEndTimerRef.current) {
      clearTimeout(scrollEndTimerRef.current)
      scrollEndTimerRef.current = null
    }

    // 设置滚动结束定时器（150ms 无滚动事件后触发）
    if (props.onScrollEnd) {
      scrollEndTimerRef.current = setTimeout(() => {
        if (isScrollingRef.current) {
          isScrollingRef.current = false
          props.onScrollEnd?.(e)
        }
        scrollEndTimerRef.current = null
      }, 150)
    }

    upperAndLowerThrottle(e)
    onScroll && onScroll(e)
  }
  const _onTouchMove = e => {
    isFunction(props.onTouchMove) ? props.onTouchMove(e) : onTouchMove(e)
  }
  const _onTouchStart = e => {
    if (isFunction(props.onTouchStart)) {
      props.onTouchStart(e)
    }
  }
  const _onTouchEnd = e => {
    if (isFunction(props.onTouchEnd)) {
      props.onTouchEnd(e)
    }
  }
  // 清理定时器
  useEffect(() => {
    return () => {
      cancelScroll('scrollTop')
      cancelScroll('scrollLeft')
      if (scrollEndTimerRef.current) {
        clearTimeout(scrollEndTimerRef.current)
        scrollEndTimerRef.current = null
      }
    }
  }, [])

  // ScrollElementContext：嵌套滚动时向子组件提供 scrollRef、containerHeight、startOffset
  useEffect(() => {
    const el = container.current
    if (!el) return
    const update = () => {
      if (container.current) {
        setContainerHeight(container.current.clientHeight)
        pendingScrollRef.current.scrollTop?.resume?.()
        pendingScrollRef.current.scrollLeft?.resume?.()
      }
    }
    update()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    if (ro) {
      ro.observe(el)
      return () => ro.disconnect()
    }
  }, [])

  const scrollElementContextValue = {
    scrollRef: container,
    containerHeight,
    startOffset: props.startOffset ?? 0,
  }

  return (
    <ScrollElementContext.Provider value={scrollElementContextValue}>
      <div
        id={props.id}
        ref={e => {
          if (e) {
            container.current = e
            if (props.forwardedRef) props.forwardedRef.current = e
          }
        }}
        style={style}
        className={cls}
        onScroll={_onScroll}
        onTouchMove={_onTouchMove}
        onTouchStart={_onTouchStart}
        onTouchEnd={_onTouchEnd}
      >
        {props.children}
      </div>
    </ScrollElementContext.Provider>
  )
}

export default createForwardRefComponent(ScrollView)
