import { Current } from '@tarojs/runtime'
import { expect, test, vi } from 'vitest'
import { h, nextTick, toRaw } from 'vue'

import { createNativeComponentConfig } from '../src/runtime/connect-native'

import type { TaroElement } from '@tarojs/runtime'

test('Vue native wrapper invalidates child scope on mount and unmount', async () => {
  vi.stubEnv('TARO_ENV', 'weapp')
  vi.stubGlobal('getCurrentPages', () => [{ route: 'pages/index' }])
  const previousApp = Current.app
  Current.app = null
  let child: TaroElement
  let earlyScope: unknown
  const config = createNativeComponentConfig({
    inheritAttrs: false,
    mounted () {
      child = toRaw(this.$el)
      earlyScope = child._scope
    },
    render () {
      return h('view')
    }
  }, h, {})
  const ctx = { setData: vi.fn() }
  try {
    config.created.call(ctx)
    config.attached.call(ctx)
    await nextTick()
    expect(earlyScope).toBeNull()
    expect(child!._scope).toBe(ctx)
    config.detached.call(ctx)
    await nextTick()
    expect(child!._scope).toBeNull()
  } finally {
    Current.app = previousApp
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})
