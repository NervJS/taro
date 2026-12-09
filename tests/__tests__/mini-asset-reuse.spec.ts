import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

import { webpack } from 'webpack'

import TaroMiniHMRPlugin from '../../packages/taro-service/src/platform-plugin-base/webpack/hmr-plugin'
import TaroMiniAssetReusePlugin from '../../packages/taro-service/src/platform-plugin-base/webpack/mini-asset-reuse-plugin'

import type { Compiler, sources, Stats } from 'webpack'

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
  test.each(['wxss', 'acss'])('emits changed %s styles and skips byte-identical assets across rebuilds', async extension => {
    const directory = await mkdtemp(join(tmpdir(), 'taro-mini-asset-reuse-'))
    const outputPath = join(directory, 'dist')
    const styleName = `pages/index/index.${extension}`
    const templateName = extension === 'acss' ? 'pages/index/index.axml' : 'pages/index/index.wxml'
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
              // Alipay assets such as .browserslistrc may only implement source() and size().
              const template = '<view class="sample" />'
              const source = extension === 'acss'
                ? { source: () => template, size: () => template.length } as sources.Source
                : new RawSource(template)
              compilation.emitAsset(templateName, source)
              compilation.emitAsset(styleName, new RawSource(`.sample { color: ${color}; }`))
            })
          })
        }
      }]
    })

    try {
      const initial = await compile(compiler)
      expect(initial.compilation.emittedAssets).toEqual(new Set(['app.json', templateName, styleName, 'main.js']))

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

describe('TaroMiniHMRPlugin', () => {
  test.each(['wx', 'my'])('injects one callback across cached rebuilds and reloads a changed page on %s', async globalObject => {
    const directory = await mkdtemp(join(tmpdir(), 'taro-mini-hmr-'))
    const outputPath = join(directory, 'dist')
    await writeFile(join(directory, 'entry.js'), 'globalThis.versions.push("first")')

    const compiler = webpack({
      mode: 'development',
      context: directory,
      entry: './entry.js',
      devtool: 'source-map',
      cache: true,
      optimization: { runtimeChunk: 'single' },
      output: { path: outputPath, globalObject },
      plugins: [new TaroMiniHMRPlugin(), new TaroMiniAssetReusePlugin()]
    })

    try {
      for (let i = 0; i < 3; i++) {
        const { compilation } = await compile(compiler)
        const chunk = compilation.namedChunks.get('runtime')!
        const jsonp = compilation.chunkGraph.getChunkRuntimeModulesInOrder(chunk)
          .find(module => module.name === 'jsonp chunk loading')!
        const runtime = compilation.codeGenerationResults!.getSource(jsonp, chunk.runtime, 'runtime')
        expect(runtime.source().toString().match(/var miniHMRCallback/g)).toHaveLength(1)
      }

      const context = { [globalObject]: {}, versions: [] }
      const page = await readFile(join(outputPath, 'main.js'), 'utf8')
      runInNewContext(await readFile(join(outputPath, 'runtime.js'), 'utf8'), context)
      runInNewContext(page, context)
      await writeFile(join(directory, 'entry.js'), 'globalThis.versions.push("second")')
      await compile(compiler)
      runInNewContext(await readFile(join(outputPath, 'main.js'), 'utf8'), context)
      expect(context.versions).toEqual(['first', 'second'])
    } finally {
      await new Promise<void>(resolve => compiler.close(() => resolve()))
      await rm(directory, { recursive: true, force: true })
    }
  })
})
