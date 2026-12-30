import './style/index.scss'

import { isFunction, ScrollController } from '@tarojs/shared'
import classNames from 'classnames'

import { ScrollElementContext } from '../../contexts/ScrollElementContext'
import { createForwardRefComponent, throttle } from '../../utils'
import { useEffect, useRef, useState } from '../../utils/hooks'

import type React from 'react'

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

interface ScrollState {
  id: string
  offset?: number
  alignment?: ScrollLogicalPosition
  scrollX: boolean
  scrollY: boolean
  top?: number
  left?: number
  anchor?: ReturnType<ScrollController['capture']>
}

function ScrollView (props: IProps) {
  const container = useRef<any>(null)
  const scrollEndTimerRef = useRef<NodeJS.Timeout | null>(null)
  const isScrollingRef = useRef<boolean>(false)
  const controller = useRef<ScrollController | null>(null)
  const lastScroll = useRef<ScrollState | null>(null)
  const animated = useRef(true)
  const offset = props.scrollIntoViewOffset ?? undefined
  const [containerHeight, setContainerHeight] = useState(0)
  const onTouchMove = (e) => {
    if (props.stopTouchMovePropagation !== false) {
      e.stopPropagation()
    }
  }

  // A pending retry reads the latest preference without replaying a completed anchor.
  useEffect(() => {
    animated.current = props.scrollWithAnimation ?? true
  }, [props.scrollWithAnimation])

  useEffect(() => {
    const root = container.current as HTMLElement
    const scroll = new ScrollController(root, () => ({ ...lastScroll.current!, animated: animated.current }))
    controller.current = scroll
    return () => {
      scroll.disconnect()
      controller.current = null
      lastScroll.current = null
    }
  }, [])

  useEffect(() => {
    const scroll = controller.current!
    const previous = lastScroll.current
    const id = typeof props.scrollIntoView === 'string' ? props.scrollIntoView : ''
    const { scrollX, scrollY, scrollIntoViewAlignment: alignment } = props
    const hidden = !previous && id && !container.current.getClientRects().length
    // A hidden mount reports zero before it has a measurable scroll position.
    const next: ScrollState = {
      id,
      offset,
      alignment,
      scrollX: !!scrollX,
      scrollY: !!scrollY,
      top: props.scrollTop ?? (hidden && scrollY ? 0 : undefined),
      left: props.scrollLeft ?? (hidden && scrollX ? 0 : undefined),
    }
    lastScroll.current = next
    // Without an offset, only a new ID interrupts controlled scrolling.
    const same = previous && previous.id === id && previous.offset === offset &&
      (offset === undefined || previous.alignment === alignment) ? previous.anchor : undefined
    if (!same) scroll.cancelAnchor()
    const requested = { top: !!scrollY, left: !!scrollX }
    const write = (axis: 'top' | 'left') => {
      const value = props[axis === 'top' ? 'scrollTop' : 'scrollLeft']
      scroll.write({ [axis]: { value, animated: !!props.scrollWithAnimation } }, true)
    }

    for (const axis of ['top', 'left'] as const) {
      if (!requested[axis]) {
        scroll.setAxis(axis, false)
        continue
      }
      if (!same || !previous) continue
      const wasEnabled = axis === 'top' ? previous.scrollY : previous.scrollX
      // A changed coordinate wins even when enabling its axis in the same render.
      if (next[axis] !== previous[axis] || (!wasEnabled && offset === undefined)) {
        write(axis)
        if (Number.isFinite(next[axis])) {
          requested[axis] = false
          continue
        }
      }
      // Carry the native destination into a two-axis animation on re-enable.
      const resume = offset !== undefined && scrollX && scrollY &&
        (!previous.scrollX || !previous.scrollY) && scroll.needsNativeDestination(axis)
      requested[axis] = wasEnabled ? !!scroll.deferred?.[axis] || resume : offset !== undefined
    }
    if (same) {
      // Never switch scopes when a pending target moves to another view.
      next.anchor = same
      if (requested.top || requested.left) scroll.align(same, { axes: requested })
      else scroll.resume()
    } else if (id) {
      const find = scroll.capture(id)
      if (scroll.align(find, { initial: !previous, axes: requested })) next.anchor = find
    }
    if (!next.anchor) {
      if (scrollY) write('top')
      if (scrollX) write('left')
    }
  }, [
    props.scrollTop,
    props.scrollLeft,
    props.scrollIntoView,
    props.scrollIntoViewAlignment,
    offset,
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
        controller.current?.resume()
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
