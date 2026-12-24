import './style/index.scss'

import { isFunction, scrollIntoViewWithOffset } from '@tarojs/shared'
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
  const pendingHiddenAnchorRef = useRef<{
    key: string
    timer: ReturnType<typeof setTimeout>
    retry: VoidFunction
  } | null>(null)
  const pendingScrollRef = useRef<Partial<Record<ScrollAxis, PendingScroll>>>({})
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

  const scheduleScroll = (axis: ScrollAxis, target: number | undefined, animated: boolean, delay = 10) => {
    if (pendingScrollRef.current[axis]?.target === target) return
    // A return to the current position must still cancel the previous timer or animation.
    cancelScroll(axis)
    const root = container.current as HTMLElement
    if (typeof target !== 'number' || !Number.isFinite(target)) return
    const atTarget = Math.abs(target - root[axis]) < CONTROLLED_SCROLL_EPSILON && root.getClientRects().length > 0
    if (atTarget && !nativeSmoothScrollRef.current) return

    const pending: PendingScroll = { target }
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
    } else if (delay) {
      pending.timer = setTimeout(step, delay)
    } else {
      step()
    }
  }

  const applyControlledScrollTopLeft = (p: IProps, previous?: ScrollAnchor) => {
    const top = p.scrollY ? p.scrollTop : undefined
    const left = p.scrollX ? p.scrollLeft : undefined
    if (!previous || top !== previous.top) scheduleScroll('scrollTop', top, p.scrollWithAnimation)
    if (!previous || left !== previous.left) scheduleScroll('scrollLeft', left, p.scrollWithAnimation)
  }

  const cancelHiddenAnchor = () => {
    const pending = pendingHiddenAnchorRef.current
    if (pending) clearTimeout(pending.timer)
    pendingHiddenAnchorRef.current = null
  }
  useEffect(() => {
    const root = container.current as HTMLElement | null
    const onNativeScrollEnd = () => { nativeSmoothScrollRef.current = false }
    root?.addEventListener('scrollend', onNativeScrollEnd)
    return () => {
      root?.removeEventListener('scrollend', onNativeScrollEnd)
      cancelHiddenAnchor()
      // StrictMode replays mount effects with the same refs after clearing the initial retry.
      isInitializedRef.current = false
      lastAnchorRef.current = null
      nativeSmoothScrollRef.current = false
    }
  }, [])

  useEffect(() => {
    const root = container.current as HTMLElement | null
    if (!root) return
    if (!props.scrollY) cancelScroll('scrollTop')
    if (!props.scrollX) cancelScroll('scrollLeft')
    const initial = !isInitializedRef.current
    isInitializedRef.current = true
    const id = props.scrollIntoView
    const findTarget = () => typeof id === 'string' && id
      ? (props.scrollIntoViewOffset !== undefined
        ? Array.from(root.querySelectorAll<HTMLElement>('[id]')).find(node => node.id === id)
        : document.querySelector<HTMLElement>(`#${id}`))
      : null
    const target = findTarget()
    if (!target) {
      cancelHiddenAnchor()
      lastAnchorRef.current = null
      applyControlledScrollTopLeft(props)
      return
    }

    const offset = props.scrollIntoViewOffset
    // Without an offset, only a new anchor ID should interrupt controlled scrolling.
    const key = offset === undefined ? JSON.stringify([id]) : JSON.stringify([id, offset, props.scrollIntoViewAlignment])
    if (pendingHiddenAnchorRef.current?.key !== key) cancelHiddenAnchor()
    // An anchor can move both axes without changing either controlled prop.
    const anchor = {
      key,
      scrollX: !!props.scrollX,
      scrollY: !!props.scrollY,
      top: props.scrollY ? props.scrollTop : undefined,
      left: props.scrollX ? props.scrollLeft : undefined,
    }
    const previous = lastAnchorRef.current
    const axes = { top: anchor.scrollY, left: anchor.scrollX }
    if (previous?.key === key) {
      // Controlled axes need not wait for the anchor to become visible.
      applyControlledScrollTopLeft(props, previous)
      // Adding a second axis interrupts the first axis's native smooth scroll.
      // Carry its destination into the two-axis animation unless a coordinate took over.
      const resumeNative = offset !== undefined && nativeSmoothScrollRef.current &&
        anchor.scrollX && anchor.scrollY && (!previous.scrollX || !previous.scrollY)
      const needsAnchor = (coord: 'top' | 'left', wasEnabled: boolean) => {
        if (!wasEnabled) return offset !== undefined
        if (anchor[coord] !== previous[coord] && Number.isFinite(anchor[coord])) return false
        if (previous.deferred?.[coord]) return true
        return resumeNative && !pendingScrollRef.current[coord === 'top' ? 'scrollTop' : 'scrollLeft']
      }
      axes.top = anchor.scrollY && needsAnchor('top', previous.scrollY)
      axes.left = anchor.scrollX && needsAnchor('left', previous.scrollX)
      if (!axes.top && !axes.left) {
        cancelHiddenAnchor()
        lastAnchorRef.current = anchor
        return
      }
    }

    const applyAnchor = (element: HTMLElement, remember = true) => {
      const { scrollX, scrollY, scrollIntoViewAlignment: alignment, scrollWithAnimation = true } = props
      if (axes.top) cancelScroll('scrollTop')
      if (axes.left) cancelScroll('scrollLeft')
      const behavior = scrollWithAnimation ? 'smooth' : 'auto'
      nativeSmoothScrollRef.current = scrollWithAnimation
      // Native scrollIntoView can also move an axis superseded by a newer coordinate.
      const partial = (scrollY && !axes.top) || (scrollX && !axes.left)
      if (offset !== undefined || (partial && root.contains(element))) {
        scrollIntoViewWithOffset(root, element, {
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
            if (axes.left) scheduleScroll('scrollLeft', left, true, 0)
            if (axes.top) scheduleScroll('scrollTop', top, true, 0)
          },
        })
      } else {
        // 未开启的滚动轴使用 nearest 避免原生 scrollIntoView 沿该轴滚动整页
        element.scrollIntoView({
          behavior,
          block: scrollY ? (alignment || 'center') : 'nearest',
          inline: scrollX ? (alignment || 'start') : 'nearest'
        })
      }
      if (remember) lastAnchorRef.current = anchor
    }
    const retry = () => {
      const currentTarget = findTarget()
      if (currentTarget?.isConnected && currentTarget.getClientRects().length > 0) applyAnchor(currentTarget)
    }
    if (target.getClientRects().length === 0) {
      // Only a scrollport mounted without layout retains the legacy initial retry.
      // Otherwise a later coordinate can supersede a queued anchor on either axis.
      const pending = pendingHiddenAnchorRef.current
      if (pending && previous?.key !== key) {
        applyControlledScrollTopLeft(props)
      } else if (!initial || root.getClientRects().length > 0) {
        lastAnchorRef.current = { ...anchor, deferred: axes }
      }
      if (pending) {
        pending.retry = retry
      } else {
        if (initial && offset === undefined) applyAnchor(target, false)
        const timer = setTimeout(() => {
          const latest = pendingHiddenAnchorRef.current
          pendingHiddenAnchorRef.current = null
          latest?.retry()
        }, LAYOUT_RETRY_DELAY)
        pendingHiddenAnchorRef.current = { key, timer, retry }
      }
      return
    }
    cancelHiddenAnchor()
    if (!initial || offset === undefined) applyAnchor(target)
    else lastAnchorRef.current = { ...anchor, deferred: axes }
    if (initial) {
      // The native anchor may be inside an ancestor that becomes visible after mount.
      const timer = setTimeout(retry, LAYOUT_RETRY_DELAY)
      return () => clearTimeout(timer)
    }
  }, [
    props.scrollTop,
    props.scrollLeft,
    props.scrollIntoView,
    props.scrollIntoViewAlignment,
    props.scrollIntoViewOffset,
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
