import Taro from '@tarojs/api'
import { BrotliDecompress } from 'brotli/dec/decode'
import { BrotliInput, BrotliOutput } from 'brotli/dec/streams'
import { inflateSync, unzipSync } from 'fflate'

import { MethodHandler } from '../../utils/handler'
import { decode, digest, encode, integer, isArrayBuffer, slice } from './codec'
import { bytes, commit, entry, FileEntry, fileIdentity, FileTable, isExternal, load, locate, makeUrl, MAX_FILE_SIZE, now, pathName, readAsync, readSync, savedIdentity, setFile } from './store'

type FS = Taro.FileSystemManager
interface Callbacks { success?: (res: any) => void, fail?: (res: any) => void, complete?: (res: any) => void }
interface Descriptor { path: string, id: string, position: number, read: boolean, write: boolean, append: boolean }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export function fileOperation (name: string, options: Callbacks, operation: () => any) {
  const handler = new MethodHandler({ ...options, name })
  // Callback exceptions must not be routed back through fail/complete.
  return Promise.resolve().then(operation).then(result => handler.success(result ?? {}), error => handler.fail({ errMsg: message(error) }))
}

function dispatch (name: string, options: Callbacks, operation: () => any) {
  fileOperation(name, options, operation).catch(error => console.error(error))
}

function stats (value: FileEntry): Taro.Stats {
  const directory = value.data === null
  return {
    mode: directory ? '040777' : '100666',
    size: directory ? 0 : bytes(value).length,
    lastAccessedTime: value.modified,
    lastModifiedTime: value.modified,
    isDirectory: () => directory,
    isFile: () => !directory
  }
}

function mkdir (table: FileTable, path: string, recursive = false) {
  const key = pathName(path)
  if (table[key]) {
    if (recursive && table[key].data === null) return
    throw new Error('file already exists')
  }
  const parent = key.slice(0, key.lastIndexOf('/'))
  if (recursive && !table[parent]) mkdir(table, parent, true)
  entry(table, parent, true)
  table[key] = { data: null, mime: '', created: now(), modified: now() }
}

function decompress (data: Uint8Array, limit: number) {
  // The decoder requests growth even for metadata blocks it will skip.
  // Keep the fixed buffer. BrotliOutput.write checks pos + count against its
  // capacity on each actual write, including the final partial block.
  const buffer = new Uint8Array(limit)
  const output = new BrotliOutput(buffer)
  Object.defineProperty(output, 'buffer', {
    set () { /* Ignore speculative growth. */ },
    get: () => buffer
  })
  BrotliDecompress(new BrotliInput(data), output)
  return output.buffer.subarray(0, output.pos)
}

function zipEntries (data: Uint8Array) {
  let total = 0
  // fflate uses the declared size as a hard output boundary. Decode deflated
  // entries with one extra byte so a truncated result cannot look complete.
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)
  let end = data.length - 22
  while (end >= 0 && data.length - end <= 65558 && u32(end) !== 0x06054b50) end--
  if (end < 0 || data.length - end > 65558) throw new Error('invalid ZIP directory')
  // A locator cannot overlap the classic central directory's extra fields.
  const directoryEnd = u32(end + 16) + u32(end + 12)
  if (directoryEnd !== end && end >= 20 && u32(end - 20) === 0x07064b50) throw new Error('ZIP64 is unsupported on H5')
  let cursor = u32(end + 16)
  const files: Record<string, Uint8Array> = Object.create(null)
  unzipSync(data, {
    filter: file => {
      // Reject traversal, absolute paths and Windows paths before decompression.
      if (!file.name || file.name.startsWith('/') || file.name.includes('\\') || file.name.includes('\0') || file.name.split('/').includes('..') || /^[a-z]:/i.test(file.name)) throw new Error('unsafe ZIP entry path')
      if (file.compression === 0 && file.size !== file.originalSize) throw new Error('invalid stored ZIP entry size')
      total += file.compression === 0 ? file.size : file.originalSize
      if (!Number.isSafeInteger(total) || total > MAX_FILE_SIZE) throw new Error('ZIP exceeds H5 size limit (4 MiB)')
      if (u32(cursor) !== 0x02014b50 || file.name in files) throw new Error('invalid ZIP entry')
      const local = u32(cursor + 42)
      cursor += 46 + u16(cursor + 28) + u16(cursor + 30) + u16(cursor + 32)
      if (u32(local) !== 0x04034b50) throw new Error('invalid ZIP header')
      const start = local + 30 + u16(local + 26) + u16(local + 28)
      if (start + file.size > data.length) throw new Error('invalid ZIP entry size')
      const compressed = data.subarray(start, start + file.size)
      if (file.compression === 0) files[file.name] = compressed.slice()
      else if (file.compression === 8) {
        const result = inflateSync(compressed, { out: new Uint8Array(file.originalSize + 1) })
        if (result.length !== file.originalSize) throw new Error('invalid ZIP output size')
        files[file.name] = result
      } else throw new Error('unsupported ZIP compression')
      return false
    }
  })
  if (Object.keys(files).length !== u16(end + 10)) throw new Error('invalid ZIP entry count')
  return files
}

