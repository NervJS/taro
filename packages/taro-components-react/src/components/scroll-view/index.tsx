import './style/index.scss'

import { isFunction, scrollIntoViewWithOffset } from '@tarojs/shared'
import classNames from 'classnames'

import { ScrollElementContext } from '../../contexts/ScrollElementContext'
import { createForwardRefComponent, throttle } from '../../utils'
import { useEffect, useRef, useState } from '../../utils/hooks'

import type React from 'react'

function easeOutScroll (from = 0, to = 0, callback, isCurrent: () => boolean) {
  if (from === to || typeof from !== 'number') {
    return
  }
  const change = to - from
  const dur = 500
  const sTime = +new Date()
  function linear (t, b, c, d) {
    return (c * t) / d + b
  }
  const isLarger = to >= from

  function step () {
    if (!isCurrent()) return
    from = linear(+new Date() - sTime, from, change, dur)
    if ((isLarger && from >= to) || (!isLarger && to >= from)) {
      callback(to)
      return
    }
    callback(from)
    requestAnimationFrame(step)
  }
  step()
}

/** 未开启的滚动轴使用 nearest 避免原生 scrollIntoView 沿该轴滚动整页 */
function scrollIntoView (
  id = '',
  animated = true,
  scrollX = false,
  scrollY = false,
  scrollIntoViewAlignment?: ScrollLogicalPosition,
  container?: HTMLElement | null,
  offset?: number
) {
  if (container && offset !== undefined) {
    const target = Array.from(container.querySelectorAll<HTMLElement>('[id]')).find(node => node.id === id)
    if (target) {
      scrollIntoViewWithOffset(container, target, {
        offset: Number.isFinite(offset) ? offset : 0,
        scrollX,
        scrollY,
        alignment: scrollIntoViewAlignment,
        behavior: animated ? 'smooth' : 'auto',
      })
    }
    return
  }
  document.querySelector(`#${id}`)?.scrollIntoView({
    behavior: animated ? 'smooth' : 'auto',
    block: scrollY ? (scrollIntoViewAlignment || 'center') : 'nearest',
    inline: scrollX ? (scrollIntoViewAlignment || 'start') : 'nearest'
  })
}

function scrollVertical (container, scrollTop, top, isAnimation, isCurrent: () => boolean) {
  if (isAnimation) {
    easeOutScroll(scrollTop.current, top, pos => {
      if (container.current) container.current.scrollTop = pos
    }, isCurrent)
  } else {
    if (container.current) container.current.scrollTop = top
  }
  scrollTop.current = top
}

