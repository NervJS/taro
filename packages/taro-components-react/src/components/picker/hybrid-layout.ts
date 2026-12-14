import React from 'react'

/** Hybrid 页面 CSS 视口，不是设备屏幕的 px/pt 尺寸。 */
export interface HybridPickerViewport {
  windowWidth: number
  windowHeight: number
}

type Listener = (viewport: HybridPickerViewport | null) => void
type Bridge = {
  callNative: (
    plugin: string,
    method: string,
    params: Record<string, never>,
    callback: string
  ) => Promise<{ status: string, data?: { isFoldable?: boolean } }>
}

interface SharedViewportState {
  listeners: Set<Listener>
  nativeListeners?: Map<string, symbol | 'registered'>
  viewport: HybridPickerViewport | null
  stop?: () => void
  refresh?: () => void
}

// 独立组件产物会分别打包此模块，状态必须按同一个 WebView 共享。
const SHARED_KEY = '__TARO_PICKER_HYBRID_VIEWPORT__'
const BRIDGE_TIMEOUT = 1500
function getSharedState(): SharedViewportState {
  const host = window as unknown as Record<
  string,
  SharedViewportState | undefined
  >
  return (
    host[SHARED_KEY] ||
    (host[SHARED_KEY] = { listeners: new Set(), viewport: null })
  )
}

function publish(state: SharedViewportState, next: HybridPickerViewport | null) {
  const { viewport, listeners } = state
  if (
    viewport?.windowWidth === next?.windowWidth &&
    viewport?.windowHeight === next?.windowHeight
  ) { return }
  state.viewport = next
  listeners.forEach((listener) => listener(next))
}

// 宿主没有停止监听的接口。跨订阅周期保留成功和在途的注册，只重试失败的方法。
async function registerNativeListener(state: SharedViewportState, bridge: Bridge, method: string) {
  const listeners = state.nativeListeners ??= new Map<string, symbol | 'registered'>()
  if (listeners.has(method)) return

  const pending = Symbol(method)
  listeners.set(method, pending)
  const clearPending = () => {
    if (listeners.get(method) === pending) listeners.delete(method)
  }
  const timer = setTimeout(clearPending, BRIDGE_TIMEOUT)
  try {
    const result = await bridge.callNative('JDHybridScreenPlugin', method, {}, '0')
    // 即使原请求已超时，宿主确认成功后也无需再次注册。其他请求只能清理自己的在途标记。
    if (result?.status === '0') listeners.set(method, 'registered')
  } catch {
    // 老宿主缺部分监听时仍使用 DOM resize。
  } finally {
    clearTimeout(timer)
    clearPending()
  }
}

