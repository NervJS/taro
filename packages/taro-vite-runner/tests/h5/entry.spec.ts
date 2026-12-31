import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { build, createServer, normalizePath } from 'vite'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import entryPlugin from '../../src/h5/entry'
import { TaroCompilerContext } from '../../src/utils/compiler/h5'

import type { AddressInfo } from 'node:net'
import type { ViteH5CompilerContext } from '@tarojs/taro/types/compile/viteCompilerContext'
import type { OutputAsset, OutputChunk, RollupOutput } from 'rollup'

const list = [
  { pagePath: 'pages/home/index', text: 'home', iconPath: 'assets/home/icon.png', selectedIconPath: './assets/home/active.png' },
  { pagePath: 'pages/cart/index', text: 'cart', iconPath: 'assets/cart/icon.png', selectedIconPath: '/assets/cart/active.png' }
]
const icons = ['home/icon', 'home/active', 'cart/icon', 'cart/active']

describe('h5 tabBar icons', () => {
  let root: string

  beforeEach(() => {
    root = normalizePath(realpathSync(mkdtempSync(path.join(tmpdir(), 'taro-h5-entry-'))))
    icons.forEach(icon => {
      mkdirSync(path.dirname(`${root}/assets/${icon}`), { recursive: true })
      writeFileSync(`${root}/assets/${icon}.png`, icon)
    })
    writeFileSync(`${root}/app.config.js`, '')
    writeFileSync(`${root}/app.js`, '')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function addIcon (file: string) {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, 'extra')
  }

  function createPlugin (mode: string, tabBarList: Record<string, string>[]) {
    // 使用真实的默认配置，覆盖默认的 assetFileNames
    const context = Object.assign(Object.create(TaroCompilerContext.prototype), { rawTaroConfig: { mode } })
    context.processConfig()
    const { taroConfig } = context
    const plugin = entryPlugin({
      sourceDir: root,
      taroConfig,
      app: { configPath: `${root}/app.config.js`, scriptPath: `${root}/app.js`, config: { tabBar: { list: tabBarList } } },
      routerMeta: { routerCreator: 'createRouter', getRoutesConfig: () => '' },
      loaderMeta: { creator: 'createReactApp', creatorLocation: '@tarojs/plugin-framework-react/dist/runtime' }
    } as unknown as ViteH5CompilerContext)
    return { plugin, assetFileNames: taroConfig.output.assetFileNames }
  }

  async function buildIcons (base: string, tabBarList: Record<string, string>[]) {
    const { plugin, assetFileNames } = createPlugin('production', tabBarList)
    const { output } = await build({
      root,
      base,
      configFile: false,
      logLevel: 'silent',
      plugins: [plugin],
      build: {
        write: false,
        minify: false,
        assetsInlineLimit: 0,
        rollupOptions: {
          input: `${root}/app.config.js`,
          external: [/^@tarojs\//, `${root}/app.js`],
          output: { assetFileNames }
        }
      }
    }) as RollupOutput
    const { code } = output.find(item => item.type === 'chunk') as OutputChunk
    const assets = output.filter((item): item is OutputAsset => item.type === 'asset')
    const icons = [...code.matchAll(/^tabbar\w+\[\d\] = "(.+)"/gm)].map(([, url]) => {
      expect(url.startsWith(`${base}static/images/`)).toBe(true)
      // 与浏览器一致：#、? 之后的内容不属于文件路径
      const fileName = decodeURI(url.slice(base.length).replace(/[?#].*$/, ''))
      return Buffer.from(assets.find(asset => asset.fileName === fileName)!.source).toString()
    })
    return { assets, icons }
  }

  // 通过 http 请求入口及其导入的模块，返回每个图标的内容；图标请求失败时返回状态码
  async function serveIcons (tabBarList: Record<string, string>[]) {
    const server = await createServer({
      root,
      base: '/h5/',
      configFile: false,
      logLevel: 'silent',
      plugins: [{
        name: 'stub',
        enforce: 'pre',
        resolveId: source => source.startsWith('@tarojs/') ? '\0stub' : null,
        load: id => id === '\0stub' ? 'export default {}' : null
      }, createPlugin('development', tabBarList).plugin],
      optimizeDeps: { disabled: true },
      server: { middlewareMode: true, hmr: false, watch: null }
    })
    const httpServer = createHttpServer(server.middlewares)
    try {
      await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve))
      const origin = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`
      const request = async (url: string) => {
        const response = await fetch(new URL(url, `${origin}/h5/`))
        return { status: response.status, text: await response.text() }
      }
      const entry = await request('/h5/app.config.js')
      expect(entry.status).toBe(200)

      const urls: Record<string, string> = {}
      for (const [, name, id] of entry.text.matchAll(/^import (tabbar\w+) from "(.+)"/gm)) {
        const { status, text } = await request(id)
        expect(status).toBe(200)
        urls[name] = JSON.parse(text.match(/^export default (".+")/)![1])
      }
      return await Promise.all([...entry.text.matchAll(/^tabbar\w+\[\d\] = (.+)$/gm)].map(async ([, value]) => {
        const { status, text } = await request(urls[value] ?? JSON.parse(value))
        return status === 200 ? text : status
      }))
    } finally {
      httpServer.close()
      await server.close()
    }
  }

  test.each(['/', '/h5/', 'https://cdn.example.com/h5/'])('are emitted once each and prefixed with publicPath %s', async base => {
    const result = await buildIcons(base, list)

    expect(result.icons).toEqual(icons)
    expect(result.assets.map(({ fileName }) => fileName).sort()).toEqual([
      'static/images/active.png', 'static/images/active2.png', 'static/images/icon.png', 'static/images/icon2.png'
    ])
  })

  test('are served from publicPath in development', async () => {
    expect(await serveIcons(list)).toEqual(icons)
  })

  test.each(['icon[1].png', 'icon[name].png', 'icon#1.png', 'icon%1.png', '图标 1.png'])('support the file name %s', async name => {
    addIcon(`${root}/assets/${name}`)
    const tabBarList = [{ pagePath: 'pages/home/index', text: 'home', iconPath: `assets/${name}` }]

    expect((await buildIcons('/h5/', tabBarList)).icons).toEqual(['extra'])
    expect(await serveIcons(tabBarList)).toEqual(['extra'])
  })

  test('support absolute file system paths', async () => {
    addIcon(`${root}/icons/absolute.png`)
    const tabBarList = [{ pagePath: 'pages/home/index', text: 'home', iconPath: path.resolve(root, 'icons/absolute.png') }]

    expect((await buildIcons('/h5/', tabBarList)).icons).toEqual(['extra'])
    expect(await serveIcons(tabBarList)).toEqual(['extra'])
  })

  test('do not stop the development entry when a file is missing', async () => {
    const tabBarList = [{ ...list[0], iconPath: 'assets/missing.png' }]

    expect(await serveIcons(tabBarList)).toEqual([404, 'home/active'])
  })
})
