import { TextDecoder, TextEncoder } from 'node:util'
import { brotliCompressSync } from 'node:zlib'

import { zipSync } from 'fflate'

import { decode, digest, encode } from '../../src/api/files/codec'
import { H5FileSystemManager } from '../../src/api/files/FileSystemManager'
import { MAX_FILE_SIZE, STORAGE_KEY } from '../../src/api/files/store'
import { clearStorage, clearStorageSync, getStorageSync, setStorageSync } from '../../src/api/storage'

Object.assign(global, { TextEncoder, TextDecoder })

const text = (value: string) => Uint8Array.from(new TextEncoder().encode(value))
const buffer = (value: Uint8Array) => Uint8Array.from(value).buffer as ArrayBuffer
const call = (fs: H5FileSystemManager, method: string, options = {}) => new Promise<any>((resolve, reject) => {
  fs[method]({ ...options, success: resolve, fail: reject })
})
let fs: H5FileSystemManager
beforeEach(() => { localStorage.clear(); fs = new H5FileSystemManager() })
afterEach(() => jest.restoreAllMocks())

it('persists binary content and directories across manager instances', () => {
  fs.mkdirSync('taro-file://usr/a/b', true)
  fs.writeFileSync('a/b/file', buffer(new Uint8Array([0, 128, 255])))
  const second = new H5FileSystemManager()
  expect(new Uint8Array(second.readFileSync('a/b/file') as ArrayBuffer)).toEqual(new Uint8Array([0, 128, 255]))
  expect(second.readdirSync('a/b')).toEqual(['file'])
  expect(second.statSync('a/b/file')).toMatchObject({ size: 3 })
  expect((second.statSync('a/b') as any).isDirectory()).toBe(true)
  expect((second.statSync('a/b/file') as any).isFile()).toBe(true)
})

it.each(['utf8', 'utf-8', 'base64', 'hex', 'ascii', 'binary', 'latin1', 'ucs2', 'ucs-2', 'utf16le', 'utf-16le'])('round trips %s encoding', encoding => {
  const input = encoding === 'hex' ? '00ff4142' : encoding === 'base64' ? 'AP9BQg==' : 'hello'
  fs.writeFileSync('encoded', input, encoding as any)
  expect(fs.readFileSync('encoded', encoding as any)).toBe(input)
})

