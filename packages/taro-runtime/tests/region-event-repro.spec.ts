import { describe, expect, test, vi } from 'vitest'

import { document, eventHandler } from '../src/index'

describe('Map regionchange issue 17151 reproduction', () => {
  test.each([
    ['begin', 'gesture'],
    ['end', 'drag']
  ])('preserves native %s event detail at one level', (type, causedBy) => {
    const node = document.createElement('map')
    node.id = `map-region-repro-${type}`
    const detail = {
      rotate: 0,
      skew: 0,
      scale: 16,
      centerLocation: { longitude: 113.3, latitude: 23.1 },
      region: {
        northeast: { longitude: 114, latitude: 24 },
        southwest: { longitude: 113, latitude: 23 }
      }
    }
    const listener = vi.fn(event => {
      expect(event.type).toBe(type)
      expect(event.causedBy).toBe(causedBy)
      expect(event.detail).toBe(detail)
      expect(event.detail.centerLocation.longitude).toBe(113.3)
      expect(event.detail.detail).toBeUndefined()
    })
    node.addEventListener('regionchange', listener, false)
    const target = { id: node.id, dataset: { sid: node.sid } }
    eventHandler({ type, causedBy, target, currentTarget: target, detail })
    expect(listener).toHaveBeenCalledOnce()
    node.removeEventListener('regionchange', listener, false)
  })
})
