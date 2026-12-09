/** Common browser entry types, listed for completion. Any name from supportedEntryTypes is accepted. */
export type H5PerformanceEntryType =
  | 'navigation'
  | 'resource'
  | 'paint'
  | 'mark'
  | 'measure'
  | 'longtask'
  | 'largest-contentful-paint'
  | 'layout-shift'
  | 'first-input'
  | (string & Record<never, never>)

/** Observe one entry type. buffered also delivers entries recorded before observe was called. */
export interface H5PerformanceObserveTypeOption {
  type: H5PerformanceEntryType
  entryTypes?: never
  buffered?: boolean
}

/** Observe several entry types. */
export interface H5PerformanceObserveEntryTypesOption {
  type?: never
  entryTypes: H5PerformanceEntryType[]
  buffered?: never
}

/** Exactly one of type or entryTypes is required, as in the browser. */
export type H5PerformanceObserveOption = H5PerformanceObserveTypeOption | H5PerformanceObserveEntryTypesOption

/** Browser-backed performance observer. Does nothing when PerformanceObserver is unavailable. */
export interface H5PerformanceObserver {
  /** Entry type names supported by the browser. */
  readonly supportedEntryTypes: string[]
  disconnect(): void
  observe(option: H5PerformanceObserveOption): void
}

/** Browser-backed performance object. Entries come from the browser and lack mini program fields such as path. */
export interface H5Performance {
  createObserver(callback: PerformanceObserverCallback): H5PerformanceObserver
  getEntries(): PerformanceEntry[]
  getEntriesByName(name: string, entryType?: string): PerformanceEntry[]
  getEntriesByType(entryType: string): PerformanceEntry[]
  setBufferSize(size: number): void
}