export class H5FileSystemManager implements FS {
  private descriptors = new Map<string, Descriptor>()
  private nextDescriptor = 0

  private descriptor (fd: string, permission?: 'read' | 'write') {
    const descriptor = this.descriptors.get(fd)
    if (!descriptor) throw new Error('bad file descriptor')
    if (load()[descriptor.path]?.id !== descriptor.id) {
      this.descriptors.delete(fd)
      throw new Error('bad file descriptor')
    }
    if (permission && !descriptor[permission]) throw new Error('permission denied')
    return descriptor
  }

  accessSync (path: string) { entry(load(), path) }
  mkdirSync (dirPath: string, recursive = false) { const table = load(); mkdir(table, dirPath, recursive); commit(table) }
  readdirSync (dirPath: string) {
    const table = load()
    const { key } = entry(table, dirPath, true)
    return Object.keys(table).filter(path => path.startsWith(key + '/') && !path.slice(key.length + 1).includes('/')).map(path => path.slice(key.length + 1)).sort()
  }

  readFileSync (filePath: string, encoding?: keyof Taro.FileSystemManager.Encoding, position?: number, length?: number) {
    return decode(slice(readSync(filePath).data, position, length), encoding)
  }

  writeFileSync (filePath: string, data: string | ArrayBuffer, encoding?: keyof Taro.FileSystemManager.Encoding) {
    const table = load()
    setFile(table, filePath, encode(data, encoding))
    commit(table)
  }

  appendFileSync (filePath: string, data: string | ArrayBuffer, encoding?: keyof Taro.FileSystemManager.Encoding) {
    const table = load()
    const old = entry(table, filePath, false).value
    const previous = bytes(old)
    const addition = encode(data, encoding)
    if (previous.length + addition.length > MAX_FILE_SIZE) throw new Error('file exceeds H5 size limit (4 MiB)')
    const joined = new Uint8Array(previous.length + addition.length)
    joined.set(previous); joined.set(addition, previous.length)
    setFile(table, filePath, joined, old.mime)
    commit(table)
  }

  copyFileSync (srcPath: string, destPath: string) {
    const source = readSync(srcPath)
    const table = load()
    setFile(table, destPath, source.data, source.mime)
    commit(table)
  }

  unlinkSync (filePath: string) {
    const table = load()
    const { key } = entry(table, filePath, false)
    delete table[key]
    commit(table)
  }

  rmdirSync (dirPath: string, recursive = false) {
    const table = load()
    const { key } = entry(table, dirPath, true)
    if (key === '/usr') throw new Error('cannot remove user directory')
    const children = Object.keys(table).filter(path => path.startsWith(key + '/'))
    if (children.length && !recursive) throw new Error('directory not empty')
    for (const child of children) delete table[child]
    delete table[key]
    commit(table)
  }

  renameSync (oldPath: string, newPath: string) {
    const table = load()
    const { key } = entry(table, oldPath)
    const target = locate(table, newPath)
    if (key === target) return
    if (key === '/usr' || target === '/usr' || target.startsWith(key + '/')) throw new Error('invalid rename target')
    entry(table, target.slice(0, target.lastIndexOf('/')), true)
    if (table[target]) {
      const sourceDirectory = table[key].data === null
      const targetDirectory = table[target].data === null
      if (sourceDirectory !== targetDirectory) throw new Error('source and destination types differ')
      if (Object.keys(table).some(path => path.startsWith(target + '/'))) throw new Error('destination directory not empty')
      delete table[target]
    }
    const moved = Object.keys(table).filter(path => path === key || path.startsWith(key + '/'))
    for (const path of moved) { table[target + path.slice(key.length)] = table[path]; delete table[path] }
    commit(table)
    this.descriptors.forEach(fd => { if (fd.path === key || fd.path.startsWith(key + '/')) fd.path = target + fd.path.slice(key.length) })
  }

