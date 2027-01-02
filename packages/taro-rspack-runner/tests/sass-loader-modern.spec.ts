import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { rspack } from '@rspack/core'
import { afterEach, describe, expect, it } from 'vitest'

import { RspackModule, RspackPlugin } from '../dist/rspack/base'

const tempDirs: string[] = []

function makeTempDir (prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function runRspack (config: any): Promise<any> {
  return new Promise((resolve, reject) => {
    const compiler = rspack(config)
    compiler.run((err, stats) => {
      compiler.close(() => {
        if (err) return reject(err)
        if (!stats) return reject(new Error('No stats returned'))
        if (stats.hasErrors()) {
          return reject(new Error(stats.toString({ errors: true, warnings: false })))
        }
        resolve(stats)
      })
    })
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch {
      // ignore Windows EBUSY on temp dir cleanup
    }
  }
})

describe('sass-loader@16 modern-compiler & rspack loader/plugin compatibility', () => {
  it('compiles .scss, .sass (modern-compiler), legacy importer fallback, babel-loader@10, and css-minimizer-webpack-plugin@8', async () => {
    const dir = makeTempDir('taro-rspack-loaders-')
    const srcDir = path.join(dir, 'src')
    const outDir = path.join(dir, 'dist')
    fs.mkdirSync(srcDir, { recursive: true })

    fs.writeFileSync(path.join(srcDir, 'vars.scss'), '$primary: #123456;\n')
    fs.writeFileSync(path.join(srcDir, 'has space.wxss'), '$space-color: #abcdef;\n.from-space-wxss { color: $space-color; }\n')
    fs.writeFileSync(path.join(srcDir, '主题.wxss'), '$theme-color: #fedcba;\n.from-cjk-wxss { background-color: $theme-color; }\n')
    fs.writeFileSync(
      path.join(srcDir, 'a.scss'),
      '@use "./vars.scss" as *;\n@import "./has space.wxss";\n@import "./主题.wxss";\n.box { color: $primary; }\n'
    )
    fs.writeFileSync(path.join(srcDir, 'b.sass'), '$accent: #654321\n.indented\n  color: $accent\n')
    fs.writeFileSync(path.join(srcDir, 'legacy.scss'), '@import "virtual-legacy";\n')
    fs.writeFileSync(path.join(srcDir, 'index.js'), 'import "./a.scss";\nimport "./b.sass";\nimport "./legacy.scss";\nvar greet = function (name) { return "hello " + (name || "taro"); };\nconsole.log(greet());\n')

    const extractLoader = RspackModule.getExtractCSSLoader()
    const cssLoader = RspackModule.getCSSLoader()
    const scssLoader = RspackModule.getScssLoader()
    const sassLoader = RspackModule.getSassLoader()
    const legacyScssLoader = RspackModule.getScssLoader({
      sassOptions: {
        importer (url: string) {
          if (url === 'virtual-legacy') {
            return { contents: '.from-legacy { display: flex; }' }
          }
          return null
        }
      }
    })
    expect(scssLoader.options.api).toBe('modern-compiler')
    expect(sassLoader.options.api).toBe('modern-compiler')
    expect(legacyScssLoader.options.api).toBe('legacy')

    const scriptRule = RspackModule.getScriptRule()
    const extractPluginDef = RspackPlugin.getMiniCssExtractPlugin({ filename: 'main.css' })
    const cssMinimizerDef = RspackPlugin.getCssMinimizerPlugin(undefined as any, {})

    const ExtractPluginCtor = extractPluginDef.plugin
    const CssMinimizerCtor = cssMinimizerDef.plugin

    await runRspack({
      mode: 'production',
      context: dir,
      entry: path.join(srcDir, 'index.js'),
      output: {
        path: outDir,
        filename: 'main.js'
      },
      experiments: {
        css: false
      },
      module: {
        rules: [
          {
            test: /\.js$/,
            use: [scriptRule.use.babelLoader]
          },
          {
            test: /legacy\.scss$/,
            use: [extractLoader, cssLoader, legacyScssLoader]
          },
          {
            test: /\.scss$/,
            exclude: /legacy\.scss$/,
            use: [extractLoader, cssLoader, scssLoader]
          },
          {
            test: /\.sass$/,
            use: [extractLoader, cssLoader, sassLoader]
          }
        ]
      },
      plugins: [
        new ExtractPluginCtor(...extractPluginDef.args)
      ],
      optimization: {
        minimize: true,
        minimizer: [
          new CssMinimizerCtor(...cssMinimizerDef.args)
        ]
      }
    })

    const css = fs.readFileSync(path.join(outDir, 'main.css'), 'utf8')
    expect(css).toContain('.box')
    expect(css).toContain('#123456')
    expect(css).toContain('.from-space-wxss')
    expect(css).toContain('#abcdef')
    expect(css).toContain('.from-cjk-wxss')
    expect(css).toContain('#fedcba')
    expect(css).toContain('.indented')
    expect(css).toContain('#654321')
    expect(css).toContain('.from-legacy')
    expect(css).toContain('display:flex')

    const js = fs.readFileSync(path.join(outDir, 'main.js'), 'utf8')
    expect(js).toContain('hello')
  })
})
