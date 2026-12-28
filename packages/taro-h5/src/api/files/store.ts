import { fromByteArray, toByteArray } from 'base64-js'

import { integer } from './codec'
import { FILE_SYSTEM_STORAGE_KEY } from './storage-key'

export const USER_DATA_PATH = 'taro-file://usr'
export const STORAGE_KEY = FILE_SYSTEM_STORAGE_KEY
// Base64 and JSON consume additional browser storage. Keep allocations bounded.
export const MAX_FILE_SIZE = 4 * 1024 * 1024
export interface FileEntry {
  data: string | null
  mime: string
  created: number
  modified: number
  id?: string
  savedUrl?: string
}
export type FileTable = Record<string, FileEntry>
export const now = () => Math.floor(Date.now() / 1000)
export const isExternal = (path: string) => /^(blob:|data:|https?:)/i.test(path)

export function fileIdentity () {
  return typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function savedIdentity (path: string) {
  return /^data:/i.test(path) ? /#taro-saved-([a-zA-Z0-9-]+)$/.exec(path)?.[1] : undefined
}

export function pathName (path: string): string {
  if (typeof path !== 'string' || !path || path.includes('\0')) throw new Error('invalid file path')
  if (savedIdentity(path)) return path
  if (isExternal(path)) throw new Error('external URLs are read-only')
  const value = path.replace(/^taro-file:\/\/usr(?=\/|$)/, '/usr')
  if (/^[a-z][a-z\d+.-]*:/i.test(value)) throw new Error('invalid file path scheme')
  const parts: string[] = []
  for (const part of (value.startsWith('/') ? value : `/usr/${value}`).split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length <= 1) throw new Error('path escapes user directory')
      parts.pop()
    } else parts.push(part)
  }
  if (parts[0] !== 'usr') throw new Error('path is outside user directory')
  return '/' + parts.join('/')
}

export function load (): FileTable {
  const raw = localStorage.getItem(STORAGE_KEY)
  const table: FileTable = Object.create(null)
  if (raw !== null) {
    const stored = JSON.parse(raw)
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('invalid file store')
    for (const [key, value] of Object.entries(stored)) table[key] = value as FileEntry
  }
  if (!table['/usr']) table['/usr'] = { data: null, mime: '', created: now(), modified: now() }
  return table
}

export function commit (table: FileTable) {
  // setItem is atomic: quota and access failures leave the previous snapshot intact.
  localStorage.setItem(STORAGE_KEY, JSON.stringify(table))
}

export function locate (table: FileTable, path: string): string {
  if (typeof path !== 'string' || !path) throw new Error('invalid file path')
  const identity = savedIdentity(path)
  const alias = identity && Object.keys(table).find(key => savedIdentity(table[key].savedUrl || '') === identity)
  return alias || pathName(path)
}

export function entry (table: FileTable, path: string, directory?: boolean) {
  const key = locate(table, path)
  const value = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined
  if (!value) throw new Error(`no such file or directory: ${path}`)
  if (directory === true && value.data !== null) throw new Error(`not a directory: ${path}`)
  if (directory === false && value.data === null) throw new Error(`illegal operation on a directory: ${path}`)
  return { key, value }
}

export function bytes (value: FileEntry) {
  if (value.data === null) throw new Error('illegal operation on a directory')
  return toByteArray(value.data)
}

export function setFile (table: FileTable, path: string, data: Uint8Array, mime = 'application/octet-stream') {
  if (data.length > MAX_FILE_SIZE) throw new Error('file exceeds H5 size limit (4 MiB)')
  const key = locate(table, path)
  if (table[key]?.data === null) throw new Error('illegal operation on a directory')
  const parent = key.slice(0, key.lastIndexOf('/'))
  entry(table, parent, true)
  const old = table[key]
  table[key] = { data: fromByteArray(data), mime, created: old?.created ?? now(), modified: now(), savedUrl: old?.savedUrl, id: old?.id || fileIdentity() }
  if (old?.savedUrl) table[key].savedUrl = makeUrl(data, mime, savedIdentity(old.savedUrl))
  return key
}

export function makeUrl (data: Uint8Array, mime: string, id = fileIdentity()) {
  return `data:${mime || 'application/octet-stream'};base64,${fromByteArray(data)}#taro-saved-${id}`
}