  statSync (path: string, recursive = false): Taro.Stats | Record<string, Taro.Stats> {
    const table = load()
    const { key, value } = entry(table, path)
    if (!recursive || value.data !== null) return stats(value)
    const result: Record<string, Taro.Stats> = Object.create(null)
    for (const child of Object.keys(table)) if (child.startsWith(key + '/')) result[child.slice(key.length + 1)] = stats(table[child])
    return result
  }

  truncateSync ({ filePath, length = 0 }: Taro.FileSystemManager.TruncateSyncOption) {
    const table = load()
    const old = entry(table, filePath, false).value
    const size = integer(length, 'length')
    if (size > MAX_FILE_SIZE) throw new Error('file exceeds H5 size limit (4 MiB)')
    const next = new Uint8Array(size)
    next.set(bytes(old).subarray(0, size))
    setFile(table, filePath, next, old.mime)
    commit(table)
  }

  openSync ({ filePath, flag = 'r' }: Taro.FileSystemManager.OpenSyncOption) {
    if (!['a', 'ax', 'a+', 'ax+', 'as', 'as+', 'r', 'r+', 'w', 'wx', 'w+', 'wx+'].includes(flag)) throw new Error('invalid file flag')
    const table = load()
    const path = locate(table, filePath)
    const existing = table[path]
    if (existing?.data === null) throw new Error('illegal operation on a directory')
    if (flag.includes('x') && existing) throw new Error('file already exists')
    if (flag.startsWith('r') && !existing) throw new Error('no such file or directory')
    if (flag.startsWith('w') || (!existing && flag.startsWith('a'))) { setFile(table, path, new Uint8Array()); commit(table) }
    if (!table[path].id) { table[path].id = fileIdentity(); commit(table) }
    const fd = String(++this.nextDescriptor)
    this.descriptors.set(fd, { path, id: table[path].id!, position: 0, read: flag.startsWith('r') || flag.includes('+'), write: !flag.startsWith('r') || flag.includes('+'), append: flag.startsWith('a') })
    return fd
  }

  closeSync ({ fd }: Taro.FileSystemManager.CloseSyncOption) { this.descriptor(fd); this.descriptors.delete(fd) }
  fstatSync ({ fd }: Taro.FileSystemManager.FstatSyncOption) { return stats(entry(load(), this.descriptor(fd).path).value) }
  ftruncateSync ({ fd, length }: Taro.FileSystemManager.FtruncateSyncOption) { this.truncateSync({ filePath: this.descriptor(fd, 'write').path, length }) }

  readSync (option: Taro.FileSystemManager.ReadSyncOption) {
    const fd = this.descriptor(option.fd, 'read')
    if (!(isArrayBuffer(option.arrayBuffer))) throw new Error('arrayBuffer must be an ArrayBuffer')
    const offset = integer(option.offset, 'offset')
    const length = integer(option.length, 'length')
    if (offset + length > option.arrayBuffer.byteLength) throw new RangeError('buffer range is invalid')
    const position = integer(option.position, 'position', fd.position)
    const data = bytes(entry(load(), fd.path, false).value)
    const part = data.subarray(position, position + length)
    new Uint8Array(option.arrayBuffer).set(part, offset)
    if (option.position == null) fd.position += part.length
    return { bytesRead: part.length, arrayBuffer: option.arrayBuffer }
  }

  writeSync (option: Taro.FileSystemManager.WriteSyncOption) {
    const fd = this.descriptor(option.fd, 'write')
    let data = encode(option.data, option.encoding)
    if (isArrayBuffer(option.data)) {
      const offset = integer(option.offset, 'offset')
      if (offset > data.length) throw new RangeError('buffer offset is invalid')
      const length = integer(option.length, 'length', data.length - offset)
      if (offset + length > data.length) throw new RangeError('buffer range is invalid')
      data = data.subarray(offset, offset + length)
    }
    const table = load()
    const old = entry(table, fd.path, false).value
    const previous = bytes(old)
    const position = fd.append ? previous.length : typeof option.position === 'number' ? integer(option.position, 'position') : fd.position
    if (data.length === 0) return { bytesWritten: 0 }
    if (position + data.length > MAX_FILE_SIZE) throw new Error('file exceeds H5 size limit (4 MiB)')
    const next = new Uint8Array(Math.max(previous.length, position + data.length))
    next.set(previous); next.set(data, position)
    setFile(table, fd.path, next, old.mime)
    commit(table)
    if (typeof option.position !== 'number' || fd.append) fd.position = position + data.length
    return { bytesWritten: data.length }
  }