function scrollHorizontal (container, scrollLeft, left, isAnimation, isCurrent: () => boolean) {
  if (isAnimation) {
    easeOutScroll(scrollLeft.current, left, pos => {
      if (container.current) container.current.scrollLeft = pos
    }, isCurrent)
  } else {
    if (container.current) container.current.scrollLeft = left
  }
  scrollLeft.current = left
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

interface AppliedAnchor {
  key: string
  top?: number
  left?: number
}

/** H5 等环境下 scrollTop 为整数，与带亚像素的受控值比较时允许该误差，避免反复 set scrollTop 与 scrollIntoView 打架 */
const CONTROLLED_SCROLL_EPSILON = 0.5

function ScrollView (props: IProps) {
  const _scrollTop = useRef<any>(null)
  const _scrollLeft = useRef<any>(null)
  const container = useRef<any>(null)
  const scrollEndTimerRef = useRef<NodeJS.Timeout | null>(null)
  const isScrollingRef = useRef<boolean>(false)
  const isInitializedRef = useRef<boolean>(false)
  const lastAppliedAnchorRef = useRef<AppliedAnchor | null>(null)
  const pendingHiddenAnchorRef = useRef<{
    key: string
    timer: ReturnType<typeof setTimeout>
    retry: VoidFunction
  } | null>(null)
  const controlledScrollVersionRef = useRef(0)
  const [containerHeight, setContainerHeight] = useState(0)
  const onTouchMove = (e) => {
    if (props.stopTouchMovePropagation !== false) {
      e.stopPropagation()
    }
  }

  const applyControlledScrollTopLeft = (p: IProps, previous?: AppliedAnchor) => {
    const isAnimation = !!p.scrollWithAnimation
    const eps = CONTROLLED_SCROLL_EPSILON
    const version = controlledScrollVersionRef.current
    const isCurrent = () => controlledScrollVersionRef.current === version
    if (p.scrollY && typeof p.scrollTop === 'number' && p.scrollTop !== previous?.top &&
        (_scrollTop.current === null || Math.abs(p.scrollTop - _scrollTop.current) >= eps)) {
      setTimeout(() => {
        if (isCurrent()) scrollVertical(container, _scrollTop, p.scrollTop, isAnimation, isCurrent)
      }, 10)
    }
    if (p.scrollX && typeof p.scrollLeft === 'number' && p.scrollLeft !== previous?.left &&
        (_scrollLeft.current === null || Math.abs(p.scrollLeft - _scrollLeft.current) >= eps)) {
      setTimeout(() => {
        if (isCurrent()) scrollHorizontal(container, _scrollLeft, p.scrollLeft, isAnimation, isCurrent)
      }, 10)
    }
  }

  const cancelHiddenAnchor = () => {
    const pending = pendingHiddenAnchorRef.current
    if (pending) clearTimeout(pending.timer)
    pendingHiddenAnchorRef.current = null
  }
  useEffect(() => () => {
    cancelHiddenAnchor()
    // StrictMode replays mount effects with the same refs after clearing the initial retry.
    isInitializedRef.current = false
    lastAppliedAnchorRef.current = null
  }, [])

  useEffect(() => {
    const root = container.current as HTMLElement | null
    if (!root) return
    const initial = !isInitializedRef.current
    isInitializedRef.current = true
    const id = props.scrollIntoView
    const findTarget = () => typeof id === 'string' && id
      ? (props.scrollIntoViewOffset !== undefined
        ? Array.from(root.querySelectorAll<HTMLElement>('[id]')).find(node => node.id === id)
        : document.querySelector(`#${id}`))
      : null
    const target = findTarget()
    if (!target) {
      cancelHiddenAnchor()
      lastAppliedAnchorRef.current = null
      applyControlledScrollTopLeft(props)
      return
    }

    const offset = props.scrollIntoViewOffset
    // Without an offset, only a new anchor ID should interrupt controlled scrolling.
    const key = offset === undefined ? JSON.stringify([id]) : JSON.stringify([
      id, offset, props.scrollIntoViewAlignment, props.scrollX, props.scrollY,
    ])
    if (pendingHiddenAnchorRef.current?.key !== key) cancelHiddenAnchor()
    // An anchor can move both axes without changing either controlled prop.
    const anchor = {
      key,
      top: props.scrollY ? props.scrollTop : undefined,
      left: props.scrollX ? props.scrollLeft : undefined,
    }
    const previous = lastAppliedAnchorRef.current
    if (previous?.key === key) {
      lastAppliedAnchorRef.current = anchor
      applyControlledScrollTopLeft(props, previous)
      return
    }

    const applyAnchor = (remember = true) => {
      // Invalidate earlier controlled timers and any animation frames they started.
      controlledScrollVersionRef.current++
      scrollIntoView(
        id, props.scrollWithAnimation, !!props.scrollX, !!props.scrollY,
        props.scrollIntoViewAlignment, root, offset
      )
      // A stationary anchor emits no scroll event to replace a cancelled animation's target.
      _scrollTop.current = root.scrollTop
      _scrollLeft.current = root.scrollLeft
      if (remember) lastAppliedAnchorRef.current = anchor
    }
    if (target.getClientRects().length === 0) {
      // Keep the retry across coordinate-only updates and StrictMode effect replay.
      const retry = () => {
        const currentTarget = findTarget()
        if (currentTarget?.isConnected && currentTarget.getClientRects().length > 0) applyAnchor()
      }
      if (pendingHiddenAnchorRef.current) {
        pendingHiddenAnchorRef.current.retry = retry
        applyControlledScrollTopLeft(props)
      } else {
        if (initial && offset === undefined) applyAnchor(false)
        const timer = setTimeout(() => {
          const pending = pendingHiddenAnchorRef.current
          pendingHiddenAnchorRef.current = null
          pending?.retry()
        }, 500)
        pendingHiddenAnchorRef.current = { key, timer, retry }
      }
      return
    }
    cancelHiddenAnchor()
    if (!initial || offset === undefined) applyAnchor()
    if (initial) {
      // The native anchor may be inside an ancestor that becomes visible after mount.
      const timer = setTimeout(() => applyAnchor(), 500)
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
    _scrollLeft.current = scrollLeft
    _scrollTop.current = scrollTop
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
      controlledScrollVersionRef.current++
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
