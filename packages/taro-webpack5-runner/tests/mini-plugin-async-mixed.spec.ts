import { describe, expect, test } from 'vitest'

import MiniPlugin from '../src/plugins/MiniPlugin'

describe('MiniPlugin.applyAsyncSubPackagePlugin mixed-config guard', () => {
  test('throws when legacy asyncSubPackage and top-level asyncSubPackages coexist', () => {
    const fake = {
      subPackageIndiePlugin: {
        getAsyncSubPackageRootMap: () => new Map([['pages/sub1', 'pages/sub1-async']]),
        getAsyncSubPackageRuntimeRoots: () => [],
      },
      appConfig: {
        asyncSubPackages: [{ test: 'components/heavy/index', root: 'pages/heavy-async' }],
      },
      asyncSubPackagePlugin: null,
    } as any

    expect(() => (MiniPlugin.prototype as any).applyAsyncSubPackagePlugin.call(fake, {}))
      .toThrow(/不允许同时使用旧的 subPackageIndie 异步配置与顶层 asyncSubPackages/)
  })

  test('rejects deprecated mainPackageRoot combined with top-level asyncSubPackages', () => {
    const fake = {
      subPackageIndiePlugin: {
        getAsyncSubPackageRootMap: () => new Map(),
        getAsyncSubPackageRuntimeRoots: () => [],
        getAllMainPackageRoots: () => ['pages/order'],
      },
      appConfig: {
        asyncSubPackages: [{ test: 'components/heavy/index', root: 'pages/heavy-async' }],
      },
      asyncSubPackagePlugin: null,
    } as any

    expect(() => (MiniPlugin.prototype as any).applyAsyncSubPackagePlugin.call(fake, {}))
      .toThrow(/mainPackageRoot 已废弃.*asyncSubPackages/)
  })
})

describe('reserved shared runtime root validation', () => {
  const loadConfig = (sharedRuntime: boolean, content: any, modifyAppConfig?: (config: any) => void) => {
    const fake = {
      appEntry: '/project/src/app.ts',
      compileFile () {},
      getConfigFilePath: () => 'app.config',
      filesConfig: { 'app.config': { content } },
      options: { combination: { config: { sharedRuntime, modifyAppConfig } } },
      isWeappSubPackageIndieEnabled: () => true,
    } as any
    return MiniPlugin.prototype.getAppConfig.call(fake)
  }

  test.each(['subPackages', 'subpackages'])('rejects conflicts after plugin changes (%s)', async (key) => {
    await expect(loadConfig(true, { pages: ['pages/index/index'] }, config => {
      config[key] = [{ root: 'shared-async-v1', pages: ['index'] }]
    })).rejects.toThrow('shared-async-v1')
  })

  test('rejects components added by a plugin under the reserved directory', async () => {
    await expect(loadConfig(true, { pages: ['pages/index/index'] }, config => {
      config.components = ['shared-async-v1/index']
    })).rejects.toThrow('shared-async-v1')
  })

  test('allows unrelated components and does not reserve components when disabled', async () => {
    await expect(loadConfig(true, { components: ['components/card/index'] })).resolves.toEqual({ components: ['components/card/index'] })
    const content = { components: ['shared-async-v1/index'] }
    await expect(loadConfig(false, content)).resolves.toBe(content)
  })

  test('does not reserve the directory when shared runtime is disabled', async () => {
    const content = { pages: [], subPackages: [{ root: 'shared-async-v1', pages: ['index'] }] }
    await expect(loadConfig(false, content)).resolves.toBe(content)
  })
})
