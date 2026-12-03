import buildCommand from '../presets/commands/build'

jest.mock('@tarojs/plugin-doctor', () => ({ MessageKind: {}, validateConfig: jest.fn() }))

describe('shared runtime compiler guard', () => {
  let log: jest.SpyInstance
  let exit: jest.SpyInstance
  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => {})
    exit = jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`) })
  })
  afterEach(() => { log.mockRestore(); exit.mockRestore() })

  const run = (compiler: any, initialCompiler: any = compiler, sharedRuntime = true) => {
    let command: any
    const applyPlugins = jest.fn(async () => {})
    const ensureDirSync = jest.fn()
    buildCommand({
      registerCommand: options => { command = options },
      initialConfig: { framework: 'react', compiler: initialCompiler },
      helper: { fs: { existsSync: () => true, ensureDirSync }, chalk: { red: (s: string) => s }, PROJECT_CONFIG: 'config' },
      paths: { configPath: '/project/config', outputPath: '/project/dist' },
      applyPlugins,
    } as any)
    return {
      result: command.fn({ options: { platform: 'weapp', sharedRuntime, noCheck: true, args: {} }, config: { compiler }, _: [] }),
      applyPlugins,
      ensureDirSync,
    }
  }

  test.each(['vite', { type: 'vite' }])('rejects unsupported compiler %p before platform dispatch', async (compiler) => {
    const { result, applyPlugins, ensureDirSync } = run(compiler)
    await expect(result).rejects.toThrow('exit:1')
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/webpack5.*vite/))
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

  test('does not restrict Vite when shared runtime is disabled', async () => {
    await expect(run('vite', 'vite', false).result).resolves.toBeUndefined()
  })
})
