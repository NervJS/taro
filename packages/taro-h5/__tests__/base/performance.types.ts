import Taro from '@tarojs/taro'

import { getPerformance } from '../../src/index'

declare function acceptEntry(name: string, entryType: string, startTime: number, duration: number): void
declare function acceptEntryTypeCount(count: number): void

type MiniObserve = Taro.PerformanceObserver['observe']

const miniPerformance = Taro.getPerformance()
const miniObserver = miniPerformance.createObserver(() => {})

export const miniEntryTypeLabels: Record<keyof Taro.PerformanceObserver.observe.EntryType, string> = {
  navigation: '路由',
  render: '渲染',
  script: '脚本',
}

export interface MiniTaggedObserveOption extends Taro.PerformanceObserver.observe.Option {
  tag: string
}

export function forwardMiniObserveOption (observer: Taro.PerformanceObserver, option: Taro.PerformanceObserver.observe.Option) {
  observer.observe(option)
  return option.entryTypes.length
}

export function countMiniObserveEntryTypes (option: Parameters<MiniObserve>[0]) {
  return option.entryTypes.length
}

export const observeMiniEntryTypes: MiniObserve = option => {
  acceptEntryTypeCount(option.entryTypes.length)
}

// @ts-expect-error The mini program Option requires type and entryTypes.
miniObserver.observe({})
// @ts-expect-error Mini program entry types are checked, so typos are reported.
miniObserver.observe({ type: 'navigation', entryTypes: ['navigaton'] })
// @ts-expect-error Browser entry types are only declared for H5.
miniObserver.observe({ type: 'paint', entryTypes: ['paint'] })
// @ts-expect-error buffered is only declared for H5.
miniObserver.observe({ type: 'navigation', entryTypes: ['navigation'], buffered: true })

for (const entry of miniPerformance.getEntriesByType('navigation')) {
  entry.path.toUpperCase()
}
for (const supported of miniObserver.supportedEntryTypes) {
  acceptEntry(supported.name, supported.entryType, supported.startTime, supported.duration)
}

const performance = getPerformance()
const observer = performance.createObserver(entryList => {
  entryList.getEntries().forEach(entry => acceptEntry(entry.name, entry.entryType, entry.startTime, entry.duration))
})

observer.observe({ type: 'largest-contentful-paint', buffered: true })
observer.observe({ entryTypes: observer.supportedEntryTypes })

const [entry] = performance.getEntriesByType('mark')
if (entry) {
  acceptEntry(entry.name, entry.entryType, entry.startTime, entry.duration)
  // @ts-expect-error H5 entries do not have mini program fields such as path.
  entry.path.toUpperCase()
}
