import { TextDecoder, TextEncoder } from 'node:util'

import { getFileSystemManager, getSavedFileInfo } from '@tarojs/taro-h5'

Object.assign(global, { TextEncoder, TextDecoder })
beforeEach(() => localStorage.clear())
afterEach(() => jest.restoreAllMocks())

it('returns creation time and byte size for a saved empty file', async () => {
  const fs = getFileSystemManager()
  fs.writeFileSync('temporary', '')
  const path = fs.saveFileSync('temporary')
  const success = jest.fn()
  const complete = jest.fn()
  const result = await getSavedFileInfo({ filePath: path, success, complete })
  expect(result).toEqual({ errMsg: 'getSavedFileInfo:ok', size: 0, createTime: expect.any(Number) })
  expect(result.createTime).toBeLessThanOrEqual(Date.now() / 1000)
  expect(success).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
})

it('rejects missing and unsaved files without fabricating metadata', async () => {
  const fs = getFileSystemManager()
  fs.writeFileSync('ordinary', 'abc')
  await expect(getSavedFileInfo({ filePath: 'missing' })).rejects.toMatchObject({ errMsg: expect.stringContaining('getSavedFileInfo:fail') })
  const fail = jest.fn()
  const complete = jest.fn()
  const result = await getSavedFileInfo({ filePath: 'ordinary', fail, complete })
  expect(result.errMsg).toBe('getSavedFileInfo:fail not a saved file')
  expect(fail).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
})
