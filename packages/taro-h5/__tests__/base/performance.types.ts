import Taro from '@tarojs/taro'

declare function acceptEntry(name: string, entryType: string, startTime: number, duration: number): void

const performance = Taro.getPerformance()
const observer = performance.createObserver(() => {})

observer.observe({ type: 'largest-contentful-paint', buffered: true })
observer.observe({ entryTypes: ['navigation', 'render', 'paint'] })
observer.observe({ entryTypes: observer.supportedEntryTypes })
// @ts-expect-error Either type or entryTypes is required.
observer.observe({})
// @ts-expect-error type and entryTypes cannot be used together.
observer.observe({ type: 'paint', entryTypes: ['paint'] })
// @ts-expect-error buffered only applies to type.
observer.observe({ entryTypes: ['paint'], buffered: true })

const [entry] = performance.getEntriesByType('mark')
if (entry) {
  acceptEntry(entry.name, entry.entryType, entry.startTime, entry.duration)
  // @ts-expect-error H5 entries do not have mini program fields such as path.
  entry.path.toUpperCase()
  entry.path?.toUpperCase()
}
