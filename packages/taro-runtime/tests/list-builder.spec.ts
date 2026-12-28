import { Shortcuts } from '@tarojs/shared'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { createRecursiveComponentConfig, document, hooks, TaroRootElement } from '../src/index'

import type { MpInstance } from '../src/interface'

const wrapper = createRecursiveComponentConfig('custom-wrapper')
const [attached, detached] = hooks.call('getMiniLifecycleImpl')!.component

function createScope (sid?: string) {
  return { data: { i: { sid } }, setData: vi.fn((_patch: unknown, callback: () => void) => callback()) }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

test.each([
  ['weapp', 'list-builder', false, 'page'],
  ['weapp', 'list-builder', true, 'outer'],
  ['weapp', 'list-view', false, 'inner'],
  ['weapp', 'view', true, 'inner'],
  ['jd', 'list-builder', false, 'inner']
] as const)('routes %s %s updates with outer wrapper %s to %s', (platform, tag, hasOuter, target) => {
  vi.stubEnv('TARO_ENV', platform)
  const root = new TaroRootElement()
  const parent = document.createElement(hasOuter ? 'custom-wrapper' : 'view')
  const list = document.createElement(tag)
  const row = document.createElement('view')
  const inner = document.createElement('custom-wrapper')
  const icon = document.createElement('view')
  icon.className = 'unchecked'
  inner.appendChild(icon)
  row.appendChild(inner)
  list.appendChild(row)
  parent.appendChild(list)
  root.appendChild(parent)

  const scopes = { page: createScope(), outer: createScope(parent.sid), inner: createScope(inner.sid) }
  root.ctx = scopes.page as unknown as MpInstance
  root.performUpdate(true)
  vi.runAllTimers()
  scopes.page.setData.mockClear()
  if (hasOuter) wrapper[attached].call(scopes.outer)
  wrapper[attached].call(scopes.inner)
  try {
    const done = vi.fn()
    icon.className = 'checked'
    root.enqueueUpdateCallback(done)
    vi.runAllTimers()

    const boundary = target === 'inner' ? inner : parent
    const path = target === 'page' ? icon._path : 'i' + icon._path.slice(boundary._path.length)
    expect(scopes[target].setData).toHaveBeenCalledWith({ [`${path}.${Shortcuts.Class}`]: 'checked' }, expect.any(Function))
    expect(Object.values(scopes).flatMap(scope => scope.setData.mock.calls)).toHaveLength(1)
    expect(done).toHaveBeenCalledTimes(1)
    expect(icon._scope).toBe(scopes.inner)

    // A later change to the row can rebind its children from the list owner's data.
    row.id = 'updated-row'
    vi.runAllTimers()
    const owner = hasOuter ? scopes.outer : scopes.page
    const rowPath = hasOuter ? 'i' + row._path.slice(parent._path.length) : row._path
    expect(owner.setData).toHaveBeenLastCalledWith({ [`${rowPath}.uid`]: 'updated-row' }, expect.any(Function))
  } finally {
    wrapper[detached].call(scopes.inner)
    if (hasOuter) wrapper[detached].call(scopes.outer)
    root.remove()
  }
})