  saveFileSync (tempFilePath: string, filePath?: string) {
    const source = readSync(tempFilePath)
    return this.saveData(tempFilePath, source, filePath)
  }

  private saveData (sourcePath: string, source: { data: Uint8Array, mime: string }, filePath?: string) {
    const table = load()
    const sourceKey = !isExternal(sourcePath) || savedIdentity(sourcePath) ? entry(table, sourcePath, false).key : undefined
    const target = filePath || `saved-${fileIdentity()}`
    const key = setFile(table, target, source.data, source.mime)
    const url = makeUrl(source.data, source.mime, savedIdentity(table[key].savedUrl || ''))
    table[key].savedUrl = url
    if (sourceKey && sourceKey !== key) delete table[sourceKey]
    commit(table)
    if (/^blob:/i.test(sourcePath)) URL.revokeObjectURL(sourcePath)
    return url
  }

  readCompressedFileSync (option: Taro.FileSystemManager.readCompressedFileSync.Option) {
    if (option.compressionAlgorithm !== 'br') throw new Error('compressionAlgorithm must be br')
    return decompress(readSync(option.filePath).data, MAX_FILE_SIZE).slice().buffer as ArrayBuffer
  }

  access (o: Parameters<FS['access']>[0]) { dispatch('access', o, () => { this.accessSync(o.path) }) }
  mkdir (o: Parameters<FS['mkdir']>[0]) { dispatch('mkdir', o, () => { this.mkdirSync(o.dirPath, o.recursive) }) }
  readdir (o: Parameters<FS['readdir']>[0]) { dispatch('readdir', o, () => ({ files: this.readdirSync(o.dirPath) })) }
  writeFile (o: Parameters<FS['writeFile']>[0]) { dispatch('writeFile', o, () => { this.writeFileSync(o.filePath, o.data, o.encoding) }) }
  appendFile (o: Parameters<FS['appendFile']>[0]) { dispatch('appendFile', o, () => { this.appendFileSync(o.filePath, o.data, o.encoding) }) }
  copyFile (o: Parameters<FS['copyFile']>[0]) { dispatch('copyFile', o, async () => { const source = await readAsync(o.srcPath); const table = load(); setFile(table, o.destPath, source.data, source.mime); commit(table) }) }
  unlink (o: Parameters<FS['unlink']>[0]) { dispatch('unlink', o, () => { this.unlinkSync(o.filePath) }) }
  rmdir (o: Parameters<FS['rmdir']>[0]) { dispatch('rmdir', o, () => { this.rmdirSync(o.dirPath, o.recursive) }) }
  rename (o: Parameters<FS['rename']>[0]) { dispatch('rename', o, () => { this.renameSync(o.oldPath, o.newPath) }) }
  stat (o: Parameters<FS['stat']>[0]) { dispatch('stat', o, () => ({ stats: this.statSync(o.path, o.recursive) })) }
  truncate (o: Parameters<FS['truncate']>[0]) { dispatch('truncate', o, () => { this.truncateSync(o) }) }
  open (o: Parameters<FS['open']>[0]) { dispatch('open', o, () => ({ fd: this.openSync(o) })) }
  close (o: Parameters<FS['close']>[0]) { dispatch('close', o, () => { this.closeSync(o) }) }
  fstat (o: Parameters<FS['fstat']>[0]) { dispatch('fstat', o, () => ({ stats: this.fstatSync(o) })) }
  ftruncate (o: Parameters<FS['ftruncate']>[0]) { dispatch('ftruncate', o, () => { this.ftruncateSync(o) }) }
  read (o: Parameters<FS['read']>[0]) { dispatch('read', o, () => this.readSync(o)) }
  write (o: Parameters<FS['write']>[0]) { dispatch('write', o, () => this.writeSync(o)) }
  readFile (o: Parameters<FS['readFile']>[0]) { dispatch('readFile', o, async () => ({ data: decode(slice((await readAsync(o.filePath)).data, o.position, o.length), o.encoding) })) }
  getFileInfo (o: Parameters<FS['getFileInfo']>[0]) { dispatch('getFileInfo', o, async () => { const { data } = await readAsync(o.filePath); return { size: data.length, digest: digest(data, o.digestAlgorithm) } }) }
  getSavedFileList (o: Parameters<FS['getSavedFileList']>[0] = {}) { dispatch('getSavedFileList', o, () => ({ fileList: Object.values(load()).filter(file => file.savedUrl).map(file => ({ filePath: file.savedUrl!, size: bytes(file).length, createTime: file.created })) })) }
  removeSavedFile (o: Parameters<FS['removeSavedFile']>[0]) { dispatch('removeSavedFile', o, () => { const table = load(); const file = entry(table, o.filePath, false); if (!file.value.savedUrl) throw new Error('not a saved file'); delete table[file.key]; commit(table) }) }
  saveFile (o: Parameters<FS['saveFile']>[0]) {
    dispatch('saveFile', o, () => {
      // Read and move local records in one synchronous section. A queued write
      // cannot be deleted after an awaited read of an older snapshot.
      if (!isExternal(o.tempFilePath) || /^data:/i.test(o.tempFilePath)) {
        return { savedFilePath: this.saveFileSync(o.tempFilePath, o.filePath) }
      }
      return readAsync(o.tempFilePath).then(source => ({ savedFilePath: this.saveData(o.tempFilePath, source, o.filePath) }))
    })
  }

