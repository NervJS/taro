import os from 'node:os'
import path from 'node:path'

import { fs } from '@tarojs/helper'
import * as runnerUtils from '@tarojs/runner-utils'
import { getH5DevServerOptions } from '@tarojs/runner-utils/bundler/devServer'
import { runH5Build } from '@tarojs/runner-utils/bundler/runner'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ReactLikePlugin from '../../taro-framework-react/dist/index.js'
import Vue3Plugin from '../../taro-framework-vue3/dist/index.js'
import buildH5 from '../dist/index.h5'
import { sanitizeParallelLoaders } from '../dist/rspack/base'
import { rspackAdapter } from '../src/adapter'

const { componentConfig } = require('../dist/utils/context')

const REPO_ROOT = path.resolve(__dirname, '../../..')
const MOCKS_DIR = path.resolve(REPO_ROOT, 'tests/__tests__/mocks')
const BABEL_PRESET_TARO = require.resolve('babel-preset-taro')

const tempDirs: string[] = []
const savedEnv = {
  NODE_ENV: process.env.NODE_ENV,
  TARO_ENV: process.env.TARO_ENV,
  TARO_PLATFORM: process.env.TARO_PLATFORM
}

const DEFAULT_HTML = '<!DOCTYPE html><html><head><meta charset="utf-8"><script><%= htmlWebpackPlugin.options.script %></script></head><body><div id="app"></div></body></html>'

function createTempDir (prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `taro-rspack-h5-${prefix}-`)))
  tempDirs.push(dir)
  return dir
}

function writeH5Scaffold (
  appDir: string,
  files: Record<string, string>,
  framework: 'react' | 'vue3' = 'react'
) {
  const presetOpts = framework === 'vue3'
    ? { framework: 'vue3', ts: true }
    : { framework: 'react', ts: true }
  fs.writeFileSync(
    path.join(appDir, 'babel.config.js'),
    `module.exports = { presets: [[${JSON.stringify(BABEL_PRESET_TARO)}, ${JSON.stringify(presetOpts)}]] }\n`
  )
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(appDir, relPath)
    fs.ensureDirSync(path.dirname(fullPath))
    fs.writeFileSync(fullPath, content)
  }
}

