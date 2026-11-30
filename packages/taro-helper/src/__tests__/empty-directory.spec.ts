import fs from 'fs'
import os from 'os'
import path from 'path'
import { emptyDirectory } from '../utils'

describe('emptyDirectory', () => {
  it('keeps excluded files in nested directories', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-empty-'))
    fs.mkdirSync(path.join(root, 'a'))
    fs.writeFileSync(path.join(root, 'a', 'keep.txt'), 'keep')
    fs.writeFileSync(path.join(root, 'a', 'del.txt'), 'del')
    fs.writeFileSync(path.join(root, 'top.txt'), 'top')

    emptyDirectory(root, { excludes: ['keep.txt'] })

    expect(fs.existsSync(path.join(root, 'a', 'keep.txt'))).toBe(true)
    expect(fs.existsSync(path.join(root, 'a', 'del.txt'))).toBe(false)
    expect(fs.existsSync(path.join(root, 'top.txt'))).toBe(false)
    // Keep the ancestor directory because it still contains the excluded file.
    expect(fs.existsSync(path.join(root, 'a'))).toBe(true)

    fs.rmSync(root, { recursive: true, force: true })
  })
})
