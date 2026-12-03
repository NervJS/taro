import { fromByteArray } from 'base64-js'

export function arrayBufferToBase64(arrayBuffer: ArrayBuffer | ArrayBufferView): string {
  const buffer = ArrayBuffer.isView(arrayBuffer)
    ? new Uint8Array(arrayBuffer.buffer, arrayBuffer.byteOffset, arrayBuffer.byteLength)
    : new Uint8Array(arrayBuffer)
  return fromByteArray(buffer)
}