  readCompressedFile (o: Parameters<FS['readCompressedFile']>[0]) {
    return fileOperation('readCompressedFile', o, async () => {
      if (o.compressionAlgorithm !== 'br') throw new Error('compressionAlgorithm must be br')
      return { data: decompress((await readAsync(o.filePath)).data, MAX_FILE_SIZE).slice().buffer }
    })
  }

  readZipEntry (o: Parameters<FS['readZipEntry']>[0]) {
    return fileOperation('readZipEntry', o, async () => {
      const zip = zipEntries((await readAsync(o.filePath)).data)
      const result: Record<string, { data?: string | ArrayBuffer, errMsg: string }> = Object.create(null)
      const requested = o.entries === 'all' ? Object.keys(zip).filter(path => !path.endsWith('/')).map(path => ({ path, encoding: o.encoding })) : o.entries
      if (!Array.isArray(requested)) throw new Error('entries must be all or an array')
      for (const item of requested) {
        try {
          if (!Object.prototype.hasOwnProperty.call(zip, item.path)) throw new Error('file not found in ZIP')
          result[item.path] = { data: decode(slice(zip[item.path], 'position' in item ? item.position : undefined, 'length' in item ? item.length : undefined), item.encoding), errMsg: 'readZipEntry:ok' }
        } catch (error) { result[item.path] = { errMsg: `readZipEntry:fail ${message(error)}` } }
      }
      return { entries: result }
    })
  }

  unzip (o: Parameters<FS['unzip']>[0]) {
    dispatch('unzip', o, async () => {
      const zip = zipEntries((await readAsync(o.zipFilePath)).data)
      const table = load()
      const target = pathName(o.targetPath)
      entry(table, target, true)
      for (const [path, data] of Object.entries(zip)) {
        const dest = `${target}/${path}`
        const parent = dest.slice(0, dest.lastIndexOf('/'))
        if (!table[pathName(parent)]) mkdir(table, parent, true)
        if (path.endsWith('/')) { if (!table[pathName(dest)]) mkdir(table, dest, true) } else setFile(table, dest, data)
      }
      commit(table)
    })
  }
}

let manager: H5FileSystemManager | undefined
export const getFileSystemManager: typeof Taro.getFileSystemManager = () => {
  manager ??= new H5FileSystemManager()
  return manager
}

// Reuse the manager's behavior without exposing its callback-only contract to
// Promise-based top-level APIs. User callbacks are dispatched by the outer API.
export function forwardFileOperation (name: 'saveFile' | 'removeSavedFile' | 'getSavedFileList' | 'getFileInfo', options: Callbacks & Record<string, any> = {}) {
  return fileOperation(name, options, () => new Promise((resolve, reject) => {
    const method = getFileSystemManager()[name] as (options: any) => void
    method.call(getFileSystemManager(), {
      ...options,
      complete: undefined,
      success: resolve,
      fail: error => reject(new Error(error.errMsg.replace(/^[^:]+:fail\s*/, '')))
    })
  }))
}
