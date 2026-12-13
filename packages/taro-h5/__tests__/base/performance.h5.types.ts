import Taro from '@tarojs/taro'

import type {} from '../../types/h5'

declare function acceptEntry(name: string, entryType: string, startTime: number, duration: number): void

const performance = Taro.getPerformance()
const observer = performance.createObserver(entryList => {
  entryList.getEntries().forEach(entry => acceptEntry(entry.name, entry.entryType, entry.startTime, entry.duration))
})

observer.observe({ type: 'largest-contentful-paint', buffered: true })
observer.observe({ entryTypes: ['navigation', 'paint', 'layout-shift'] })
observer.observe({ entryTypes: observer.supportedEntryTypes })
// @ts-expect-error Either type or entryTypes is required.
observer.observe({})
// @ts-expect-error type and entryTypes cannot be used together.
observer.observe({ type: 'paint', entryTypes: ['paint'] })
// @ts-expect-error buffered only applies to type.
observer.observe({ entryTypes: ['paint'], buffered: true })

const [entry] = performance.getEntriesByType('navigation')
if (entry) {
  acceptEntry(entry.name, entry.entryType, entry.startTime, entry.duration)
  // @ts-expect-error Browser navigation entries do not have mini program fields such as path.
  entry.path.toUpperCase()
}
