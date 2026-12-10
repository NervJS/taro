import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { AsyncSeriesHook } from 'tapable'
import { describe, expect, it, vi } from 'vitest'

import { runMiniBuild } from '../../taro-runner-utils/src/bundler/runner'

function createWatchingCompiler () {
  let callback: (error: Error | null, stats: any) => Promise<void>
  const compiler = {
    hooks: { watchRun: new AsyncSeriesHook(['compiler']) },
    watch (_options: any, handler: typeof callback) { callback = handler },
  }
  return { compiler, complete: (stats: any) => callback(null, stats) }
}

const stats = (round: number) => ({ round, hasErrors: () => false })

describe('shared runtime watch ordering', () => {
  it('waits for the runtime child build before the next main compilation emits its business entry', async () => {
    const output = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-watch-order-'))
    const file = path.join(output, 'taro-shared-sync.js')
    fs.writeFileSync(file, 'previous framework')
    const { compiler, complete } = createWatchingCompiler()
    let mainRuns = 0
    compiler.hooks.watchRun.tap('ReadBusinessConfig', () => { mainRuns++ })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const conflict = new Error('business sync-core target conflict')
    const onBuildFinish = vi.fn()
    const build = runMiniBuild({
      config: { isWatch: true, onBuildFinish },
      bundlerConfig: {},
      createCompiler: () => compiler,
      async beforeFinish ({ stats }: any) {
        if (stats.round === 1) {
          await gate
          fs.writeFileSync(file, 'old framework child output')
        } else {
          throw conflict
        }
      },
    })
    const handled = build.catch(() => {})
    await compiler.hooks.watchRun.promise(compiler)
    const first = complete(stats(1))
    const second = (async () => {
      await compiler.hooks.watchRun.promise(compiler)
      fs.writeFileSync(file, 'Page({ newerBusiness: true })')
      await complete(stats(2))
    })()
    try {
      await Promise.resolve()
      await Promise.resolve()
      expect(mainRuns).toBe(1)
      expect(fs.readFileSync(file, 'utf8')).toBe('previous framework')
      release()
      await first
      await second
      expect(mainRuns).toBe(2)
      expect(fs.readFileSync(file, 'utf8')).toBe('Page({ newerBusiness: true })')
      expect(onBuildFinish.mock.calls[1][0].error).toBe(conflict)
    } finally {
      release()
      await Promise.allSettled([first, second, handled])
      fs.rmSync(output, { recursive: true, force: true })
    }
  })

  it('allows the next watch round after a failed runtime child build', async () => {
    const { compiler, complete } = createWatchingCompiler()
    const failure = new Error('runtime child failed')
    const onBuildFinish = vi.fn()
    const beforeFinish = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined)
    const build = runMiniBuild({
      config: { isWatch: true, onBuildFinish }, bundlerConfig: {}, createCompiler: () => compiler, beforeFinish,
    })
    const handled = build.catch(() => {})
    await compiler.hooks.watchRun.promise(compiler)
    await complete(stats(1))
    await expect(build).rejects.toBe(failure)
    await compiler.hooks.watchRun.promise(compiler)
    await complete(stats(2))
    expect(onBuildFinish.mock.calls[1][0].error).toBeNull()
    expect(beforeFinish).toHaveBeenCalledTimes(2)
    await handled
  })
})
