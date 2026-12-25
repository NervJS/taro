import { TextDecoder, TextEncoder } from 'node:util'

import { getFileSystemManager, getSavedFileList } from '@tarojs/taro-h5'

Object.assign(global, { TextEncoder, TextDecoder })
beforeEach(() => localStorage.clear())
afterEach(() => jest.restoreAllMocks())

it('lists only saved files with byte sizes and creation timestamps', async () => {
  const fs = getFileSystemManager()
  fs.mkdirSync('directory')
  fs.writeFileSync('unsaved', 'not listed')
  fs.writeFileSync('temporary', '你好')
  const saved = fs.saveFileSync('temporary')
  const success = jest.fn()
  const complete = jest.fn()
  const result = await getSavedFileList({ success, complete })
  expect(result.fileList).toEqual([{ filePath: saved, size: 6, createTime: expect.any(Number) }])
  expect(result.fileList[0].createTime).toBeLessThanOrEqual(Date.now() / 1000)
  expect(success).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
  result.fileList.length = 0
  expect((await getSavedFileList()).fileList).toHaveLength(1)
})

it('returns an empty list and reports storage access failures', async () => {
  expect((await getSavedFileList()).fileList).toEqual([])
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage blocked') })
  await expect(getSavedFileList()).rejects.toMatchObject({ errMsg: 'getSavedFileList:fail storage blocked' })
  const fail = jest.fn()
  const complete = jest.fn()
  await getSavedFileList({ fail, complete })
  expect(fail).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
})