it('uses byte offsets for Unicode reads and reports known digest vectors', async () => {
  fs.writeFileSync('unicode', '你ab')
  expect(fs.readFileSync('unicode', 'utf8', 3, 2)).toBe('ab')
  expect(digest(text('abc'))).toBe('900150983cd24fb0d6963f7d28e17f72')
  expect(digest(text('abc'), 'sha1')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d')
  expect(digest(new Uint8Array())).toBe('d41d8cd98f00b204e9800998ecf8427e')
  expect((await call(fs, 'getFileInfo', { filePath: 'unicode' })).size).toBe(5)
})

it('moves saved files, returns native-readable persistent data URLs and removes metadata', async () => {
  fs.writeFileSync('temporary', 'abc')
  const result = await call(fs, 'saveFile', { tempFilePath: 'temporary' })
  expect(result.savedFilePath).toMatch(/^data:application\/octet-stream;base64,YWJj#taro-saved-/)
  expect(() => fs.accessSync('temporary')).toThrow('no such file')
  const second = new H5FileSystemManager()
  expect(second.readFileSync(result.savedFilePath, 'utf8')).toBe('abc')
  expect((await call(second, 'getSavedFileList')).fileList).toEqual([expect.objectContaining({ filePath: result.savedFilePath, size: 3, createTime: expect.any(Number) })])
  await call(second, 'removeSavedFile', { filePath: result.savedFilePath })
  expect((await call(second, 'getSavedFileList')).fileList).toEqual([])
  expect(() => second.readFileSync(result.savedFilePath)).toThrow('no such file')
})

it('copies, appends, renames whole directory trees and truncates with zero padding', () => {
  fs.mkdirSync('a')
  fs.writeFileSync('a/file', 'abc')
  fs.copyFileSync('a/file', 'a/copy')
  fs.appendFileSync('a/copy', 'd')
  fs.renameSync('a', 'renamed')
  expect(fs.readFileSync('renamed/copy', 'utf8')).toBe('abcd')
  fs.truncateSync({ filePath: 'renamed/copy', length: 6 })
  expect(new Uint8Array(fs.readFileSync('renamed/copy') as ArrayBuffer)).toEqual(new Uint8Array([97, 98, 99, 100, 0, 0]))
  fs.truncateSync({ filePath: 'renamed/copy', length: 2 })
  expect(fs.readFileSync('renamed/copy', 'utf8')).toBe('ab')
  expect(Object.keys(fs.statSync('renamed', true))).toEqual(['file', 'copy'])
  expect(() => fs.rmdirSync('renamed')).toThrow('not empty')
  fs.rmdirSync('renamed', true)
  expect(() => fs.accessSync('renamed/file')).toThrow('no such file')
})

it('honors descriptor positions, buffer ranges and append flags', () => {
  fs.writeFileSync('file', 'abcd')
  const fd = fs.openSync({ filePath: 'file', flag: 'r+' })
  const output = new ArrayBuffer(5)
  expect(fs.readSync({ fd, arrayBuffer: output, offset: 1, length: 2 }).bytesRead).toBe(2)
  expect(new Uint8Array(output)).toEqual(new Uint8Array([0, 97, 98, 0, 0]))
  fs.writeSync({ fd, data: 'X', position: 0 })
  expect(fs.readSync({ fd, arrayBuffer: output, length: 1 }).bytesRead).toBe(1)
  expect(new Uint8Array(output)[0]).toBe(99)
  fs.writeSync({ fd, data: buffer(text('123')), offset: 1, length: 1 })
  expect(fs.readFileSync('file', 'utf8')).toBe('Xbc2')
  fs.renameSync('file', 'moved')
  expect(fs.fstatSync({ fd }).size).toBe(4)
  fs.ftruncateSync({ fd, length: 2 })
  expect(fs.readFileSync('moved', 'utf8')).toBe('Xb')
  fs.closeSync({ fd })
  expect(() => fs.closeSync({ fd })).toThrow('bad file descriptor')
  const append = fs.openSync({ filePath: 'moved', flag: 'a' })
  fs.writeSync({ fd: append, data: '!', position: 0 })
  expect(fs.readFileSync('moved', 'utf8')).toBe('Xb!')
  expect(() => fs.readSync({ fd: append, arrayBuffer: output, length: 1 })).toThrow('permission denied')
  expect(() => fs.openSync({ filePath: 'moved', flag: 'wx' })).toThrow('already exists')
  const read = fs.openSync({ filePath: 'moved' })
  expect(() => fs.writeSync({ fd: read, data: 'x' })).toThrow('permission denied')
})

it('dispatches callbacks once for asynchronous methods and storage failures', async () => {
  const success = jest.fn()
  const complete = jest.fn()
  const fail = jest.fn()
  await new Promise<void>((resolve, reject) => fs.writeFile({ filePath: 'file', data: 'abc', success, fail: reject, complete: result => { complete(result); resolve() } }))
  expect(success).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
  const snapshot = localStorage.getItem(STORAGE_KEY)
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
  await new Promise<void>(resolve => fs.writeFile({ filePath: 'file', data: 'overwritten', success, fail, complete: () => resolve() }))
  expect(fail).toHaveBeenCalledTimes(1)
  expect(success).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem(STORAGE_KEY)).toBe(snapshot)
  expect(fs.readFileSync('file', 'utf8')).toBe('abc')
})

it('covers asynchronous directory and descriptor APIs', async () => {
  await call(fs, 'mkdir', { dirPath: 'async' })
  await call(fs, 'writeFile', { filePath: 'async/a', data: 'abc' })
  await call(fs, 'access', { path: 'async/a' })
  await call(fs, 'appendFile', { filePath: 'async/a', data: 'd' })
  await call(fs, 'copyFile', { srcPath: 'async/a', destPath: 'async/b' })
  expect((await call(fs, 'readdir', { dirPath: 'async' })).files).toEqual(['a', 'b'])
  expect((await call(fs, 'readFile', { filePath: 'async/b', encoding: 'utf8' })).data).toBe('abcd')
  const { fd } = await call(fs, 'open', { filePath: 'async/b', flag: 'r+' })
  expect((await call(fs, 'read', { fd, arrayBuffer: new ArrayBuffer(2), length: 2 })).bytesRead).toBe(2)
  expect((await call(fs, 'write', { fd, data: 'z' })).bytesWritten).toBe(1)
  expect((await call(fs, 'fstat', { fd })).stats.size).toBe(4)
  await call(fs, 'ftruncate', { fd, length: 2 })
  await call(fs, 'close', { fd })
  await call(fs, 'rename', { oldPath: 'async/b', newPath: 'async/c' })
  await call(fs, 'truncate', { filePath: 'async/c', length: 1 })
  expect((await call(fs, 'stat', { path: 'async/c' })).stats.size).toBe(1)
  await call(fs, 'unlink', { filePath: 'async/a' })
  await call(fs, 'rmdir', { dirPath: 'async', recursive: true })
})

it('supports Brotli sync/async and ZIP extraction/read with atomic writes', async () => {
  const compressed = brotliCompressSync(text('hello compressed'))
  fs.writeFileSync('file.br', buffer(compressed))
  expect(decode(new Uint8Array(fs.readCompressedFileSync({ filePath: 'file.br', compressionAlgorithm: 'br' })), 'utf8')).toBe('hello compressed')
  expect(decode(new Uint8Array((await fs.readCompressedFile({ filePath: 'file.br', compressionAlgorithm: 'br' }) as any).data), 'utf8')).toBe('hello compressed')
  fs.mkdirSync('out')
  fs.writeFileSync('archive.zip', buffer(zipSync({ 'a/b.txt': text('hello') })))
  const zip = await fs.readZipEntry({ filePath: 'archive.zip', entries: [{ path: 'a/b.txt', encoding: 'utf8', position: 1, length: 2 }, { path: 'absent' }] }) as any
  expect(zip.entries['a/b.txt']).toEqual({ data: 'el', errMsg: 'readZipEntry:ok' })
  expect(zip.entries.absent.errMsg).toMatch('fail')
  await call(fs, 'unzip', { zipFilePath: 'archive.zip', targetPath: 'out' })
  expect(fs.readFileSync('out/a/b.txt', 'utf8')).toBe('hello')
  fs.writeFileSync('bad.zip', buffer(zipSync({ '../escape': text('bad') })))
  const snapshot = localStorage.getItem(STORAGE_KEY)
  await expect(call(fs, 'unzip', { zipFilePath: 'bad.zip', targetPath: 'out' })).rejects.toMatchObject({ errMsg: expect.stringContaining('unsafe ZIP') })
  expect(localStorage.getItem(STORAGE_KEY)).toBe(snapshot)
})

it('rejects traversal, invalid ranges, invalid encodings and oversized writes without mutation', () => {
  fs.writeFileSync('file', 'abc')
  const snapshot = localStorage.getItem(STORAGE_KEY)
  expect(() => fs.writeFileSync('../escape', 'x')).toThrow()
  expect(() => fs.writeFileSync('/elsewhere', 'x')).toThrow()
  expect(() => fs.writeFileSync('missing/file', 'x')).toThrow()
  expect(() => fs.renameSync('/usr', 'moved')).toThrow()
  expect(() => fs.readFileSync('file', 'utf8', -1)).toThrow()
  expect(() => fs.writeFileSync('file', 'x', 'bad' as any)).toThrow()
  expect(() => fs.writeFileSync('file', new ArrayBuffer(MAX_FILE_SIZE + 1))).toThrow('size limit')
  expect(() => fs.truncateSync({ filePath: 'file', length: Infinity })).toThrow()
  expect(() => encode('xx', 'hex')).toThrow()
  expect(localStorage.getItem(STORAGE_KEY)).toBe(snapshot)
})


it('reads external binary sources asynchronously and only revokes a Blob URL after saving', async () => {
  const revoke = jest.fn()
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke })
  const requests: any[] = []
  jest.spyOn(window, 'XMLHttpRequest').mockImplementation(() => {
    const xhr: any = {
      status: 200,
      response: new Uint8Array([0, 128, 255]).buffer,
      open: jest.fn(),
      getResponseHeader: () => 'image/png',
      abort: jest.fn(),
      send: () => { requests.push(xhr); queueMicrotask(() => xhr.onload?.()) }
    }
    return xhr
  })
  const result = await call(fs, 'saveFile', { tempFilePath: 'blob:http://localhost/source' })
  expect(new Uint8Array(fs.readFileSync(result.savedFilePath) as ArrayBuffer)).toEqual(new Uint8Array([0, 128, 255]))
  expect(revoke).toHaveBeenCalledWith('blob:http://localhost/source')
  expect(requests[0].open).toHaveBeenCalledWith('GET', 'blob:http://localhost/source', true)
  revoke.mockClear()
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable') })
  await expect(call(fs, 'saveFile', { tempFilePath: 'blob:http://localhost/another' })).rejects.toMatchObject({ errMsg: expect.stringContaining('storage unavailable') })
  expect(revoke).not.toHaveBeenCalled()
})

