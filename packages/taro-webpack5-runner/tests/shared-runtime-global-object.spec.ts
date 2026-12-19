import { describe, expect, test } from 'vitest'

import { getSharedRuntimeGlobalObject } from '../src/shared-runtime/constants'

describe('shared runtime globalObject resolution', () => {
  test('uses the final output.globalObject before the top-level mini globalObject', () => {
    expect(getSharedRuntimeGlobalObject({
      globalObject: 'wx',
      output: { globalObject: 'my' },
    })).toBe('my')
  })

  test('falls back to the top-level mini globalObject when output has no override', () => {
    expect(getSharedRuntimeGlobalObject({ globalObject: 'my' })).toBe('my')
  })

  test('keeps the WeChat default when neither field is configured', () => {
    expect(getSharedRuntimeGlobalObject({})).toBe('wx')
  })
})
