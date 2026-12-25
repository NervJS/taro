import { TextDecoder, TextEncoder } from 'node:util'

import { getFileSystemManager, saveFile } from '@tarojs/taro-h5'

import type Taro from '@tarojs/api'

Object.assign(global, { TextEncoder, TextDecoder })
beforeEach(() => localStorage.clear())
afterEach(() => jest.restoreAllMocks())

it('moves a temporary file, persists it and dispatches callbacks once', async () => {
  const fs = getFileSystemManager()
  fs.writeFileSync('temporary', '你好')
  const success = jest.fn()
  const complete = jest.fn()
  const fail = jest.fn()
  const result = await saveFile({ tempFilePath: 'temporary', success, complete, fail })
  expect(result.errMsg).toBe('saveFile:ok')
  expect('savedFilePath' in result).toBe(true)
  const path = (result as Taro.saveFile.SuccessCallbackResult).savedFilePath
  expect(fs.readFileSync(path, 'utf8')).toBe('你好')
  expect(() => fs.accessSync('temporary')).toThrow('no such file')
  expect(success).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
  expect(fail).not.toHaveBeenCalled()
})

it('keeps the temporary file intact when persistence fails', async () => {
  const fs = getFileSystemManager()
  fs.writeFileSync('temporary', 'original')
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota exceeded') })
  const fail = jest.fn()
  const complete = jest.fn()
  const result = await saveFile({ tempFilePath: 'temporary', fail, complete })
  expect(result.errMsg).toBe('saveFile:fail quota exceeded')
  expect(fs.readFileSync('temporary', 'utf8')).toBe('original')
  expect(fail).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
})

it('rejects an unreadable source without callbacks', async () => {
  await expect(saveFile({ tempFilePath: 'missing' })).rejects.toMatchObject({ errMsg: expect.stringContaining('saveFile:fail no such file') })
})