async function compileH5App (
  appDir: string,
  options: Record<string, any> = {}
) {
  const framework = options.framework || 'react'
  process.env.TARO_PLATFORM = 'web'
  process.env.TARO_ENV = 'h5'
  process.env.NODE_ENV = 'test'

  const outputRoot = createTempDir('out')
  const sourceRoot = options.sourceRoot || 'src'
  const entryFilePath = path.join(appDir, sourceRoot, 'app.config')

  const mockDir = createTempDir('mocks')
  const mockJsxRuntimePath = path.join(mockDir, 'jsx-runtime.js')
  fs.writeFileSync(
    mockJsxRuntimePath,
    [
      'export function jsx (type, props) { return { type, props } }',
      'export function jsxs (type, props) { return { type, props } }',
      'export function jsxDEV (type, props) { return { type, props } }',
      "export const Fragment = 'Fragment'"
    ].join('\n')
  )

  const mockFrameworkReactRuntimePath = path.join(mockDir, 'framework-react-runtime.js')
  fs.writeFileSync(
    mockFrameworkReactRuntimePath,
    [
      'export function setReconciler () {}',
      'export function connectReactPage (comp) { return comp }',
      'export function createReactApp (app) { return app }',
      'export function createH5NativeComponentConfig (comp) { return comp }',
      'export function initPxTransform () {}',
      "export default 'framework-react-runtime-mock'"
    ].join('\n')
  )

  const prevCwd = process.cwd()
  process.chdir(appDir)

  try {
    const userWebpackChain = options.webpackChain
    const config: any = {
      sourceRoot,
      outputRoot,
      designWidth: 750,
      deviceRatio: { 640: 1.17, 750: 1, 828: 0.905 },
      defineConstants: {},
      env: {
        FRAMEWORK: JSON.stringify(framework),
        TARO_ENV: JSON.stringify('h5'),
        TARO_PLATFORM: JSON.stringify('web')
      },
      compiler: {
        type: 'rspack'
      },
      buildAdapter: 'h5',
      platformType: 'web',
      enableSourceMap: false,
      entry: {
        app: [entryFilePath]
      },
      framework,
      isWatch: false,
      mode: options.mode || 'production',
      logger: { quiet: true },
      ...options
    }

    config.webpackChain = (chain: any, rspackInstance: any, metaType: any) => {
      const mockCtx: any = {
        initialConfig: {
          framework,
          h5: config.h5 || {}
        },
        runOpts: { options: {} },
        modifyWebpackChain: (cb: any) => cb({ chain, webpack: rspackInstance, data: { componentConfig } }),
        modifyViteConfig: () => {},
        modifyRunnerOpts: (cb: any) => cb({ opts: config }),
        onParseCreateElement: (cb: any) => {
          const prev = config.onParseCreateElement
          config.onParseCreateElement = (nodeName: string, compCfg: any) => {
            prev?.(nodeName, compCfg)
            cb({ nodeName, componentConfig: compCfg })
          }
        },
        applyPlugins: () => null,
        runnerUtils
      }

      if (framework === 'vue3') {
        Vue3Plugin(mockCtx)
      } else {
        ReactLikePlugin(mockCtx)
      }

      const alias = chain.resolve.alias
      alias.set('@babel/runtime', path.dirname(require.resolve('@babel/runtime/package.json')))
      alias.set('@tarojs/components$', path.resolve(MOCKS_DIR, 'taro-components'))
      alias.set('@tarojs/components/lib/react', path.resolve(MOCKS_DIR, 'taro-components'))
      alias.set('@tarojs/components/lib/vue3', path.resolve(MOCKS_DIR, 'taro-components'))
      alias.set('@tarojs/components/loader', path.resolve(MOCKS_DIR, 'taro-components'))
      alias.set('@tarojs/components/global.css', path.resolve(MOCKS_DIR, 'taro-components.css'))
      alias.set('@tarojs/components/dist/taro-components/taro-components.css', path.resolve(MOCKS_DIR, 'taro-components.css'))
      alias.set('@tarojs/plugin-framework-react/dist/runtime', mockFrameworkReactRuntimePath)
      alias.set('@tarojs/plugin-framework-vue3/dist/runtime', path.resolve(MOCKS_DIR, 'taro'))
      alias.set('@tarojs/router', path.resolve(MOCKS_DIR, 'taro-router'))
      alias.set('@tarojs/runtime', path.resolve(MOCKS_DIR, 'taro-runtime'))
      alias.set('@tarojs/shared', path.resolve(MOCKS_DIR, 'taro-shared'))
      alias.set('@tarojs/taro', path.resolve(MOCKS_DIR, 'taro'))
      alias.set('react$', path.resolve(MOCKS_DIR, 'react'))
      alias.set('react-dom$', path.resolve(MOCKS_DIR, 'react'))
      alias.set('react-dom/client$', path.resolve(MOCKS_DIR, 'react'))
      alias.set('react/jsx-runtime', mockJsxRuntimePath)
      alias.set('vue', path.resolve(MOCKS_DIR, 'vue'))

      chain.plugin('mainPlugin').tap((args: any) => {
        args[0].loaderMeta ||= {}
        args[0].loaderMeta.extraImportForWeb ||= ''
        args[0].loaderMeta.execBeforeCreateWebApp ||= ''
        return args
      })

      if (typeof userWebpackChain === 'function') {
        userWebpackChain(chain, rspackInstance, metaType)
      }
    }

    const stats = await buildH5(appDir, config)
    return { stats, outputRoot, config }
  } finally {
    process.chdir(prevCwd)
  }
}

