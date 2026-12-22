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

  function addComponent (dir: string) {
    write(`${dir}/index.js`, '')
    write(`${dir}/index.json`, '{"component": true}')
    write(`${dir}/index.wxml`, '')
  }

  function addPage (page: string, usingComponents: Record<string, string>) {
    write(`src/pages/${page}/index.js`, '')
    write(`src/pages/${page}/index.json`, JSON.stringify({ usingComponents }))
  }

  // Runs compileFile on the pages, then writes every page and component config as the build does
  function build (pages: string[], options: Record<string, unknown> = {}, afterCompile?: (plugin: any) => void) {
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
    plugin.hooks = { modifyConfig: { call: (config: unknown) => config } }
    plugin.getComponentConfig = () => ({ thirdPartyComponents: new Map() })

    const compilation = { assets: {} as Record<string, { source: () => string | Buffer }> }
    class RawSource {
      content: string
      constructor (content: string) { this.content = content }
      source () { return this.content }
    }
    const compiler = { webpack: { sources: { RawSource } } }
    const pageFiles = pages.map(page => {
      const file = { name: `pages/${page}/index`, path: path.join(root, 'src', `pages/${page}/index.js`), isNative: true }
      plugin.compileFile(file)
      return file
    })
    afterCompile?.(plugin)
    for (const component of plugin.components) {
      plugin.generateConfigFile(compilation, compiler, component.path, JSON.parse(fs.readFileSync(component.path.replace(/\.js$/, '.json'), 'utf8')))
    }
    for (const file of pageFiles) {
      plugin.generateConfigFile(compilation, compiler, file.path, plugin.filesConfig[plugin.getConfigFilePath(file.name)].content)
    }
    const pageConfigs = Object.fromEntries(pages.map(page => [page, JSON.parse(compilation.assets[`pages/${page}/index.json`].source().toString())]))
    return { assets: compilation.assets, pageConfigs }
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-using-components-'))
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  test.each([
    ['a folder named like node_modules', 'node_modules_backup/button', '/npm_backup/button/index'],
    ['node_modules below another folder', 'npm-packages/node_modules/pkg/button', '/npm-packages/npm/pkg/button/index'],
    ['node_modules at the project root', 'node_modules/pkg/button', '/npm/pkg/button/index'],
  ])('should point the pages at the config emitted for a component in %s', (_case, dir, expected) => {
    addComponent(dir)
    addPage('home', { btn: `../../../${dir}/index` })
    addPage('about', { btn: `../../../${dir}/index` })

    const { assets, pageConfigs } = build(['home', 'about'])

    for (const config of Object.values(pageConfigs)) {
      expect(config.usingComponents.btn).toBe(expected)
      expect(assets).toHaveProperty([`${config.usingComponents.btn.slice(1)}.json`])
    }
  })

  test('should point the page at the config emitted for a platform-specific component entry', () => {
    const taroEnv = process.env.TARO_ENV
    process.env.TARO_ENV = 'weapp'
    try {
      write('node_modules/pkg/button/index.weapp.js', '')
      write('node_modules/pkg/button/index.weapp.json', '{"component": true}')
      write('node_modules/pkg/button/index.weapp.wxml', '')
      addPage('home', { btn: '../../../node_modules/pkg/button/index' })

      const { assets, pageConfigs } = build(['home'])

      expect(pageConfigs.home.usingComponents.btn).toBe('/npm/pkg/button/index')
      expect(assets).toHaveProperty([`${pageConfigs.home.usingComponents.btn.slice(1)}.json`])
    } finally {
      if (taroEnv === undefined) {
        delete process.env.TARO_ENV
      } else {
        process.env.TARO_ENV = taroEnv
      }
    }
  })

  test('should point a reference added after the components were collected at the emitted config', () => {
    const ref = '../../../npm-packages/node_modules/pkg/button/index'
    addComponent('npm-packages/node_modules/pkg/button')
    addPage('home', { button: ref })

    // like a modifyMiniConfigs hook, which runs after compileFile has collected the components
    const { assets, pageConfigs } = build(['home'], {}, plugin => {
      plugin.filesConfig[plugin.getConfigFilePath('pages/home/index')].content.usingComponents['second-button'] = ref
    })

    for (const name of ['button', 'second-button']) {
      expect(pageConfigs.home.usingComponents[name]).toBe('/npm-packages/npm/pkg/button/index')
      expect(assets).toHaveProperty([`${pageConfigs.home.usingComponents[name].slice(1)}.json`])
    }
  })

  test('should keep the /npm fallback for a reference added after the components were collected to a component that was not collected', () => {
    // a native component that is only copied (e.g. by copy.patterns to dist/npm/pkg/button), never compiled
    addComponent('npm-packages/node_modules/pkg/button')
    addPage('home', {})

    const { assets, pageConfigs } = build(['home'], {}, plugin => {
      plugin.filesConfig[plugin.getConfigFilePath('pages/home/index')].content.usingComponents.button = '../../../npm-packages/node_modules/pkg/button/index'
    })

    expect(pageConfigs.home.usingComponents.button).toBe('/npm/pkg/button/index')
    expect(assets).not.toHaveProperty(['npm-packages/npm/pkg/button/index.json'])
  })

  test('should keep a reference added after the components were collected when it is not in a node_modules directory', () => {
    // a native component copied as is (e.g. by copy.patterns), in a folder whose name only contains node_modules
    const ref = '../../my_node_modules_backup/button/index'
    addComponent('src/my_node_modules_backup/button')
    addPage('home', {})

    const { pageConfigs } = build(['home'], {}, plugin => {
      plugin.filesConfig[plugin.getConfigFilePath('pages/home/index')].content.usingComponents.button = ref
    })

    expect(pageConfigs.home.usingComponents.button).toBe(ref)
  })

  // HarmonyPlugin has no skipProcessUsingComponents option
  ;(name === 'MiniPlugin' ? test : test.skip)('should keep the reference when skipProcessUsingComponents is on', () => {
    addComponent('node_modules_backup/button')
    addPage('home', { btn: '../../../node_modules_backup/button/index' })

    const { pageConfigs } = build(['home'], { skipProcessUsingComponents: true })

    expect(pageConfigs.home.usingComponents.btn).toBe('../../../node_modules_backup/button/index')
  })
})
