import * as FileSystem from 'expo-file-system'

import { getSavedFileList } from '../src/lib/file'

jest.mock('expo-file-system', () => ({
  documentDirectory: 'file:///docs/',
  readDirectoryAsync: jest.fn(),
  getInfoAsync: jest.fn()
}))

describe('getSavedFileList', () => {
  test('lists the saved files once their info has been read', async () => {
    const entries = {
      'a.png': { exists: true, isDirectory: false, uri: 'file:///docs/a.png', size: 10, modificationTime: 1 },
      'b.txt': { exists: true, isDirectory: false, uri: 'file:///docs/b.txt', size: 20, modificationTime: 2 },
      nested: { exists: true, isDirectory: true, uri: 'file:///docs/nested', size: 0, modificationTime: 3 }
    }
    ;(FileSystem.readDirectoryAsync as jest.Mock).mockResolvedValue(Object.keys(entries))
    // Like the native module, file info arrives on a later turn of the event loop.
    ;(FileSystem.getInfoAsync as jest.Mock).mockImplementation(
      (uri: string) => new Promise(resolve => setTimeout(() => resolve(entries[uri.replace('file:///docs/', '')]), 0))
    )
    const success = jest.fn()

    const res = await getSavedFileList({ success })

    const expected = [
      { filePath: 'file:///docs/a.png', size: 10, createTime: 1 },
      { filePath: 'file:///docs/b.txt', size: 20, createTime: 2 }
    ]
    expect(res.fileList).toEqual(expected)
    expect(success.mock.calls[0][0].fileList).toEqual(expected)
  })
})
