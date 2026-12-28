import buildCommand from '../presets/commands/build'
import * as hooks from '../presets/constant'

jest.mock('@tarojs/plugin-doctor', () => ({ MessageKind: {}, validateConfig: jest.fn() }))

describe('shared runtime build guards', () => {
  let log: jest.SpyInstance
  let exit: jest.SpyInstance
  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => {})
    exit = jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`) })
  })
  afterEach(() => { log.mockRestore(); exit.mockRestore() })

  const run = (compiler: any, initialCompiler: any = compiler, sharedRuntime = true, overrides: {
    config?: Record<string, any>
    initialConfig?: Record<string, any>
    modifyAppConfig?: (config: any) => void | Promise<void>
  } = {}) => {
    let command: any
    const applyPlugins = jest.fn(async (plugin: any) => {
      if (plugin?.name === hooks.MODIFY_APP_CONFIG) await overrides.modifyAppConfig?.(plugin.opts.appConfig)
    })
    const ensureDirSync = jest.fn()
    buildCommand({
      registerCommand: options => { command = options },
      initialConfig: { framework: 'react', compiler: initialCompiler, ...overrides.initialConfig },
      helper: { fs: { existsSync: () => true, ensureDirSync }, chalk: { red: (s: string) => s }, PROJECT_CONFIG: 'config' },
      paths: { configPath: '/project/config', outputPath: '/project/dist' },
      applyPlugins,
    } as any)
    return {
      result: command.fn({ options: { platform: 'weapp', sharedRuntime, noCheck: true, args: {} }, config: { compiler, ...overrides.config }, _: [] }),
      applyPlugins,
      ensureDirSync,
      getPlatformConfig: () => applyPlugins.mock.calls.find(([plugin]) => plugin?.name === 'weapp')?.[0].opts.config,
    }
  }

  test.each(['vite', { type: 'vite' }, 'rspack', { type: 'rspack' }])('rejects unsupported compiler %p before platform dispatch', async (compiler) => {
    const type = typeof compiler === 'string' ? compiler : compiler.type
    const { result, applyPlugins, ensureDirSync } = run(compiler)
    await expect(result).rejects.toThrow('exit:1')
    expect(log).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`webpack5.*${type}`)))
    expect(applyPlugins).not.toHaveBeenCalled()
    expect(ensureDirSync).not.toHaveBeenCalled()
  })

  test('checks the final compiler override rather than the initial config alone', async () => {
    const { result, applyPlugins } = run({ type: 'vite' }, 'webpack5')
    await expect(result).rejects.toThrow('exit:1')
    expect(applyPlugins).not.toHaveBeenCalled()
  })

  test.each([undefined, 'webpack5', { type: 'webpack5' }])('accepts default/webpack5 compiler %p', async (compiler) => {
    const { result, applyPlugins } = run(compiler)
    await expect(result).resolves.toBeUndefined()
    expect(applyPlugins).toHaveBeenCalledWith(expect.objectContaining({
      name: 'weapp', opts: expect.objectContaining({ config: expect.objectContaining({ sharedRuntime: true }) }),
    }))
  })

  test.each(['vite', 'rspack'])('does not restrict %s when shared runtime is disabled', async (compiler) => {
    await expect(run(compiler, compiler, false).result).resolves.toBeUndefined()
  })

  describe('prerender compatibility', () => {
    test.each([
      { config: { prerender: { pages: ['pages/index/index'] } } },
      { config: { prerender: true } },
      { initialConfig: { mini: { prerender: { pages: ['pages/index/index'] } } } },
    ])('rejects non-empty prerender before output or platform dispatch: %p', async (overrides) => {
      const { result, applyPlugins, ensureDirSync } = run('webpack5', 'webpack5', true, overrides)
      await expect(result).rejects.toThrow('exit:1')
      expect(log).toHaveBeenCalledWith(expect.stringContaining('--shared-runtime 不支持与 prerender'))
      expect(applyPlugins).not.toHaveBeenCalled()
      expect(ensureDirSync).not.toHaveBeenCalled()
    })

    test.each([undefined, false, {}])('accepts empty/disabled prerender: %p', async (prerender) => {
      const { result, getPlatformConfig } = run('webpack5', 'webpack5', true, { config: { prerender } })
      await expect(result).resolves.toBeUndefined()
      expect(getPlatformConfig().sharedRuntime).toBe(true)
    })

    test('uses the final empty prerender override instead of the initial enabled config', async () => {
      const { result } = run('webpack5', 'webpack5', true, {
        config: { prerender: {} },
        initialConfig: { mini: { prerender: { pages: ['pages/index/index'] } } },
      })
      await expect(result).resolves.toBeUndefined()
      expect(exit).not.toHaveBeenCalled()
    })

    test('does not restrict prerender when shared runtime is disabled', async () => {
      await expect(run('webpack5', 'webpack5', false, { config: { prerender: true } }).result).resolves.toBeUndefined()
      expect(exit).not.toHaveBeenCalled()
    })
  })

  describe('independent subpackage compatibility', () => {
    test.each(['subPackages', 'subpackages'])('allows ordinary subpackages in %s', async (key) => {
      const { result, getPlatformConfig } = run('webpack5')
      await result
      const appConfig = {
        pages: ['pages/index/index'],
        [key]: [
          { root: 'business', pages: ['index'] },
          { root: 'other', pages: ['index'], independent: false },
        ]
      }
      await expect(getPlatformConfig().modifyAppConfig(appConfig)).resolves.toBeUndefined()
      expect(exit).not.toHaveBeenCalled()
    })

    test.each(['subPackages', 'subpackages'])('rejects independent subpackages in %s and reports their roots', async (key) => {
      const { result, getPlatformConfig } = run('webpack5')
      await result
      const appConfig = {
        [key]: [
          { root: 'business', pages: ['index'] },
          { root: 'isolated-a', pages: ['index'], independent: true },
          { root: 'isolated-b', pages: ['index'], independent: true },
        ]
      }
      await expect(getPlatformConfig().modifyAppConfig(appConfig)).rejects.toThrow('exit:1')
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/independent.*isolated-a、isolated-b/))
    })

    test.each(['subPackages', 'subpackages'])('checks %s after asynchronous plugin modifications', async (key) => {
      const appConfig: any = { pages: ['pages/index/index'] }
      const { result, getPlatformConfig, applyPlugins } = run('webpack5', 'webpack5', true, {
        async modifyAppConfig (config) {
          await Promise.resolve()
          config[key] = [{ root: 'plugin-isolated', pages: ['index'], independent: true }]
        },
      })
      await result
      await expect(getPlatformConfig().modifyAppConfig(appConfig)).rejects.toThrow('exit:1')
      expect(applyPlugins).toHaveBeenCalledWith({ name: hooks.MODIFY_APP_CONFIG, opts: { appConfig } })
      expect(log).toHaveBeenCalledWith(expect.stringContaining('plugin-isolated'))
    })

    test('accepts a subpackage after a plugin removes its independent flag', async () => {
      const { result, getPlatformConfig } = run('webpack5', 'webpack5', true, {
        modifyAppConfig (config) { config.subPackages[0].independent = false },
      })
      await result
      await expect(getPlatformConfig().modifyAppConfig({
        subPackages: [
          { root: 'business', pages: ['index'], independent: true },
        ]
      })).resolves.toBeUndefined()
      expect(exit).not.toHaveBeenCalled()
    })

    test('allows an app without subpackage declarations', async () => {
      const { result, getPlatformConfig } = run('webpack5')
      await result
      await expect(getPlatformConfig().modifyAppConfig({ pages: ['pages/index/index'] })).resolves.toBeUndefined()
      expect(exit).not.toHaveBeenCalled()
    })

    test('does not restrict independent subpackages when shared runtime is disabled', async () => {
      const { result, getPlatformConfig } = run('webpack5', 'webpack5', false)
      await result
      await expect(getPlatformConfig().modifyAppConfig({
        subPackages: [
          { root: 'business', pages: ['index'], independent: true },
        ]
      })).resolves.toBeUndefined()
      expect(exit).not.toHaveBeenCalled()
    })
  })
})
