import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { rollup } from 'rollup'
import { expect, test } from 'vitest'

import { getMaxParallelFileOps } from '../../src/harmony/parallelFileOps'

test('respects explicitly configured file operation limits', () => {
  expect(getMaxParallelFileOps(20, 30)).toBe(20)
  expect(getMaxParallelFileOps(64, 8)).toBe(64)
  expect(getMaxParallelFileOps(1200, 30)).toBe(1200)
  expect(getMaxParallelFileOps(0, 30)).toBe(0)
})

test('scales the default limit with page count', () => {
  // 小项目取下限，避免 fd 受限环境 EMFILE
  expect(getMaxParallelFileOps(undefined, 8)).toBe(64)
  // 页面数 + 余量，保证嵌套 load 不死锁
  expect(getMaxParallelFileOps(undefined, 50)).toBe(74)
  // 超大项目收敛到上限
  expect(getMaxParallelFileOps(undefined, 2000)).toBe(1024)
})

test('supports nested load hooks for large page graphs', async () => {
  const pageCount = 80
  const bundle = await rollup({
    input: 'entry',
    maxParallelFileOps: getMaxParallelFileOps(undefined, pageCount),
    plugins: [
      {
        name: 'nested-load-repro',
        resolveId (source) {
          return source
        },
        async load (id) {
          if (id === 'entry') {
            await Promise.all(
              Array.from({ length: pageCount }, (_, index) =>
                this.load({ id: `page-${index}` })
              )
            )
            return 'export default 1'
          }

          if (/^page-\d+$/.test(id)) {
            await this.load({ id: `${id}-dependency` })
            return 'export default 1'
          }

          if (id.endsWith('-dependency')) {
            return 'export default 1'
          }
        },
      },
    ],
  })

  try {
    await expect(bundle.generate({ format: 'es' })).resolves.toBeDefined()
  } finally {
    await bundle.close()
  }
})

// 回归：默认并发过高时（旧实现强制 1000），fd 受限环境（ulimit -n 256）批量打开文件会 EMFILE。
// 该测试在受限 fd 的子进程中，按默认并发分批读取 400 个真实文件，复现评审报告的构建失败场景。
const supportsUlimit = process.platform !== 'win32' && (() => {
  try {
    return execFileSync('sh', ['-c', 'ulimit -n 256 && echo ok'], { encoding: 'utf8' }).trim() === 'ok'
  } catch {
    return false
  }
})()

test.skipIf(!supportsUlimit)('avoids exhausting file descriptors on limited-fd systems', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-parallel-file-ops-'))
  const script = path.join(dir, 'read-all.js')
  const fileCount = 400
  try {
    for (let i = 0; i < fileCount; i++) {
      fs.writeFileSync(path.join(dir, `file-${i}.txt`), `content-${i}`)
    }
    fs.writeFileSync(script, `
const fs = require('node:fs/promises')
const path = require('node:path')
const limit = Number(process.argv[2])
const dir = process.argv[3]
const total = Number(process.argv[4])
;(async () => {
  let next = 0
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < total) {
      const i = next++
      await fs.readFile(path.join(dir, 'file-' + i + '.txt'))
    }
  }))
})().then(() => process.exit(0), (err) => {
  console.error(err.code || err.message)
  process.exit(1)
})
`)
    const result = spawnSync('sh', ['-c', `ulimit -n 256 && node ${JSON.stringify(script)} ${getMaxParallelFileOps(undefined, 8)} ${JSON.stringify(dir)} ${fileCount}`], { encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
