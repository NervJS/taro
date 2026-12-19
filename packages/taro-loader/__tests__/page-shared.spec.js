import { runInNewContext } from 'node:vm'

import { transformSync } from '@babel/core'

import pageLoader from '../src/page'

function executePageLoader (sharedRuntime, pkgId = 'pkg_a') {
  const options = {
    name: 'pages/index/index',
    behaviorsName: 'behaviors',
    config: {
      'pages/index/index.config': {
        path: '/src/pages/index/index.config',
        content: {},
      },
    },
    loaderMeta: {
      isNeedRawLoader: false,
    },
    sharedRuntime,
    sharedRuntimePkgId: pkgId,
    sharedRuntimeGlobalKey: '__testShared',
  }
  const prevPlatform = process.env.TARO_PLATFORM
  process.env.TARO_PLATFORM = 'mini'
  let generated
  try {
    generated = pageLoader.call({
      getOptions: () => options,
      resourcePath: '/src/pages/index/index.tsx',
      context: '/src/pages/index',
      utils: { contextify: (_ctx, req) => req },
      _compilation: { outputOptions: { globalObject: 'wx' } },
    }, 'export default {}')
  } finally {
    if (prevPlatform === undefined) delete process.env.TARO_PLATFORM
    else process.env.TARO_PLATFORM = prevPlatform
  }

  const code = transformSync(generated, {
    configFile: false,
    babelrc: false,
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
  }).code

  const appA = { name: 'App_A' }
  const appB = { name: 'App_B' }
  const shared = {
    __pkgApps: { [pkgId]: appA },
    '@tarojs/runtime': { Current: { app: appB } },
  }
  const lifecycleCalls = []
  let registeredPageConfig
  const modules = {
    '@tarojs/runtime': {
      createPageConfig () {
        return {
          onLoad () { lifecycleCalls.push(['onLoad', shared['@tarojs/runtime'].Current.app]) },
          onShow () { lifecycleCalls.push(['onShow', shared['@tarojs/runtime'].Current.app]) },
          onUnload () { lifecycleCalls.push(['onUnload', shared['@tarojs/runtime'].Current.app]) },
        }
      },
    },
  }

  runInNewContext(code, {
    wx: { __testShared: shared },
    exports: {},
    Page: cfg => {
      registeredPageConfig = cfg
      return cfg
    },
    require (name) {
      if (name in modules) return modules[name]
      if (name.startsWith('!')) return { __esModule: true, default: () => null }
      throw new Error(`Unexpected page dependency: ${name}`)
    },
  })

  return { registeredPageConfig, shared, appA, appB, lifecycleCalls }
}

describe('shared page loader App isolation', () => {
  it('restores Current.app to the page package App on onLoad, onShow, and onUnload', () => {
    const { registeredPageConfig, shared, appA, appB, lifecycleCalls } = executePageLoader(true)

    registeredPageConfig.onLoad()
    expect(shared['@tarojs/runtime'].Current.app).toBe(appA)

    shared['@tarojs/runtime'].Current.app = appB
    registeredPageConfig.onShow()
    expect(shared['@tarojs/runtime'].Current.app).toBe(appA)

    shared['@tarojs/runtime'].Current.app = appB
    registeredPageConfig.onUnload()
    expect(shared['@tarojs/runtime'].Current.app).toBe(appA)

    expect(lifecycleCalls).toEqual([
      ['onLoad', appA],
      ['onShow', appA],
      ['onUnload', appA],
    ])
  })
})
