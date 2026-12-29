import { TextDecoder, TextEncoder } from 'node:util'

import { getFileInfo, getFileSystemManager } from '@tarojs/taro-h5'

Object.assign(global, { TextEncoder, TextDecoder })
beforeEach(() => localStorage.clear())
afterEach(() => jest.restoreAllMocks())

it.each([
  ['abc', 'md5', '900150983cd24fb0d6963f7d28e17f72', 3],
  ['abc', 'sha1', 'a9993e364706816aba3e25717850c26c9cd0d89d', 3],
  ['', 'md5', 'd41d8cd98f00b204e9800998ecf8427e', 0],
])('computes the %s / %s digest and actual byte size', async (data, digestAlgorithm, digest, size) => {
  const fs = getFileSystemManager()
  fs.writeFileSync('file', String(data))
  const result = await getFileInfo({ filePath: 'file', digestAlgorithm: digestAlgorithm as 'md5' | 'sha1' })
  expect(result).toEqual({ errMsg: 'getFileInfo:ok', digest, size })
})

it('uses MD5 by default and reads ordinary data URLs without storage access', async () => {
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage blocked') })
  const success = jest.fn()
  const complete = jest.fn()
  const result = await getFileInfo({ filePath: 'data:text/plain;base64,YWJj', success, complete })
  expect(result).toMatchObject({ size: 3, digest: '900150983cd24fb0d6963f7d28e17f72' })
  expect(success).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
})

it('reports missing files and invalid algorithms through the failure path', async () => {
  await expect(getFileInfo({ filePath: 'missing' })).rejects.toMatchObject({ errMsg: expect.stringContaining('getFileInfo:fail') })
  const fail = jest.fn()
  const complete = jest.fn()
  const result = await getFileInfo({ filePath: 'data:,abc', digestAlgorithm: 'wrong' as any, fail, complete })
  expect(result.errMsg).toBe('getFileInfo:fail digestAlgorithm must be md5 or sha1')
  expect(fail).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
})

it.each([
  ['data:application/octet-stream,%FF', 1, '00594fd4f42ba43fc1ca0427a0576295'],
  ['data:text/plain;base64,YQ', 1, '0cc175b9c0f1b6a831c399e269772661'],
  ['data:text/plain;base64,YQ%3D%3D', 1, '0cc175b9c0f1b6a831c399e269772661'],
  ['DATA:text/plain;BASE64,YQ', 1, '0cc175b9c0f1b6a831c399e269772661'],
])('matches browser byte decoding for %s', async (filePath, size, digest) => {
  await expect(getFileInfo({ filePath: String(filePath) })).resolves.toEqual({
    errMsg: 'getFileInfo:ok', size, digest,
  })
})

it('reads current content through an original saved URL after a write', async () => {
  const fs = getFileSystemManager()
  const path = fs.saveFileSync('data:text/plain,abc')
  fs.appendFileSync(path, 'd')
  await expect(getFileInfo({ filePath: path })).resolves.toMatchObject({ size: 4 })
})
