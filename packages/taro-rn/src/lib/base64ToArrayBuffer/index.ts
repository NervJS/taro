import { toByteArray } from 'base64-js'

export function base64ToArrayBuffer(base64: string): Uint8Array {
  return toByteArray(base64)
}
