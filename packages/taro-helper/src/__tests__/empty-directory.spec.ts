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

  it('resets lastIndex for global regexp excludes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-empty-'))
    fs.writeFileSync(path.join(root, 'keep1.txt'), '1')
    fs.writeFileSync(path.join(root, 'keep2.txt'), '2')
    fs.writeFileSync(path.join(root, 'del.txt'), '3')

    emptyDirectory(root, { excludes: [/keep/g] })

    expect(fs.existsSync(path.join(root, 'keep1.txt'))).toBe(true)
    expect(fs.existsSync(path.join(root, 'keep2.txt'))).toBe(true)
    expect(fs.existsSync(path.join(root, 'del.txt'))).toBe(false)

    fs.rmSync(root, { recursive: true, force: true })
  })

  it('does not mutate frozen non-global regexp excludes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-empty-'))
    fs.mkdirSync(path.join(root, 'cache'))
    fs.writeFileSync(path.join(root, 'cache', 'keep.txt'), 'keep')
    fs.writeFileSync(path.join(root, 'stale.txt'), 'stale')

    const excludes = Object.freeze(/cache$/) as RegExp;
    expect(() => emptyDirectory(root, { excludes })).not.toThrow()

    expect(fs.existsSync(path.join(root, 'cache', 'keep.txt'))).toBe(true)
    expect(fs.existsSync(path.join(root, 'stale.txt'))).toBe(false)

    fs.rmSync(root, { recursive: true, force: true })
  })
})