it('rejects external read errors, timeouts and cross-origin paths', async () => {
  const requests: any[] = []
  jest.spyOn(window, 'XMLHttpRequest').mockImplementation(() => {
    const xhr: any = {
      status: 404,
      response: new ArrayBuffer(0),
      open: jest.fn(),
      getResponseHeader: () => '',
      send: () => requests.push(xhr)
    }
    return xhr
  })
  const missing = call(fs, 'readFile', { filePath: 'http://localhost/missing' })
  await Promise.resolve(); await Promise.resolve()
  requests[0].onload()
  await expect(missing).rejects.toMatchObject({ errMsg: expect.stringContaining('404') })
  const timedOut = call(fs, 'readFile', { filePath: 'http://localhost/slow' })
  await Promise.resolve(); await Promise.resolve()
  requests[1].ontimeout()
  await expect(timedOut).rejects.toMatchObject({ errMsg: expect.stringContaining('timed out') })
  await expect(call(fs, 'readFile', { filePath: 'https://other.example/file' })).rejects.toMatchObject({ errMsg: expect.stringContaining('same-origin') })
})

it.each(['sync', 'async'])('clears ordinary cache but keeps saved files (%s)', async kind => {
  const path = fs.saveFileSync('data:text/plain,draft')
  setStorageSync('ordinary', 'cache')
  localStorage.setItem('non-taro-cache', 'cache')

  if (kind === 'sync') clearStorageSync()
  else await clearStorage()

  expect(getStorageSync('ordinary')).toBe('')
  expect(localStorage.getItem('non-taro-cache')).toBeNull()
  expect(new H5FileSystemManager().readFileSync(path, 'utf8')).toBe('draft')
})

it.each([
  ['data:application/octet-stream,%FF', [255]],
  ['data:text/plain;base64,YQ', [97]],
  ['data:text/plain;base64,YQ%3D%3D', [97]],
  ['data:text/plain,é%20%2B', [195, 169, 32, 43]]
])('reads data URL bytes from %s', (url, expected) => {
  expect(Array.from(new Uint8Array(fs.readFileSync(url) as ArrayBuffer))).toEqual(expected)
})
