import { TextDecoder, TextEncoder } from 'node:util'

import { getFileSystemManager, saveFileToDisk } from '@tarojs/taro-h5'

Object.assign(global, { TextEncoder, TextDecoder })
beforeEach(() => localStorage.clear())
afterEach(() => jest.restoreAllMocks())

it('downloads a saved H5 file by its persistent URL', async () => {
  const fs = getFileSystemManager()
  fs.writeFileSync('temporary', 'saved content')
  const path = fs.saveFileSync('temporary')
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const result = await saveFileToDisk({ filePath: path })
  expect(result.errMsg).toBe('saveFileToDisk:ok')
  expect((click.mock.instances[0] as HTMLAnchorElement).href).toBe(path)
  expect((click.mock.instances[0] as HTMLAnchorElement).hasAttribute('download')).toBe(true)
})

it('downloads current content when an older saved URL is used after overwrite', async () => {
  const fs = getFileSystemManager()
  fs.writeFileSync('temporary', 'old content')
  const oldUrl = fs.saveFileSync('temporary')
  fs.writeFileSync(oldUrl, 'updated content')
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const result = await saveFileToDisk({ filePath: oldUrl })
  expect(result.errMsg).toBe('saveFileToDisk:ok')
  const href = (click.mock.instances[0] as HTMLAnchorElement).href
  expect(href).not.toBe(oldUrl)
  expect(href).toContain(Buffer.from('updated content').toString('base64'))
  expect(href.endsWith(oldUrl.slice(oldUrl.indexOf('#taro-saved-')))).toBe(true)
})

it('rejects a deleted or fabricated saved URL and arbitrary data URLs', async () => {
  const fs = getFileSystemManager()
  fs.writeFileSync('temporary', 'saved content')
  const path = fs.saveFileSync('temporary')
  await new Promise<void>((resolve, reject) => fs.removeSavedFile({ filePath: path, success: () => resolve(), fail: reject }))
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await expect(saveFileToDisk({ filePath: path })).rejects.toMatchObject({ errMsg: expect.stringContaining('fail') })
  await expect(saveFileToDisk({ filePath: 'data:text/plain,forged#taro-saved-fake' })).rejects.toMatchObject({ errMsg: expect.stringContaining('fail') })
  await expect(saveFileToDisk({ filePath: 'data:text/html,<script>alert(1)</script>' })).rejects.toMatchObject({ errMsg: expect.stringContaining('fail') })
  expect(click).not.toHaveBeenCalled()
})
