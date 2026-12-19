import { fromByteArray, toByteArray } from 'base64-js'
import { sha1 } from 'js-sha1'
import { ArrayBuffer as MD5ArrayBuffer } from 'spark-md5'

export function isArrayBuffer (value: unknown): value is ArrayBuffer {
  return Object.prototype.toString.call(value) === '[object ArrayBuffer]'
}

export function encode (data: string | ArrayBuffer, encoding = 'utf8'): Uint8Array {
  if (isArrayBuffer(data)) return new Uint8Array(data.slice(0))
  if (typeof data !== 'string') throw new TypeError('data must be a string or ArrayBuffer')
  switch (encoding.toLowerCase()) {
    case 'utf8': case 'utf-8': return new TextEncoder().encode(data)
    case 'base64': return toByteArray(data)
    case 'hex': {
      if (data.length % 2 || /[^\da-f]/i.test(data)) throw new Error('invalid hex data')
      return Uint8Array.from(data.match(/../g) || [], byte => parseInt(byte, 16))
    }
    case 'ascii': case 'binary': case 'latin1': return Uint8Array.from(data, char => char.charCodeAt(0) & 255)
    case 'ucs2': case 'ucs-2': case 'utf16le': case 'utf-16le': {
      const bytes = new Uint8Array(data.length * 2)
      const view = new DataView(bytes.buffer)
      for (let i = 0; i < data.length; i++) view.setUint16(i * 2, data.charCodeAt(i), true)
      return bytes
    }
    default: throw new Error(`unsupported encoding: ${encoding}`)
  }
}

export function decode (bytes: Uint8Array, encoding?: string): string | ArrayBuffer {
  if (!encoding) return bytes.slice().buffer
  switch (encoding.toLowerCase()) {
    case 'utf8': case 'utf-8': return new TextDecoder().decode(bytes)
    case 'base64': return fromByteArray(bytes)
    case 'hex': return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
    case 'ascii': return Array.from(bytes, byte => String.fromCharCode(byte & 127)).join('')
    case 'binary': case 'latin1': return Array.from(bytes, byte => String.fromCharCode(byte)).join('')
    case 'ucs2': case 'ucs-2': case 'utf16le': case 'utf-16le': {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      let result = ''
      for (let i = 0; i + 1 < bytes.length; i += 2) result += String.fromCharCode(view.getUint16(i, true))
      return result
    }
    default: throw new Error(`unsupported encoding: ${encoding}`)
  }
}

export function digest (data: Uint8Array, algorithm = 'md5') {
  if (algorithm === 'md5') return MD5ArrayBuffer.hash(data.slice().buffer)
  if (algorithm === 'sha1') return sha1(data)
  throw new Error('digestAlgorithm must be md5 or sha1')
}

export function integer (value: unknown, name: string, fallback = 0): number {
  value = value === undefined || value === null ? fallback : value
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative integer`)
  return value
}

export function slice (data: Uint8Array, position?: number, length?: number) {
  const start = integer(position, 'position')
  if (start > data.length) throw new RangeError('position is out of range')
  const count = integer(length, 'length', data.length - start)
  if (length !== undefined && count === 0) throw new RangeError('length must be positive')
  return data.slice(start, start + count)
}
