import generateProjectConfig from '../presets/files/generateProjectConfig'

describe('generateProjectConfig', () => {
  it('should write miniprogramRoot as an empty string so miniprogram-ci accepts the dist project config', () => {
    const methods: Record<string, (opts: any) => void> = {}
    const writeFileToDist = jest.fn()
    const ctx: any = {
      registerMethod: (name: string, fn: (opts: any) => void) => {
        methods[name] = fn
      },
      runOpts: {},
      paths: { appPath: '/app', sourcePath: '/app/src', outputPath: '/app/dist' },
      helper: {
        printLog: jest.fn(),
        processTypeEnum: { REMIND: 'REMIND', GENERATE: 'GENERATE' },
        fs: {
          existsSync: () => true,
          readJSONSync: () => ({ appid: 'wx123', miniprogramRoot: 'miniprogram/' })
        }
      },
      writeFileToDist,
      initialConfig: { logger: { quiet: true } }
    }

    generateProjectConfig(ctx)
    methods.generateProjectConfig({ srcConfigName: 'project.config.json', distConfigName: 'project.config.json' })

    expect(writeFileToDist).toHaveBeenCalledTimes(1)
    const { content } = writeFileToDist.mock.calls[0][0]
    expect(JSON.parse(content).miniprogramRoot).toBe('')
  })
})
