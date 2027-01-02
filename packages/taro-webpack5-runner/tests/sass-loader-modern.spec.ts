import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import webpack from 'webpack'

import { WebpackModule } from '../dist/webpack/WebpackModule'
import WebpackPlugin from '../dist/webpack/WebpackPlugin'

const tempDirs: string[] = []

function makeTempDir (prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function runWebpack (config: webpack.Configuration): Promise<webpack.Stats> {
  return new Promise((resolve, reject) => {
    const compiler = webpack(config)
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
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('sass-loader@16 modern-compiler & webpack 5 loader/plugin compatibility', () => {
  it('compiles .scss, .sass (modern-compiler), legacy importer fallback, babel-loader@10, copy-webpack-plugin@14, esbuild-loader@4, and css-minimizer@8', async () => {
    const dir = makeTempDir('taro-webpack5-loaders-')
    const srcDir = path.join(dir, 'src')
    const outDir = path.join(dir, 'dist')
    const staticDir = path.join(dir, 'static')
    fs.mkdirSync(srcDir, { recursive: true })
    fs.mkdirSync(staticDir, { recursive: true })

    fs.writeFileSync(path.join(staticDir, 'hello.txt'), 'copied-asset')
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

    const extractLoader = WebpackModule.getExtractCSSLoader()
    const cssLoader = WebpackModule.getCSSLoader()
    const scssLoader = WebpackModule.getScssLoader()
    const sassLoader = WebpackModule.getSassLoader()
    const legacyScssLoader = WebpackModule.getScssLoader({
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

    const scriptRule = WebpackModule.getScriptRule()

    const copyPluginDef = WebpackPlugin.getCopyWebpackPlugin(dir, {
      patterns: [{ from: 'static/hello.txt', to: 'dist/hello.txt' }],
      options: {}
    })
    const extractPluginDef = WebpackPlugin.getMiniCssExtractPlugin({ filename: 'main.css' })
    const esbuildMinifyDef = WebpackPlugin.getESBuildMinifyPlugin({ target: 'es5' })
    const cssMinimizerDef = WebpackPlugin.getCssMinimizerPlugin('lightningcss', {})

    const ExtractPluginCtor = extractPluginDef.plugin
    const CopyPluginCtor = copyPluginDef.plugin
    const EsbuildMinifyCtor = esbuildMinifyDef.plugin
    const CssMinimizerCtor = cssMinimizerDef.plugin

    await runWebpack({
      mode: 'production',
      context: dir,
      entry: path.join(srcDir, 'index.js'),
      output: {
        path: outDir,
        filename: 'main.js'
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
        new ExtractPluginCtor(...extractPluginDef.args),
        new CopyPluginCtor(...copyPluginDef.args)
      ],
      optimization: {
        minimize: true,
        minimizer: [
          new EsbuildMinifyCtor(...esbuildMinifyDef.args),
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

    expect(fs.readFileSync(path.join(outDir, 'hello.txt'), 'utf8')).toBe('copied-asset')
  })
})
