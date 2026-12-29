import { afterEach, describe, expect, test } from 'vitest'

import { document, eventHandler, hooks } from '../src/index'

import type { TaroElement } from '../src/index'

function tap (target: TaroElement, currentTarget = target) {
  eventHandler({
    type: 'tap',
    detail: {},
    target: { id: target.id, dataset: { sid: target.sid } },
    currentTarget: { id: currentTarget.id, dataset: { sid: currentTarget.sid } }
  })
}

function setup () {
  hooks.tap('batchedEventUpdates', cb => cb())
  const parent = document.createElement('view')
  const child = document.createElement('view')
  const other = document.createElement('view')
  const calls: string[] = []
  parent.appendChild(child)
  parent.addEventListener('tap', () => calls.push('parent'))
  other.addEventListener('tap', () => calls.push('other'))
  return { parent, child, other, calls }
}

describe('batched event dispatch', () => {
  afterEach(() => {
    hooks.off('batchedEventUpdates')
  })

  test('does not replay the active batch during a synchronous tap', () => {
    const { parent, child, other, calls } = setup()
    child.addEventListener('tap', () => {
      calls.push('child')
      if (calls.length === 1) tap(other)
    })

    tap(child)
    expect(calls).toEqual([])
    tap(child, parent)
    expect(calls).toEqual(['child', 'other', 'parent'])
  })

  test('propagates a listener error without replaying the failed batch on later taps', () => {
    const { parent, child, other, calls } = setup()
    const error = new Error('child failed')
    child.addEventListener('tap', () => {
      calls.push('child')
      throw error
    })

    tap(other)
    tap(child)
    expect(() => tap(child, parent)).toThrow(error)
    tap(other)
    tap(other)
    expect(calls).toEqual(['other', 'child', 'other', 'other'])
  })
})
