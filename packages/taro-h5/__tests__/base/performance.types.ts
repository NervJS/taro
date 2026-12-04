import Taro from '@tarojs/taro'

import { getPerformance } from '../../src/index'

declare function acceptEntry(name: string, entryType: string, startTime: number, duration: number): void

const miniPerformance = Taro.getPerformance()
const miniObserver = miniPerformance.createObserver(() => {})

miniObserver.observe({ type: 'largest-contentful-paint', buffered: true })
miniObserver.observe({ entryTypes: ['navigation', 'render', 'paint'] })
// @ts-expect-error Either type or entryTypes is required.
miniObserver.observe({})
// @ts-expect-error type and entryTypes cannot be used together.
miniObserver.observe({ type: 'paint', entryTypes: ['paint'] })
// @ts-expect-error buffered only applies to type.
miniObserver.observe({ entryTypes: ['paint'], buffered: true })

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
