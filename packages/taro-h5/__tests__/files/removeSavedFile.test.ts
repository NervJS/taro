import { TextDecoder, TextEncoder } from 'node:util'

import { getFileSystemManager, removeSavedFile } from '@tarojs/taro-h5'

Object.assign(global, { TextEncoder, TextDecoder })
beforeEach(() => localStorage.clear())
afterEach(() => jest.restoreAllMocks())

it('removes a saved file and prevents subsequent file API reads', async () => {
  const fs = getFileSystemManager()
  fs.writeFileSync('temporary', 'abc')
  const path = fs.saveFileSync('temporary')
  const success = jest.fn()
  const complete = jest.fn()
  await expect(removeSavedFile({ filePath: path, success, complete })).resolves.toEqual({ errMsg: 'removeSavedFile:ok' })
  expect(success).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
  expect(() => fs.readFileSync(path)).toThrow('no such file')
  await expect(removeSavedFile({ filePath: path })).rejects.toMatchObject({ errMsg: expect.stringContaining('removeSavedFile:fail') })
})

it('does not delete ordinary unsaved files', async () => {
  const fs = getFileSystemManager()
  fs.writeFileSync('ordinary', 'retain')
  const fail = jest.fn()
  const complete = jest.fn()
  const result = await removeSavedFile({ filePath: 'ordinary', fail, complete })
  expect(result.errMsg).toBe('removeSavedFile:fail not a saved file')
  expect(fs.readFileSync('ordinary', 'utf8')).toBe('retain')
  expect(fail).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
})
