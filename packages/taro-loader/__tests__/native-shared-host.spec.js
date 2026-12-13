import { runInNewContext } from 'node:vm'

import { transformSync } from '@babel/core'

import nativeLoader from '../src/native-component'

function execute (sharedRuntime) {
  const options = {
    name: 'components/card/index',
    runtimePath: [],
    config: { 'components/card/index.config': { path: '/src/components/card/index.config', content: {} } },
    loaderMeta: {
      isNeedRawLoader: false,
      creatorLocation: 'framework',
      frameworkArgs: 'React, ReactDOM, config',
      importFrameworkStatement: 'var React = {}, ReactDOM = {}',
    },
    sharedRuntime,
    sharedRuntimePkgId: 'pkg',
    sharedRuntimeGlobalKey: '__shared',
  }
  const generated = nativeLoader.call({
    getOptions: () => options,
    resourcePath: '/src/components/card/index.jsx',
    context: '/src/components/card',
    utils: { contextify: (_context, request) => request },
    _compilation: { outputOptions: { globalObject: 'miniHost' } },
  }, 'export default {}')
  const code = transformSync(generated, { configFile: false, babelrc: false, plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')] }).code
  const shared = {}; const createNativeComponentConfig = jest.fn(() => ({}))
  runInNewContext(code, {
    miniHost: { __shared: shared },
    exports: {},
    Component () {},
    require: name => name === 'framework' ? { createNativeComponentConfig } : { default: () => null },
  })
  return { shared, createNativeComponentConfig, generated }
}

describe('shared native loader host reference', () => {
  it('passes the actual output.globalObject shared instance without serializing it into config', () => {
    const { shared, createNativeComponentConfig } = execute(true)
    const args = createNativeComponentConfig.mock.calls[0]
    expect(args[4]).toBe(shared)
    expect(args[3]).toEqual(expect.objectContaining({ isNativeShared: true, pkgId: 'pkg' }))
    expect(Object.values(args[3])).not.toContain(shared)
  })

  it('keeps the non-shared call signature unchanged', () => {
    const { createNativeComponentConfig, generated } = execute(false)
    expect(createNativeComponentConfig.mock.calls[0]).toHaveLength(4)
    expect(generated).not.toContain('miniHost["__shared"]')
  })
})