function start(state: SharedViewportState) {
  let disposed = false
  let confirmed = false
  let nonDuo = false
  let probing = false
  let retryPending = false
  let requestId = 0
  let attempts = 0
  let probeTimer: ReturnType<typeof setTimeout> | undefined
  let requestTimer: ReturnType<typeof setTimeout> | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let frame: number | undefined
  const host = window

  const read = () => {
    if (disposed || !confirmed) return
    // 不使用 Taro 的文档站 375x667 shim，也不把整个 App 窗口当作 WebView。
    const width = host.document.documentElement.clientWidth || host.innerWidth
    const height = host.innerHeight || host.document.documentElement.clientHeight
    // 临时不可测不等于设备变成非 Duo：保留最后有效窗口及 H5 安全区。
    if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) return
    publish(state, { windowWidth: width, windowHeight: height })
  }
  const update = () => {
    if (disposed) return
    if (!confirmed) {
      // 在途期间的就绪/窗口事件合并保留，失败后补一次，不叠加请求。
      if (probing) retryPending = true
      else probe(false)
      return
    }
    read()
    if (frame !== undefined) host.cancelAnimationFrame(frame)
    if (typeof host.requestAnimationFrame === 'function') {
      frame = host.requestAnimationFrame(() => { frame = undefined; read() })
    }
    clearTimeout(settleTimer)
    // native 通知可能早于 WebView resize；复读布局，不使用通知中的设备尺寸。
    settleTimer = setTimeout(read, 120)
  }
  const events = ['resize', 'orientationchange', 'onJDScreenChanged', 'onFoldScreenChanged', 'load', 'pageshow']
  events.forEach((event) => host.addEventListener(event, update))
  host.visualViewport?.addEventListener('resize', update)
  state.refresh = update

  function retryAfterFailure() {
    if (disposed || confirmed || nonDuo || !retryPending) return
    retryPending = false
    probe(false)
  }

  function probe(retryMissingBridge: boolean) {
    if (disposed || confirmed || nonDuo || probing) return
    const bridge = (host as unknown as { jmfe?: Bridge }).jmfe
    if (typeof bridge?.callNative !== 'function') {
      // 首次缺桥有界探测；之后由页面/窗口事件或新订阅重试，不永久禁用或无限轮询。
      if (retryMissingBridge && ++attempts < 10) probeTimer = setTimeout(() => probe(true), 100)
      return
    }
    clearTimeout(probeTimer)
    probing = true
    const id = ++requestId
    requestTimer = setTimeout(() => {
      if (disposed || id !== requestId) return
      requestId += 1
      probing = false
      retryAfterFailure()
    }, BRIDGE_TIMEOUT)
    const finish = () => {
      if (disposed || id !== requestId) return false
      clearTimeout(requestTimer)
      probing = false
      return true
    }
    try {
      Promise.resolve(bridge.callNative('JDHybridScreenPlugin', 'isFoldable', {}, '0'))
        .then((result) => {
          if (!finish()) return
          if (result?.status !== '0') {
            retryAfterFailure()
            return
          }
          if (result.data?.isFoldable === false) {
            nonDuo = true
            retryPending = false
            return
          }
          if (result.data?.isFoldable !== true) {
            retryAfterFailure()
            return
          }
          confirmed = true
          retryPending = false
          // 仅新订阅触发重试，避免 resize 等高频事件反复调用失败的桥。
          state.refresh = () => {
            registerNativeListener(state, bridge, 'listenFoldScreenChange')
            registerNativeListener(state, bridge, 'listenScreenChange')
            update()
          }
          state.refresh()
        })
        .catch(() => {
          if (finish()) retryAfterFailure()
        })
    } catch {
      if (finish()) retryAfterFailure()
    }
  }
  probe(true)
  return () => {
    disposed = true
    retryPending = false
    requestId += 1
    clearTimeout(probeTimer)
    clearTimeout(requestTimer)
    clearTimeout(settleTimer)
    if (frame !== undefined) host.cancelAnimationFrame(frame)
    events.forEach((event) => host.removeEventListener(event, update))
    host.visualViewport?.removeEventListener('resize', update)
  }
}

/** 多个 Picker 共用桥查询与本地监听，最后一个关闭后清理。 */
export function subscribeHybridPickerViewport(listener: Listener): () => void {
  if (process.env.TARO_ENV !== 'h5' || typeof window === 'undefined') {
    listener(null)
    return () => {}
  }
  const state = getSharedState()
  state.listeners.add(listener)
  listener(state.viewport)
  if (!state.stop) state.stop = start(state)
  else state.refresh?.()
  return () => {
    state.listeners.delete(listener)
    if (!state.listeners.size) {
      state.stop?.()
      state.stop = undefined
      state.refresh = undefined
      state.viewport = null
    }
  }
}

/** 只在 Picker 打开期间订阅；非 H5 不查询 Hybrid 桥。 */
export function useHybridPickerViewport(active: boolean): HybridPickerViewport | null {
  const [viewport, setViewport] = React.useState<HybridPickerViewport | null>(null)
  React.useEffect(() => {
    if (!active) {
      setViewport(null)
      return
    }
    return subscribeHybridPickerViewport(setViewport)
  }, [active])
  return viewport
}