function hexValue (byte: number) {
  if (byte >= 48 && byte <= 57) return byte - 48
  const lower = byte | 32
  return lower >= 97 && lower <= 102 ? lower - 87 : -1
}

function decodeDataBody (body: string) {
  const bytes = new TextEncoder().encode(body)
  let size = 0
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]
    if (byte === 37 && i + 2 < bytes.length) {
      const high = hexValue(bytes[i + 1])
      const low = hexValue(bytes[i + 2])
      if (high >= 0 && low >= 0) {
        bytes[size++] = high * 16 + low
        i += 2
        continue
      }
    }
    bytes[size++] = byte
  }
  return bytes.subarray(0, size)
}

export function fromDataUrl (path: string) {
  const match = /^data:([^,]*?),(.*)$/is.exec(new URL(path).href.split('#')[0])
  if (!match) throw new Error('invalid data URL')
  const body = decodeDataBody(match[2])
  const data = /; *base64$/i.test(match[1].trim())
    ? Uint8Array.from(atob(new TextDecoder('iso-8859-1').decode(body)), char => char.charCodeAt(0))
    : body
  if (data.length > MAX_FILE_SIZE) throw new Error('file exceeds H5 size limit (4 MiB)')
  return { data, mime: match[1].split(';')[0] || 'text/plain' }
}

export function externalUrl (path: string) {
  const url = new URL(path, document.baseURI)
  if (!['http:', 'https:', 'blob:'].includes(url.protocol)) throw new Error('unsupported file URL')
  if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== location.origin) throw new Error('only same-origin files are supported')
  return url.href
}

export function readSync (path: string): { data: Uint8Array, mime: string } {
  if (!isExternal(path) || savedIdentity(path)) {
    const { value } = entry(load(), path, false)
    return { data: bytes(value), mime: value.mime }
  }
  if (/^data:/i.test(path)) return fromDataUrl(path)
  const xhr = new XMLHttpRequest()
  xhr.open('GET', externalUrl(path), false)
  xhr.overrideMimeType('text/plain; charset=x-user-defined')
  xhr.send()
  if (xhr.status !== 200) throw new Error(`file read failed: ${xhr.status}`)
  const size = integer(xhr.responseText.length, 'size')
  if (size > MAX_FILE_SIZE) throw new Error('file exceeds H5 size limit (4 MiB)')
  return { data: Uint8Array.from(xhr.responseText, char => char.charCodeAt(0) & 255), mime: xhr.getResponseHeader('Content-Type')?.split(';')[0] || 'application/octet-stream' }
}

export function readAsync (path: string): Promise<{ data: Uint8Array, mime: string }> {
  if (typeof path !== 'string' || !path) return Promise.reject(new Error('invalid file path'))
  if (!isExternal(path) || /^data:/i.test(path)) return Promise.resolve().then(() => readSync(path))
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const cleanup = () => { xhr.onload = xhr.onerror = xhr.onabort = xhr.ontimeout = xhr.onprogress = null }
    const fail = (message: string) => { cleanup(); reject(new Error(message)) }
    try {
      xhr.open('GET', externalUrl(path), true)
      xhr.responseType = 'arraybuffer'
      xhr.timeout = 60000
      xhr.onprogress = e => {
        if (e.loaded > MAX_FILE_SIZE) { fail('file exceeds H5 size limit (4 MiB)'); xhr.abort() }
      }
      xhr.onerror = () => fail('file read failed')
      xhr.onabort = () => fail('file read aborted')
      xhr.ontimeout = () => fail('file read timed out')
      xhr.onload = () => {
        if (xhr.status !== 200 || !(xhr.response instanceof ArrayBuffer)) return fail(`file read failed: ${xhr.status}`)
        if (xhr.response.byteLength > MAX_FILE_SIZE) return fail('file exceeds H5 size limit (4 MiB)')
        const result = { data: new Uint8Array(xhr.response), mime: xhr.getResponseHeader('Content-Type')?.split(';')[0] || 'application/octet-stream' }
        cleanup()
        resolve(result)
      }
      xhr.send()
    } catch (error) { cleanup(); reject(error) }
  })
}
