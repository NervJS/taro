import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { rollup } from 'rollup'
import { expect, test } from 'vitest'

import harmonyConfig from '../../src/harmony/config'
import { getBuildEntryCount, getMaxParallelFileOps } from '../../src/harmony/parallelFileOps'

test('respects explicitly configured file operation limits', () => {
  expect(getMaxParallelFileOps(20, 30)).toBe(20)
  expect(getMaxParallelFileOps(64, 8)).toBe(64)
  expect(getMaxParallelFileOps(1200, 30)).toBe(1200)
  expect(getMaxParallelFileOps(0, 30)).toBe(0)
})

test('scales the default limit with entry count', () => {
  // 入口数 + 余量，保证嵌套 load 不死锁，同时给进程自身留出文件描述符
  expect(getMaxParallelFileOps(undefined, 8)).toBe(32)
  expect(getMaxParallelFileOps(undefined, 64)).toBe(88)
  // 超大项目收敛到上限
  expect(getMaxParallelFileOps(undefined, 2000)).toBe(1024)
})

test('counts components as build entries in component build mode', () => {
  const components = Array.from({ length: 64 }, (_, i) => ({ name: `comp-${i}` }))
  const pages = Array.from({ length: 30 }, (_, i) => ({ name: `page-${i}`, isNative: false }))

  // isBuildNativeComp 模式下 getPages() 返回空数组，入口来自 components
  expect(getBuildEntryCount({ taroConfig: { isBuildNativeComp: true }, pages: [], components })).toBe(64)
  expect(getBuildEntryCount({ taroConfig: { isBuildNativeComp: false }, pages, components: [] })).toBe(30)
})

test('excludes native pages that never nest load hooks', () => {
  const pages = [
    ...Array.from({ length: 8 }, (_, i) => ({ name: `page-${i}`, isNative: false })),
    ...Array.from({ length: 250 }, (_, i) => ({ name: `ets-${i}`, isNative: true })),
  ]
  expect(getBuildEntryCount({ taroConfig: {}, pages, components: [] })).toBe(8)
})

function createFakeViteCompilerContext (options: { isBuildNativeComp?: boolean, pageCount?: number, nativePageCount?: number, componentCount?: number }) {
  const { isBuildNativeComp = false, pageCount = 0, nativePageCount = 0, componentCount = 0 } = options
  return {
    cwd: '/tmp/app',
    taroConfig: {
      sourceRoot: 'src',
      outputRoot: 'dist',
      isWatch: false,
      isBuildNativeComp,
      fileType: { script: '.ets' },
      entry: { app: ['src/app.ts'] },
      designWidth: 750,
      framework: 'react',
      postcss: { pxtransform: { config: {} } },
    },
    app: { config: { appId: 'test' } },
    pages: [
      ...Array.from({ length: pageCount }, (_, i) => ({ name: `page-${i}`, scriptPath: `/tmp/app/src/page-${i}.ts`, isNative: false })),
      ...Array.from({ length: nativePageCount }, (_, i) => ({ name: `ets-${i}`, scriptPath: `/tmp/app/src/ets-${i}.ets`, isNative: true })),
    ],
    components: Array.from({ length: componentCount }, (_, i) => ({ name: `comp-${i}`, scriptPath: `/tmp/app/src/comp-${i}.ts` })),
    nativeComponents: new Map(),
    loaderMeta: {},
    getScriptPath: (name: string) => name,
    getTargetFilePath: (name: string, ext: string) => name + ext,
  }
}

async function resolveHarmonyMaxParallelFileOps (context: ReturnType<typeof createFakeViteCompilerContext>, userConfig = {}) {
  const plugin = harmonyConfig(context as never)
  const resolved = await (Array.isArray(plugin) ? plugin[0] : plugin).config(userConfig as never) as {
    build: { rollupOptions: { maxParallelFileOps: number } }
  }
  return resolved.build.rollupOptions.maxParallelFileOps
}

test('wires the computed limit into the harmony build config', async () => {
  // 组件构建：64 个组件入口需要 88 个槽位（64 + 24），固定 64 会死锁
  await expect(resolveHarmonyMaxParallelFileOps(createFakeViteCompilerContext({ isBuildNativeComp: true, componentCount: 64 }))).resolves.toBe(88)
  // 页面构建：按页面数计算
  await expect(resolveHarmonyMaxParallelFileOps(createFakeViteCompilerContext({ pageCount: 50 }))).resolves.toBe(74)
  // 原生 ETS 页面不计入：8 个普通页面 + 250 个原生页面 → 32
  await expect(resolveHarmonyMaxParallelFileOps(createFakeViteCompilerContext({ pageCount: 8, nativePageCount: 250 }))).resolves.toBe(32)
  // 用户显式配置不被覆盖
  await expect(
    resolveHarmonyMaxParallelFileOps(
      createFakeViteCompilerContext({ isBuildNativeComp: true, componentCount: 64 }),
      { build: { rollupOptions: { maxParallelFileOps: 64 } } }
    )
  ).resolves.toBe(64)
  // 兼容 Rollup 3 弃用别名 maxParallelFileReads（仅配置旧字段时生效）
  await expect(
    resolveHarmonyMaxParallelFileOps(
      createFakeViteCompilerContext({ pageCount: 8 }),
      { build: { rollupOptions: { maxParallelFileReads: 20 } } }
    )
  ).resolves.toBe(20)
  // 新旧字段同时配置时以 maxParallelFileOps 为准
  await expect(
    resolveHarmonyMaxParallelFileOps(
      createFakeViteCompilerContext({ pageCount: 8 }),
      { build: { rollupOptions: { maxParallelFileOps: 33, maxParallelFileReads: 20 } } }
    )
  ).resolves.toBe(33)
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

test('supports nested load hooks across many component entries', async () => {
  // 组件构建模式的结构：每个入口模块的 load 内嵌套 this.load()（collectedDeps）
  const entryCount = 64
  const bundle = await rollup({
    input: Array.from({ length: entryCount }, (_, index) => `entry-${index}`),
    maxParallelFileOps: getMaxParallelFileOps(undefined, entryCount),
    plugins: [
      {
        name: 'nested-load-repro',
        resolveId (source) {
          return source
        },
        async load (id) {
          if (/^entry-\d+$/.test(id)) {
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
    // 通过位置参数传路径，避免 shell 展开路径中的特殊字符
    const result = spawnSync('sh', [
      '-c', 'ulimit -n 256 && exec "$@"', 'sh',
      process.execPath, script,
      String(getMaxParallelFileOps(undefined, 8)), dir, String(fileCount),
    ], { encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
