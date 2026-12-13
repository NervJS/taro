import { runInNewContext } from 'node:vm'

import { transformSync } from '@babel/core'

import appLoader from '../src/app'
import pageLoader from '../src/page'

function executeAppLoader (sharedRuntime, mode = {}, initialShared = {}) {
  const options = {
    loaderMeta: {
      importFrameworkStatement: '',
      frameworkArgs: 'null, null, config',
      creator: 'createReactApp',
      creatorLocation: '@tarojs/plugin-framework-react/dist/runtime',
    },
    ...mode,
    config: { appId: 'custom-app' },
    runtimePath: [],
    pxTransformConfig: { designWidth: 750, deviceRatio: {} },
    sharedRuntime,
    sharedRuntimePkgId: 'multi-packagePkg',
    sharedRuntimeGlobalKey: '__testShared',
  }
  const generated = appLoader.call({
    getOptions: () => options,
    resourcePath: '/src/app.tsx',
    context: '/src',
    utils: { contextify: (_ctx, req) => req },
    _compilation: { outputOptions: { globalObject: 'wx' } },
  }, 'export default {}')
  const code = transformSync(generated, {
    configFile: false,
    babelrc: false,
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
  }).code
  let receivedConfig
  const shared = initialShared
  const Current = { app: null }
  let registeredAtLaunch
  const createdApp = { onLaunch () { registeredAtLaunch = shared.__pkgApps?.[options.sharedRuntimePkgId] } }
  const modules = {
    '@tarojs/runtime': { window: {}, Current },
    '@tarojs/plugin-framework-react/dist/runtime': {
      createReactApp (_component, _react, _dom, config) {
        receivedConfig = config
        Current.app = createdApp
        return createdApp
      },
    },
    '@tarojs/taro': { initPxTransform () {} },
  }
  const sandbox = {
    wx: { __testShared: shared },
    exports: {},
    App: app => { registeredAtLaunch = shared.__pkgApps?.[options.sharedRuntimePkgId]; return app },
    require (name) {
      if (name in modules) return modules[name]
      if (name.startsWith('!')) return { __esModule: true, default: () => null }
      throw new Error(`Unexpected app dependency: ${name}`)
    },
  }
  runInNewContext(code, sandbox)
  return { receivedConfig, shared, Current, createdApp, registeredAtLaunch, sandbox }
}

describe('shared app loader query compatibility gate', () => {
  it('shared App passes package marker to the framework before creating its rendering container', () => {
    const { receivedConfig, shared } = executeAppLoader(true)
    expect(receivedConfig.appId).toBe('multi-packagePkg')
    expect(receivedConfig.__taroSharedRuntimePkgId).toBe('multi-packagePkg')
    expect(shared.__currentPkgId).toBe('multi-packagePkg')
  })

  it.each([{}, { blended: true }, { newBlended: true }])('registers a hot-loaded App before lifecycle execution and restores it for its pages (%j)', (mode) => {
    const appA = {}
    const initialShared = { __rtActivated: true, __pkgApps: { pkg_a: appA } }
    const { shared, Current, createdApp, registeredAtLaunch, sandbox } = executeAppLoader(true, mode, initialShared)
    shared['@tarojs/runtime'] = { Current }
    expect(shared.__pkgApps['multi-packagePkg']).toBe(createdApp)
    expect(registeredAtLaunch).toBe(createdApp)
    let observedApp, registeredPage
    const options = {
      name: 'pages/index/index',
      behaviorsName: 'behaviors',
      sharedRuntime: true,
      sharedRuntimePkgId: 'multi-packagePkg',
      sharedRuntimeGlobalKey: '__testShared',
      config: { 'pages/index/index.config': { path: '/src/pages/index/index.config', content: {} } },
      loaderMeta: { isNeedRawLoader: false },
    }
    const previous = process.env.TARO_PLATFORM
    process.env.TARO_PLATFORM = 'mini'
    let generated
    try {
      generated = pageLoader.call({
        getOptions: () => options,
        resourcePath: '/src/pages/index/index.jsx',
        context: '/src/pages/index',
        utils: { contextify: (_ctx, req) => req },
        _compilation: { outputOptions: { globalObject: 'wx' } },
      }, 'export default {}')
    } finally {
      if (previous === undefined) delete process.env.TARO_PLATFORM
      else process.env.TARO_PLATFORM = previous
    }
    const code = transformSync(generated, { configFile: false, babelrc: false, plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')] }).code
    const requireModule = sandbox.require
    sandbox.require = name => name === '@tarojs/runtime'
      ? { createPageConfig: () => ({ onLoad () { observedApp = Current.app } }) }
      : requireModule(name)
    sandbox.Page = config => { registeredPage = config }
    runInNewContext(code, sandbox)
    Current.app = appA
    registeredPage.onLoad()
    expect(observedApp).toBe(createdApp)
  })

  it('non-shared custom appId does not opt into shared root lookup', () => {
    const { receivedConfig, shared } = executeAppLoader(false)
    expect(receivedConfig).toEqual({ appId: 'custom-app' })
    expect(shared.__currentPkgId).toBeUndefined()
  })
})
