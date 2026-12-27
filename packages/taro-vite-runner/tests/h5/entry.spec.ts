import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { build, createServer, normalizePath } from 'vite'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import defaultConfig from '../../src/defaultConfig/defaultConfig.h5'
import entryPlugin from '../../src/h5/entry'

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
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function createPlugin (mode: string) {
    return entryPlugin({
      sourceDir: root,
      taroConfig: { ...defaultConfig, mode },
      app: { configPath: `${root}/app.config.js`, scriptPath: `${root}/app.js`, config: { tabBar: { list } } },
      routerMeta: { routerCreator: 'createRouter', getRoutesConfig: () => '' },
      loaderMeta: { creator: 'createReactApp', creatorLocation: '@tarojs/plugin-framework-react/dist/runtime' }
    } as unknown as ViteH5CompilerContext)
  }

  test.each(['/', '/h5/', 'https://cdn.example.com/h5/'])('are emitted once each and prefixed with publicPath %s', async base => {
    const { output } = await build({
      root,
      base,
      configFile: false,
      logLevel: 'silent',
      plugins: [createPlugin('production')],
      build: {
        write: false,
        minify: false,
        assetsInlineLimit: 0,
        rollupOptions: {
          input: `${root}/app.config.js`,
          external: [/^@tarojs\//, `${root}/app.js`],
          output: { assetFileNames: 'static/images/[name][extname]' }
        }
      }
    }) as RollupOutput
    const { code } = output.find(item => item.type === 'chunk') as OutputChunk
    const assets = output.filter((item): item is OutputAsset => item.type === 'asset')
    const readIcon = (name: string, index: number) => {
      const url = code.match(new RegExp(`${name}\\[${index}\\] = "([^"]+)"`))![1]
      expect(url.startsWith(`${base}static/images/`)).toBe(true)
      return Buffer.from(assets.find(({ fileName }) => fileName === url.slice(base.length))!.source).toString()
    }

    expect([0, 1].flatMap(i => [readIcon('tabbarIconPath', i), readIcon('tabbarSelectedIconPath', i)])).toEqual(icons)
    expect(assets).toHaveLength(icons.length)
  })

  test('are served from publicPath in development', async () => {
    const server = await createServer({
      root,
      base: '/h5/',
      configFile: false,
      logLevel: 'silent',
      plugins: [createPlugin('development')],
      optimizeDeps: { disabled: true },
      server: { middlewareMode: true, hmr: false, watch: null }
    })
    try {
      const load = async (id: string) => {
        const resolved = await server.pluginContainer.resolveId(id)
        const result = await server.pluginContainer.load(resolved!.id)
        return typeof result === 'string' ? result : result!.code
      }
      const entry = await load(`${root}/app.config.js`)
      const imports = [...entry.matchAll(/^import tabbar\w+ from "(.+)"$/gm)].map(([, id]) => id)

      expect(await Promise.all(imports.map(load))).toEqual(icons.map(icon => `export default "/h5/assets/${icon}.png"`))
    } finally {
      await server.close()
    }
  })
})