afterEach(() => {
  process.env.NODE_ENV = savedEnv.NODE_ENV
  process.env.TARO_ENV = savedEnv.TARO_ENV
  process.env.TARO_PLATFORM = savedEnv.TARO_PLATFORM
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch {
      /* ignore Windows EBUSY on temp dir cleanup */
    }
  }
})

describe('@tarojs/rspack-runner H5 features', () => {
  it('supports router.mode=multi with per-entry ident isolation and separate HTML/JS outputs', async () => {
    const appDir = createTempDir('multi-router')
    writeH5Scaffold(appDir, {
      'src/index.html': DEFAULT_HTML,
      'src/app.config.ts': `export default {
        pages: ['pages/home/index', 'pages/detail/index']
      }`,
      'src/app.tsx': `import React from 'react'
      export default function App (props: any) { return props.children }`,
      'src/pages/home/index.config.ts': `export default { navigationBarTitleText: 'MultiHome' }`,
      'src/pages/home/index.tsx': `import React from 'react'
      import { View, Text } from '@tarojs/components'
      export default function HomePage () {
        return <View><Text>MULTI_HOME_PAGE_MARKER</Text></View>
      }`,
      'src/pages/detail/index.config.ts': `export default { navigationBarTitleText: 'MultiDetail' }`,
      'src/pages/detail/index.tsx': `import React from 'react'
      import { View, Text } from '@tarojs/components'
      export default function DetailPage () {
        return <View><Text>MULTI_DETAIL_PAGE_MARKER</Text></View>
      }`
    })

    const { stats, outputRoot } = await compileH5App(appDir, {
      router: { mode: 'multi' },
      terser: { enable: false }
    })

    expect(stats?.hasErrors()).toBe(false)

    const homeHtmlPath = path.join(outputRoot, 'pages/home/index.html')
    const detailHtmlPath = path.join(outputRoot, 'pages/detail/index.html')
    const homeJsPath = path.join(outputRoot, 'pages/home/index.js')
    const detailJsPath = path.join(outputRoot, 'pages/detail/index.js')

    expect(fs.existsSync(homeHtmlPath)).toBe(true)
    expect(fs.existsSync(detailHtmlPath)).toBe(true)
    expect(fs.existsSync(homeJsPath)).toBe(true)
    expect(fs.existsSync(detailJsPath)).toBe(true)

    const homeHtml = fs.readFileSync(homeHtmlPath, 'utf-8')
    const detailHtml = fs.readFileSync(detailHtmlPath, 'utf-8')
    expect(homeHtml).toContain('pages/home/index.js')
    expect(homeHtml).not.toContain('pages/detail/index.js')
    expect(detailHtml).toContain('pages/detail/index.js')
    expect(detailHtml).not.toContain('pages/home/index.js')

    const homeJs = fs.readFileSync(homeJsPath, 'utf-8')
    const detailJs = fs.readFileSync(detailJsPath, 'utf-8')
    expect(homeJs).toContain('MULTI_HOME_PAGE_MARKER')
    expect(homeJs).not.toContain('MULTI_DETAIL_PAGE_MARKER')
    expect(detailJs).toContain('MULTI_DETAIL_PAGE_MARKER')
    expect(detailJs).not.toContain('MULTI_HOME_PAGE_MARKER')
  })

  it('supports isBuildNativeComp=true with VirtualModulesPlugin, UMD output, and splitChunks=false', async () => {
    const appDir = createTempDir('native-comp')
    writeH5Scaffold(appDir, {
      'src/index.html': DEFAULT_HTML,
      'src/app.config.ts': `export default {
        pages: ['pages/index/index'],
        components: ['components/badge/index', 'components/card/index']
      }`,
      'src/app.tsx': `import React from 'react'
      export default function App (props: any) { return props.children }`,
      'src/pages/index/index.config.ts': `export default {}`,
      'src/pages/index/index.tsx': `import React from 'react'
      import { View } from '@tarojs/components'
      export default function Index () { return <View /> }`,
      // Intentionally omit components/badge/index.config.ts so VirtualModulesPlugin synthesizes it
      'src/components/badge/index.tsx': `import React from 'react'
      import { View, Text } from '@tarojs/components'
      export default function BadgeComp () {
        return <View><Text>NATIVE_BADGE_VIRTUAL_MARKER</Text></View>
      }`,
      'src/components/card/index.config.ts': `export default {}`,
      'src/components/card/index.tsx': `import React from 'react'
      import { View, Text } from '@tarojs/components'
      export default function CardComp () {
        return <View><Text>NATIVE_CARD_REAL_MARKER</Text></View>
      }`
    })

    let resolvedConfig: any = null
    let hasVirtualModulePlugin = false
    const { stats, outputRoot } = await compileH5App(appDir, {
      isBuildNativeComp: true,
      terser: { enable: false },
      webpackChain (chain: any) {
        hasVirtualModulePlugin = chain.plugins.has('VirtualModule')
        resolvedConfig = chain.toConfig()
      }
    })

    expect(stats?.hasErrors()).toBe(false)
    expect(hasVirtualModulePlugin).toBe(true)
    expect(resolvedConfig.optimization?.splitChunks).toBe(false)
    expect(resolvedConfig.optimization?.runtimeChunk).toBe(false)
    expect(resolvedConfig.output?.library?.type).toBe('umd')

    const badgeJsPath = path.join(outputRoot, 'components/badge/index.js')
    const cardJsPath = path.join(outputRoot, 'components/card/index.js')
    expect(fs.existsSync(badgeJsPath)).toBe(true)
    expect(fs.existsSync(cardJsPath)).toBe(true)

    const badgeJs = fs.readFileSync(badgeJsPath, 'utf-8')
    const cardJs = fs.readFileSync(cardJsPath, 'utf-8')
    // UMD wrapper emitted
    expect(badgeJs).toMatch(/typeof exports === ['"]object['"]|define\.amd|webpackUniversalModuleDefinition/)
    expect(badgeJs).toContain('NATIVE_BADGE_VIRTUAL_MARKER')
    expect(badgeJs).not.toContain('NATIVE_CARD_REAL_MARKER')
    expect(cardJs).toContain('NATIVE_CARD_REAL_MARKER')
    expect(cardJs).not.toContain('NATIVE_BADGE_VIRTUAL_MARKER')
  })

  it('builds Vue 3 SFC H5 app cleanly with 0 errors', async () => {
    const appDir = createTempDir('vue3-sfc')
    writeH5Scaffold(appDir, {
      'src/index.html': DEFAULT_HTML,
      'src/app.config.ts': `export default { pages: ['pages/index/index'] }`,
      'src/app.ts': `import { createApp } from 'vue'
      const App = createApp({})
      export default App`,
      'src/pages/index/index.config.ts': `export default { navigationBarTitleText: 'Vue3H5' }`,
      'src/pages/index/index.vue': `<template>
        <view class="vue3-h5-box">
          <text>{{ msg }}</text>
        </view>
      </template>
      <script lang="ts">
      import { defineComponent } from 'vue'
      export default defineComponent({
        data () {
          return { msg: 'VUE3_H5_SFC_MARKER' }
        }
      })
      </script>
      <style>
      .vue3-h5-box { color: #336699; }
      </style>`
    }, 'vue3')

    const { stats, outputRoot } = await compileH5App(appDir, {
      framework: 'vue3',
      terser: { enable: false }
    })

    expect(stats?.hasErrors()).toBe(false)
    expect(fs.existsSync(path.join(outputRoot, 'index.html'))).toBe(true)
    expect(fs.existsSync(path.join(outputRoot, 'js/app.js'))).toBe(true)

    const jsFiles: string[] = [path.join(outputRoot, 'js/app.js')]
    const chunkDir = path.join(outputRoot, 'chunk')
    if (fs.existsSync(chunkDir)) {
      for (const file of fs.readdirSync(chunkDir)) {
        if (file.endsWith('.js')) jsFiles.push(path.join(chunkDir, file))
      }
    }
    const allJs = jsFiles.map(f => fs.readFileSync(f, 'utf-8')).join('\n')
    expect(allJs).toContain('VUE3_H5_SFC_MARKER')

    const cssDir = path.join(outputRoot, 'css')
    expect(fs.existsSync(cssDir)).toBe(true)
    const allCss = fs.readdirSync(cssDir)
      .filter(f => f.endsWith('.css'))
      .map(f => fs.readFileSync(path.join(cssDir, f), 'utf-8'))
      .join('\n')
    expect(allCss).toContain('.vue3-h5-box')
  })

  it('wraps H5 modifyBuildAssets safely and normalizes legacy https in DevServer / runH5Build', async () => {
    const appDir = createTempDir('modify-assets-and-https')
    writeH5Scaffold(appDir, {
      'src/index.html': DEFAULT_HTML,
      'src/app.config.ts': `export default { pages: ['pages/index/index'] }`,
      'src/app.tsx': `import React from 'react'
      export default function App (props: any) { return props.children }`,
      'src/pages/index/index.config.ts': `export default { navigationBarTitleText: 'Assets' }`,
      'src/pages/index/index.tsx': `import React from 'react'
      import { View, Text } from '@tarojs/components'
      export default function Index () {
        return <View><Text>ASSETS_TEST</Text></View>
      }`
    })

    let stringifiedAssets = ''
    let hasIndexHtmlProp = false
    const { stats, outputRoot } = await compileH5App(appDir, {
      terser: { enable: false },
      modifyBuildAssets (assets: any) {
        stringifiedAssets = String(assets)
        hasIndexHtmlProp = Object.prototype.hasOwnProperty.call(assets, 'index.html')
        const htmlSource = String(assets['index.html'].source())
        const nextHtml = `${htmlSource}\n<!-- H5_MODIFIED_ASSET_MARKER -->`
        assets['index.html'] = {
          size: () => Buffer.byteLength(nextHtml),
          source: () => nextHtml
        }
        const injected = 'H5_INJECTED_ASSET_OK'
        assets['h5-injected.txt'] = {
          size: () => Buffer.byteLength(injected),
          source: () => injected
        }
      }
    })

    expect(stats?.hasErrors()).toBe(false)
    expect(stringifiedAssets).toBe('[object CompilationAssets]')
    expect(hasIndexHtmlProp).toBe(true)

    const emittedHtml = fs.readFileSync(path.join(outputRoot, 'index.html'), 'utf-8')
    expect(emittedHtml).toContain('<!-- H5_MODIFIED_ASSET_MARKER -->')
    const injectedPath = path.join(outputRoot, 'h5-injected.txt')
    expect(fs.existsSync(injectedPath)).toBe(true)
    expect(fs.readFileSync(injectedPath, 'utf-8')).toBe('H5_INJECTED_ASSET_OK')

    // getH5DevServerOptions with httpsOption='server' (rspack) converts boolean & object https -> server
    const boolOpts: any = await getH5DevServerOptions(
      appDir,
      { devServer: { https: true, host: '127.0.0.1', port: 19231 } },
      'server'
    )
    expect(boolOpts.https).toBeUndefined()
    expect(boolOpts.server).toBe('https')

    const objOpts: any = await getH5DevServerOptions(
      appDir,
      { devServer: { https: { key: 'mock-key', cert: 'mock-cert' }, host: '127.0.0.1', port: 19232 } },
      'server'
    )
    expect(objOpts.https).toBeUndefined()
    expect(objOpts.server).toEqual({
      type: 'https',
      options: { key: 'mock-key', cert: 'mock-cert' }
    })

    // httpsOption='https' (webpack-dev-server v4) preserves legacy https
    const legacyOpts: any = await getH5DevServerOptions(
      appDir,
      { devServer: { https: true, host: '127.0.0.1', port: 19233 } },
      'https'
    )
    expect(legacyOpts.https).toBe(true)
    expect(legacyOpts.server).toBeUndefined()

    // runH5Build watch mode with rspackAdapter wires https:// devUrl & server='https'
    const captured: { devServerOpts?: any } = {}
    const fakeCompiler = {
      hooks: {
        beforeCompile: { tap: vi.fn() },
        compile: { tap: vi.fn() },
        invalid: { tap: vi.fn() },
        done: { tap: vi.fn() },
        failed: { tap: vi.fn() },
        emit: { tapAsync: vi.fn() }
      }
    }
    const startCallback = vi.fn((cb: (err?: any) => void) => cb())
    await runH5Build({
      appPath: appDir,
      config: {
        isWatch: true,
        entry: { app: ['src/app.config.ts'] },
        devServer: { https: true, host: '127.0.0.1', port: 19234 }
      },
      bundlerConfig: { output: {} },
      isBuildNativeComp: false,
      adapter: rspackAdapter,
      createCompiler: () => fakeCompiler,
      createDevServer: (devServerOpts: any) => {
        captured.devServerOpts = devServerOpts
        return { startCallback }
      }
    })

    expect(startCallback).toHaveBeenCalledTimes(1)
    expect(captured.devServerOpts.https).toBeUndefined()
    expect(captured.devServerOpts.server).toBe('https')
    expect(captured.devServerOpts.open).toMatch(/^https:\/\/127\.0\.0\.1:\d+\/$/)
  })

  it('falls back to parallel: false when a parallel loader has non-cloneable options', async () => {
    const cfg = sanitizeParallelLoaders({
      module: {
        rules: [
          {
            test: /\.tsx?$/,
            use: [
              { loader: 'babel-loader', options: { compact: false, plugins: [[() => ({})]] }, parallel: true },
              { loader: 'other-loader', options: { compact: false, plugins: [['string-plugin', { a: 1 }]] }, parallel: true }
            ]
          },
          {
            oneOf: [
              {
                use: [{ loader: 'nested-loader', options: { fn: () => {} }, parallel: { maxWorkers: 2 } }]
              }
            ]
          }
        ]
      }
    })
    expect((cfg.module.rules[0].use as any)[0].parallel).toBe(false)
    expect((cfg.module.rules[0].use as any)[1].parallel).toBe(true)
    expect((cfg.module.rules[1].oneOf as any)[0].use[0].parallel).toBe(false)

    // End-to-end: injecting an inline function Babel plugin via webpackChain must not crash Rspack H5 build
    const appDir = createTempDir('non-cloneable-babel-plugin')
    writeH5Scaffold(appDir, {
      'src/index.html': DEFAULT_HTML,
      'src/app.config.ts': `export default { pages: ['pages/index/index'] }`,
      'src/app.tsx': `import React from 'react'\nexport default function App (props: any) { return props.children }`,
      'src/pages/index/index.config.ts': `export default {}`,
      'src/pages/index/index.tsx': `import React from 'react'\nimport { View, Text } from '@tarojs/components'\nexport default function Index () { return <View><Text>INLINE_PLUGIN_OK</Text></View> }`
    })
    const inlineNoopPlugin = () => ({ visitor: {} })
    const { stats } = await compileH5App(appDir, {
      terser: { enable: false },
      webpackChain (chain: any) {
        const babelLoader = chain.module.rule('script').use('babelLoader')
        const opts = babelLoader.get('options') || {}
        babelLoader.set('options', {
          ...opts,
          plugins: [...(opts.plugins || []), [inlineNoopPlugin, {}]]
        })
      }
    })
    expect(stats?.hasErrors()).toBe(false)
  })
})
