import { temporarilyNotSupport } from '../../utils'

import type { H5Performance, H5PerformanceObserveOption, H5PerformanceObserver } from '../../../types/performance'

export type { H5Performance, H5PerformanceObserveOption, H5PerformanceObserver } from '../../../types/performance'

const isObserverSupported = () => typeof PerformanceObserver === 'function'

class TaroH5PerformanceObserver implements H5PerformanceObserver {
  // 浏览器不支持 PerformanceObserver 时为空，observe 与 disconnect 不做任何处理
  private _observer?: PerformanceObserver

  constructor (callback: PerformanceObserverCallback) {
    if (isObserverSupported()) {
      this._observer = new PerformanceObserver(callback)
    }
  }

  get supportedEntryTypes () {
    const types = isObserverSupported() ? PerformanceObserver.supportedEntryTypes : undefined
    return [...(types || [])]
  }

  observe (option: H5PerformanceObserveOption) {
    this._observer?.observe(option)
  }

  disconnect () {
    this._observer?.disconnect()
  }
}

class TaroH5Performance implements H5Performance {
  createObserver (callback: PerformanceObserverCallback) {
    return new TaroH5PerformanceObserver(callback)
  }

  getEntries () {
    return window.performance?.getEntries?.() || []
  }

  getEntriesByName (name: string, entryType?: string) {
    return window.performance?.getEntriesByName?.(name, entryType) || []
  }

  getEntriesByType (entryType: string) {
    return window.performance?.getEntriesByType?.(entryType) || []
  }

  // Note: 浏览器只限制 resource 类型性能数据的缓冲区大小
  setBufferSize (size: number) {
    window.performance?.setResourceTimingBufferSize?.(size)
  }
}

let performanceInstance: TaroH5Performance | undefined

// 性能
export const reportPerformance = /* @__PURE__ */ temporarilyNotSupport('reportPerformance')

/**
 * 获取当前页面性能相关的信息，基于浏览器 Performance API 实现
 */
export const getPerformance = (): H5Performance => {
  performanceInstance ||= new TaroH5Performance()
  return performanceInstance
}

export const preloadWebview = /* @__PURE__ */ temporarilyNotSupport('preloadWebview')
export const preloadSkylineView = /* @__PURE__ */ temporarilyNotSupport('preloadSkylineView')
export * from './preloadAssets'
