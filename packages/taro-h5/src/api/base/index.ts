import { fromByteArray, toByteArray } from 'base64-js'

export const env = {
  USER_DATA_PATH: 'taro-file://usr',
  FRAMEWORK: process.env.FRAMEWORK,
  TARO_ENV: process.env.TARO_ENV,
  TARO_PLATFORM: process.env.TARO_PLATFORM,
  TARO_VERSION: process.env.TARO_VERSION,
}

// Note: 该方法由 taro-plugin-platform-h5 实现
// export const canIUse = /* @__PURE__ */ temporarilyNotSupport('canIUse')

export function arrayBufferToBase64 (arrayBuffer: ArrayBuffer | ArrayBufferView) {
  const bytes = ArrayBuffer.isView(arrayBuffer)
    ? new Uint8Array(arrayBuffer.buffer, arrayBuffer.byteOffset, arrayBuffer.byteLength)
    : new Uint8Array(arrayBuffer)
  return fromByteArray(bytes)
}

export function base64ToArrayBuffer (base64: string) {
  return toByteArray(base64).buffer
}

export * from './crypto'
export * from './debug'
export * from './performance'
export * from './system'
export * from './update'
export * from './weapp/app-event'
export * from './weapp/life-cycle'
