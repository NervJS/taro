import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { webpack } from 'webpack'

import TaroMiniAssetReusePlugin from '../../packages/taro-service/src/platform-plugin-base/webpack/mini-asset-reuse-plugin'

import type { Compiler, Stats } from 'webpack'

// Use the real Webpack filesystem to check files emitted to disk.
jest.unmock('webpack')

function compile (compiler: Compiler): Promise<Stats> {
  return new Promise((resolve, reject) => {
    compiler.run((error, stats) => {
      if (error || !stats || stats.hasErrors()) {
        reject(error || new Error(stats?.toString('errors-only') || 'Missing Webpack stats'))
        return
      }
      resolve(stats)
    })
  })
}

describe('TaroMiniAssetReusePlugin', () => {
  test('emits changed styles and skips byte-identical assets across rebuilds', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'taro-mini-asset-reuse-'))
    const outputPath = join(directory, 'dist')
    const styleName = 'pages/index/index.wxss'
    let color = '#123456'
    await writeFile(join(directory, 'entry.js'), '')

    const compiler = webpack({
      mode: 'development',
      context: directory,
      entry: './entry.js',
      output: { path: outputPath, compareBeforeEmit: true },
      plugins: [new TaroMiniAssetReusePlugin(), {
        apply (compiler) {
          compiler.hooks.thisCompilation.tap('GenerateMiniAssets', compilation => {
            compilation.hooks.processAssets.tap('GenerateMiniAssets', () => {
              const { RawSource } = compiler.webpack.sources
              compilation.emitAsset('app.json', new RawSource('{"pages":["pages/index/index"]}'))
              compilation.emitAsset('pages/index/index.wxml', new RawSource('<view class="sample" />'))
              compilation.emitAsset(styleName, new RawSource(`.sample { color: ${color}; }`))
            })
          })
        }
      }]
    })

    try {
      const initial = await compile(compiler)
      expect(initial.compilation.emittedAssets).toEqual(new Set(['app.json', 'pages/index/index.wxml', styleName, 'main.js']))

      for (const nextColor of ['#234567', '#345678', '#456789']) {
        color = nextColor
        const rebuild = await compile(compiler)
        expect([...rebuild.compilation.emittedAssets]).toEqual([styleName])
        expect(await readFile(join(outputPath, styleName), 'utf8')).toContain(nextColor)
      }
    } finally {
      await new Promise<void>(resolve => compiler.close(() => resolve()))
      await rm(directory, { recursive: true, force: true })
    }
  })
})
