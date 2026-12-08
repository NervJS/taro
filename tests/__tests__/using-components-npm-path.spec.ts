import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import HarmonyPlugin from '@tarojs/webpack5-runner/dist/plugins/HarmonyPlugin'
import MiniPlugin from '@tarojs/webpack5-runner/dist/plugins/MiniPlugin'

describe.each([
  ['MiniPlugin', MiniPlugin],
  ['HarmonyPlugin', HarmonyPlugin],
])('%s adjustConfigContent', (_name, Plugin: any) => {
  function adjust (usingComponents: Record<string, string>) {
    const plugin = Object.create(Plugin.prototype)
    plugin.options = {}
    const config = { usingComponents }
    plugin.adjustConfigContent(config)
    return config.usingComponents
  }

  test('should point node_modules components to /npm with forward slashes', () => {
    expect(adjust({
      't-button': '../../../node_modules/tdesign-miniprogram/miniprogram_dist/button/button',
      'van-button': 'D:\\project\\node_modules\\@vant\\weapp\\lib\\button\\index',
    })).toEqual({
      't-button': '/npm/tdesign-miniprogram/miniprogram_dist/button/button',
      'van-button': '/npm/@vant/weapp/lib/button/index',
    })
  })

  test('should keep adjusting after a component outside node_modules', () => {
    expect(adjust({
      'local-comp': '../../components/local/index',
      'plugin-comp': 'plugin://vendor/node_modules',
      't-button': '../../../node_modules/tdesign-miniprogram/miniprogram_dist/button/button',
    })).toEqual({
      'local-comp': '../../components/local/index',
      'plugin-comp': 'plugin://vendor/node_modules',
      't-button': '/npm/tdesign-miniprogram/miniprogram_dist/button/button',
    })
  })

  test('should only treat a whole node_modules directory as npm', () => {
    expect(adjust({
      'my-comp': '../../my_node_modules_backup/comp/index',
    })).toEqual({
      'my-comp': '../../my_node_modules_backup/comp/index',
    })
  })
})

describe.each([
  ['MiniPlugin', MiniPlugin],
  ['HarmonyPlugin', HarmonyPlugin],
])('%s compileFile', (name, Plugin: any) => {
  let root: string

  function write (file: string, content: string) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), content)
  }

  function createPlugin (options: Record<string, unknown> = {}) {
    const plugin = Object.create(Plugin.prototype)
    plugin.context = root
    plugin.options = {
      ...options,
      sourceDir: path.join(root, 'src'),
      combination: { config: {}, chain: { toConfig: () => ({ resolve: { alias: {} } }) } },
      fileType: { templ: '.wxml', style: '.wxss', config: '.json', script: '.js' },
    }
    plugin.components = new Set()
    plugin.nativeComponents = new Map()
    plugin.filesConfig = {}
    plugin.getComponentConfig = () => ({ thirdPartyComponents: new Map() })
    return plugin
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-using-components-'))
    write('node_modules_backup/button/index.js', '')
    write('node_modules_backup/button/index.json', '{"component": true}')
    write('node_modules_backup/button/index.wxml', '')
    for (const page of ['home', 'about']) {
      write(`src/pages/${page}/index.js`, '')
      write(`src/pages/${page}/index.json`, '{"usingComponents": {"btn": "../../../node_modules_backup/button/index"}}')
    }
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  test('should point a folder named like node_modules to the component it emits', () => {
    const plugin = createPlugin()
    for (const page of ['home', 'about']) {
      const name = `pages/${page}/index`
      plugin.compileFile({ name, path: path.join(root, 'src', `${name}.js`), isNative: true })
    }

    const emitted = Array.from(plugin.components as Set<{ name: string }>).map(c => c.name)
    expect(emitted).toEqual(['npm_backup/button/index'])
    for (const page of ['home', 'about']) {
      const config = plugin.filesConfig[plugin.getConfigFilePath(`pages/${page}/index`)].content
      plugin.adjustConfigContent(config)
      expect(config.usingComponents.btn).toBe(`/${emitted[0]}`)
    }
  })

  // HarmonyPlugin has no skipProcessUsingComponents option
  ;(name === 'MiniPlugin' ? test : test.skip)('should keep the reference when skipProcessUsingComponents is on', () => {
    const plugin = createPlugin({ skipProcessUsingComponents: true })
    const page = 'pages/home/index'
    plugin.compileFile({ name: page, path: path.join(root, 'src', `${page}.js`), isNative: true })

    const config = plugin.filesConfig[plugin.getConfigFilePath(page)].content
    plugin.adjustConfigContent(config)
    expect(config.usingComponents.btn).toBe('../../../node_modules_backup/button/index')
  })
})
