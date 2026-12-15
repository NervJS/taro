import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import pageLoader from '../../packages/taro-loader/src/page'
import { TaroPlatformBase } from '../../packages/taro-service/src/platform-plugin-base/mini'

import type { IPluginContext, TConfig } from '../../packages/taro-service/src/utils/types'

const Chain = require('webpack-chain')

class TestMiniPlatform extends TaroPlatformBase {
  platform = this.config.platform
  runtimePath = ''
  globalObject = 'wx'
  fileType = { config: '.json', script: '.js', style: '.wxss', templ: '.wxml' }
  template = {} as TestMiniPlatform['template']
  printDevelopmentTip = jest.fn()

  constructor (ctx: IPluginContext, config: TConfig) {
    super(ctx, config)
    if (this.platform === 'alipay') {
      // Alipay generates its config only after the base setup has run.
      this.setupTransaction.addWrapper({
        close: () => this.generateProjectConfig('project.alipay.json', 'mini.project.json')
      })
    } else {
      this.projectConfigJson = 'project.config.json'
    }
  }
}

const weapp = { setting: { compileHotReLoad: true } }
const alipay = { developOptions: { hotReload: true } }

test.each([
  ['weapp', weapp, 'webpack5', true, true],
  ['alipay', alipay, 'webpack5', true, true],
  ['qq', weapp, 'webpack5', true, true],
  ['weapp', alipay, 'webpack5', true, false],
  ['alipay', weapp, 'webpack5', true, false],
  ['weapp', { setting: { compileHotReLoad: false } }, 'webpack5', true, false],
  ['alipay', { developOptions: { hotReload: false } }, 'webpack5', true, false],
  ['alipay', { developOptions: { hotReload: 'true' } }, 'webpack5', true, false],
  ['alipay', alipay, 'webpack5', false, false],
  ['alipay', alipay, 'vite', true, false],
] as const)('%s %j %s watch=%s enables mini HMR: %s', async (platform, project, compiler, isWatch, enabled) => {
  const outputPath = mkdtempSync(join(tmpdir(), 'taro-mini-hmr-config-'))
  const chain = new Chain()
  chain.plugin('miniPlugin').use(jest.fn(), [{ hot: false }])
  const ctx = {
    paths: { outputPath },
    initialConfig: {},
    helper: { npm: { getNpmPkg: async () => jest.fn() } },
    generateProjectConfig: ({ distConfigName }) => writeFileSync(join(outputPath, distConfigName), JSON.stringify(project)),
    modifyWebpackChain: callback => callback({ chain })
  } as unknown as IPluginContext

  try {
    await new TestMiniPlatform(ctx, { platform, compiler, isWatch, output: { clean: false } }).start()
    expect(chain.plugins.has('TaroMiniHMRPlugin')).toBe(enabled)
    expect(chain.plugins.has('TaroMiniAssetReusePlugin')).toBe(enabled && platform !== 'qq')
    expect(chain.plugin('miniPlugin').get('args')[0].hot).toBe(enabled && platform === 'alipay')
  } finally {
    rmSync(outputPath, { recursive: true, force: true })
  }
})

test.each([
  ['alipay', 'react', true, true],
  ['alipay', 'react', false, false],
  ['alipay', 'vue3', true, false],
  ['weapp', 'react', true, false]
] as const)('%s %s hot=%s selects the expected page creator', (platform, framework, hot, enabled) => {
  const env = jest.replaceProperty(process, 'env', { ...process.env, TARO_ENV: platform })
  try {
    const source = pageLoader.call({
      resourcePath: '/src/index.tsx',
      utils: { contextify: (_, request) => request },
      getOptions: () => ({
        framework, hot, name: 'index', config: {}, loaderMeta: { creatorLocation: 'framework-runtime' }
      })
    } as any, '')
    expect(source.includes('config || {}, __webpack_require__)')).toBe(enabled)
    expect(source).toContain(enabled
      ? "import { createHotPageConfig as createPageConfig } from 'framework-runtime'"
      : "import { createPageConfig } from '@tarojs/runtime'")
  } finally {
    env.restore()
  }
})
