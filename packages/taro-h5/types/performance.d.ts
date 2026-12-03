import Taro from '@tarojs/taro'

/** Browser-backed performance observer. Does nothing when PerformanceObserver is unavailable. */
export interface H5PerformanceObserver {
  /** Entry type names supported by the browser. */
  readonly supportedEntryTypes: string[]
  disconnect(): void
  observe(option: Taro.PerformanceObserver.observe.Option): void
}

/** Browser-backed performance object. Entries come from the browser and lack mini program fields such as path. */
export interface H5Performance {
  createObserver(callback: PerformanceObserverCallback): H5PerformanceObserver
  getEntries(): PerformanceEntry[]
  getEntriesByName(name: string, entryType?: string): PerformanceEntry[]
  getEntriesByType(entryType: string): PerformanceEntry[]
  setBufferSize(size: number): void
}
