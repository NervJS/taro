import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import CLI from '../cli'
import Project from '../create/project'

jest.mock('@tarojs/service')
jest.mock('@tarojs/helper', () => ({
  chalk: {
    blueBright: jest.fn((text) => text),
    green: jest.fn((text) => text),
    red: jest.fn((text) => text)
  },
  DEFAULT_TEMPLATE_SRC: 'https://github.com/NervJS/taro-project-templates',
  DEFAULT_TEMPLATE_SRC_GITEE: 'https://gitee.com/o2team/taro-project-templates',
  dotenvParse: jest.fn(() => ({})),
  fs: {
    ensureDirSync: jest.fn(),
    existsSync: jest.fn(() => false),
    readdirSync: jest.fn(() => [])
  },
  getUserHomeDir: jest.fn(() => '/tmp'),
  patchEnv: jest.fn(() => ({})),
  SOURCE_DIR: 'src',
  TARO_BASE_CONFIG: 'index.json',
  TARO_CONFIG_FOLDER: '.taro'
}))

jest.mock('@tarojs/shared', () => ({
  isArray: Array.isArray
}), { virtual: true })

jest.mock('@tarojs/binding', () => ({
  CompilerType: {
    Vite: 'vite',
    Webpack5: 'webpack5'
  },
  createProject: jest.fn(() => Promise.resolve()),
  CSSType: {
    None: 'none'
  },
  FrameworkType: {
    React: 'react'
  },
  NpmType: {
    Npm: 'npm'
  },
  PeriodType: {
    CreateAPP: 'createApp'
  }
}))

const checkNodeVersion = require('../../bin/check-node-version')
const { runPostinstall } = require('../../postinstall')
const helper = require('@tarojs/helper')

const CLI_PKG_DIR = path.resolve(__dirname, '../..')
const CLI_PKG_VERSION = JSON.parse(fs.readFileSync(path.join(CLI_PKG_DIR, 'package.json'), 'utf-8')).version
const SEMVER_NODE_PATH = path.dirname(path.dirname(require.resolve('semver/package.json')))

function withMockedProcessVersion<T> (version: string, fn: () => T): T {
  const originalDescriptor = Object.getOwnPropertyDescriptor(process, 'version')
  Object.defineProperty(process, 'version', {
    value: version,
    configurable: true
  })
  try {
    return fn()
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(process, 'version', originalDescriptor)
    }
  }
}

function createIsolatedCliFixture (mode: 'poisoned' | 'stub') {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-cli-node-gate-'))
  const binDir = path.join(tmpDir, 'bin')
  const distDir = path.join(tmpDir, 'dist')
  const sentinelPath = path.join(tmpDir, 'heavy-loaded.flag')

  fs.mkdirSync(binDir, { recursive: true })
  fs.mkdirSync(distDir, { recursive: true })

  fs.copyFileSync(path.join(CLI_PKG_DIR, 'package.json'), path.join(tmpDir, 'package.json'))
  fs.copyFileSync(path.join(CLI_PKG_DIR, 'bin/taro'), path.join(binDir, 'taro'))
  fs.copyFileSync(path.join(CLI_PKG_DIR, 'bin/check-node-version.js'), path.join(binDir, 'check-node-version.js'))
  fs.copyFileSync(path.join(CLI_PKG_DIR, 'postinstall.js'), path.join(tmpDir, 'postinstall.js'))

  const preloadPath = path.join(tmpDir, 'mock-version.js')
  fs.writeFileSync(preloadPath, [
    'if (process.env.TEST_NODE_VERSION) {',
    "  Object.defineProperty(process, 'version', { value: process.env.TEST_NODE_VERSION, configurable: true })",
    '}'
  ].join('\n'))

  if (mode === 'poisoned') {
    const poisonedCode = [
      "const fs = require('fs')",
      `fs.writeFileSync(${JSON.stringify(sentinelPath)}, 'loaded')`,
      "throw new Error('HEAVY_MODULE_SHOULD_NOT_BE_LOADED')"
    ].join('\n')
    fs.writeFileSync(path.join(distDir, 'util.js'), poisonedCode)
    fs.writeFileSync(path.join(distDir, 'cli.js'), poisonedCode)
  } else {
    fs.writeFileSync(path.join(distDir, 'util.js'), [
      'module.exports = {',
      "  printPkgVersion () { console.log('BANNER_PRINTED') }",
      '}'
    ].join('\n'))
    fs.writeFileSync(path.join(distDir, 'cli.js'), [
      "const { assertNodeVersionForProgrammatic } = require('../bin/check-node-version')",
      'class StubCLI {',
      '  constructor () { assertNodeVersionForProgrammatic() }',
      "  run () { console.log('CLI_RUN_OK') }",
      '}',
      'module.exports = { default: StubCLI }'
    ].join('\n'))
  }

  return {
    tmpDir,
    binTaroPath: path.join(binDir, 'taro'),
    postinstallPath: path.join(tmpDir, 'postinstall.js'),
    preloadPath,
    sentinelPath,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

describe('PR 3.3 runtime entry integration & side-effect guards', () => {
  beforeEach(() => {
    checkNodeVersion.resetNodeVersionWarningState()
    jest.clearAllMocks()
  })

  afterEach(() => {
    checkNodeVersion.resetNodeVersionWarningState()
  })

  describe('bin/taro early gating before loading dist/util and dist/cli', () => {
    let poisonedFixture: ReturnType<typeof createIsolatedCliFixture>
    let stubFixture: ReturnType<typeof createIsolatedCliFixture>

    beforeAll(() => {
      poisonedFixture = createIsolatedCliFixture('poisoned')
      stubFixture = createIsolatedCliFixture('stub')
    })

    afterAll(() => {
      poisonedFixture.cleanup()
      stubFixture.cleanup()
    })

    function runBin (fixture: ReturnType<typeof createIsolatedCliFixture>, nodeVersion: string, args: string[], extraEnv?: Record<string, string>) {
      return spawnSync(
        process.execPath,
        ['-r', fixture.preloadPath, fixture.binTaroPath, ...args],
        {
          encoding: 'utf-8',
          env: {
            ...process.env,
            NODE_PATH: SEMVER_NODE_PATH,
            TEST_NODE_VERSION: nodeVersion,
            ...extraEnv
          }
        }
      )
    }

    it.each([
      ['build --type weapp', ['build', '--type', 'weapp']],
      ['build --help', ['build', '--help']],
      ['info rn', ['info', 'rn']],
      ['init demo', ['init', 'demo']],
      ['no args', []]
    ])('rejects %s on Node 18 before loading dist modules', (_label, args) => {
      const res = runBin(poisonedFixture, 'v18.20.8', args)
      expect(res.status).toBe(1)
      expect(res.stdout).toBe('')
      expect(res.stderr).toContain('不受 Taro 4.4.0+ 支持')
      expect(res.stderr).toContain('^20.19.0 || >=22.13.0')
      expect(res.stderr).toContain('推荐 Node.js 24 LTS，或使用符合核心支持范围的版本')
      expect(fs.existsSync(poisonedFixture.sentinelPath)).toBe(false)
    })

    it('cannot be bypassed with TARO_SKIP_NODE_VERSION_CHECK=1 on Node 18', () => {
      const res = runBin(poisonedFixture, 'v18.20.8', ['build', '--type', 'weapp'], {
        TARO_SKIP_NODE_VERSION_CHECK: '1'
      })
      expect(res.status).toBe(1)
      expect(res.stderr).toContain('不受 Taro 4.4.0+ 支持')
      expect(fs.existsSync(poisonedFixture.sentinelPath)).toBe(false)
    })

    it.each([
      ['-v'],
      ['--version']
    ])('serves standalone %s on Node 18 with exit 0 and without loading dist', (flag) => {
      const res = runBin(poisonedFixture, 'v18.20.8', [flag])
      expect(res.status).toBe(0)
      expect(res.stdout.trim()).toBe(CLI_PKG_VERSION)
      expect(res.stderr).toBe('')
      expect(fs.existsSync(poisonedFixture.sentinelPath)).toBe(false)
    })

    it.each([
      ['-h'],
      ['--help']
    ])('serves standalone %s on Node 18 with exit 0 and fixed template wording', (flag) => {
      const res = runBin(poisonedFixture, 'v18.20.8', [flag])
      expect(res.status).toBe(0)
      expect(res.stdout).toContain('Usage: taro <command> [options]')
      expect(res.stdout).toContain('default template')
      expect(res.stdout).not.toContain('templete')
      expect(res.stderr).toBe('')
      expect(fs.existsSync(poisonedFixture.sentinelPath)).toBe(false)
    })

    it('serves standalone info on Node 18 with minimal diagnostics and without loading dist', () => {
      const res = runBin(poisonedFixture, 'v18.20.8', ['info'])
      expect(res.status).toBe(0)
      expect(res.stdout).toContain(`Taro CLI: ${CLI_PKG_VERSION}`)
      expect(res.stdout).toContain('Node.js: v18.20.8')
      expect(res.stdout).toContain('Supported Node.js range: ^20.19.0 || >=22.13.0')
      expect(res.stderr).toBe('')
      expect(fs.existsSync(poisonedFixture.sentinelPath)).toBe(false)
    })

    it.each(['v20.0.0', 'v22.12.0'])('warns exactly once across bin/taro + CLI on transitional Node %s and continues', (nodeVersion) => {
      const res = runBin(stubFixture, nodeVersion, ['build'])
      expect(res.status).toBe(0)
      expect(res.stdout).toContain('BANNER_PRINTED')
      expect(res.stdout).toContain('CLI_RUN_OK')
      const matches = res.stderr.match(/\[Taro\] 警告：/g) || []
      expect(matches).toHaveLength(1)
    })

    it.each(['v20.19.0', 'v22.13.0', 'v23.11.0', 'v24.13.0'])('runs silently on supported Node %s', (nodeVersion) => {
      const res = runBin(stubFixture, nodeVersion, ['build'])
      expect(res.status).toBe(0)
      expect(res.stdout).toContain('BANNER_PRINTED')
      expect(res.stdout).toContain('CLI_RUN_OK')
      expect(res.stderr).toBe('')
    })
  })

  describe('programmatic CLI and Project constructors', () => {
    it('throws catchable Error on Node < 20 without calling process.exit', () => {
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('PROCESS_EXIT_CALLED')
      }) as never)
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})

      try {
        withMockedProcessVersion('v18.20.8', () => {
          expect(() => new CLI('/tmp/app')).toThrow('不受 Taro 4.4.0+ 支持')
          expect(() => new Project({
            projectDir: '/tmp',
            projectName: 'demo',
            sourceRoot: '/tmp/non-existent-taro-source-root'
          } as any)).toThrow('不受 Taro 4.4.0+ 支持')
        })

        expect(exitSpy).not.toHaveBeenCalled()
        expect(helper.fs.ensureDirSync).not.toHaveBeenCalled()
        expect(logSpy).not.toHaveBeenCalled()
      } finally {
        exitSpy.mockRestore()
        logSpy.mockRestore()
      }
    })

    it('deduplicates transitional warning across CLI and Project in the same process', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})

      try {
        withMockedProcessVersion('v20.0.0', () => {
          const cli = new CLI('/tmp/app')
          const project = new Project({
            projectDir: '/tmp',
            projectName: 'demo',
            sourceRoot: __dirname,
            template: 'default',
            templateSource: 'default-template',
            npm: 'npm',
            css: 'none',
            framework: 'react'
          } as any)

          expect(cli.appPath).toBe('/tmp/app')
          expect(project.conf.projectName).toBe('demo')
        })

        expect(warnSpy).toHaveBeenCalledTimes(1)
        expect(warnSpy.mock.calls[0][0]).toContain('[Taro] 警告：')
      } finally {
        warnSpy.mockRestore()
        logSpy.mockRestore()
      }
    })

    it('runs silently on supported Node 20.19.0 for CLI and Project', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})

      try {
        withMockedProcessVersion('v20.19.0', () => {
          const cli = new CLI('/tmp/app')
          const project = new Project({
            projectDir: '/tmp',
            projectName: 'demo',
            sourceRoot: __dirname,
            template: 'default',
            templateSource: 'default-template',
            npm: 'npm',
            css: 'none',
            framework: 'react'
          } as any)

          expect(cli.appPath).toBe('/tmp/app')
          expect(project.conf.projectName).toBe('demo')
        })

        expect(warnSpy).not.toHaveBeenCalled()
      } finally {
        warnSpy.mockRestore()
        logSpy.mockRestore()
      }
    })
  })

  describe('postinstall.js gating and zero side effects on Node < 20', () => {
    it('skips network and child_process completely on Node 18', async () => {
      const mockAxios = { get: jest.fn() }
      const mockExec = jest.fn()
      const mockLogger = { log: jest.fn(), error: jest.fn() }

      const res = await runPostinstall({
        nodeVersion: 'v18.20.8',
        axios: mockAxios,
        exec: mockExec,
        logger: mockLogger
      })

      expect(res).toEqual({ skipped: true, reason: 'unsupported-node' })
      expect(mockAxios.get).not.toHaveBeenCalled()
      expect(mockExec).not.toHaveBeenCalled()
      expect(mockLogger.log).not.toHaveBeenCalled()
      expect(mockLogger.error).not.toHaveBeenCalled()
    })

    it('exits 0 silently in an isolated subprocess on Node 18 even without axios installed', () => {
      const fixture = createIsolatedCliFixture('poisoned')
      try {
        const res = spawnSync(
          process.execPath,
          ['-r', fixture.preloadPath, fixture.postinstallPath],
          {
            encoding: 'utf-8',
            env: {
              ...process.env,
              NODE_PATH: SEMVER_NODE_PATH,
              TEST_NODE_VERSION: 'v18.20.8'
            }
          }
        )
        expect(res.status).toBe(0)
        expect(res.stdout).toBe('')
        expect(res.stderr).toBe('')
      } finally {
        fixture.cleanup()
      }
    })

    it('runs intranet probe and exec on supported Node when reachable', async () => {
      const mockAxios = { get: jest.fn(() => Promise.resolve({ status: 200 })) }
      const mockExec = jest.fn()
      const mockLogger = { log: jest.fn(), error: jest.fn() }

      const res = await runPostinstall({
        nodeVersion: 'v20.19.0',
        axios: mockAxios,
        exec: mockExec,
        logger: mockLogger
      })

      expect(res).toEqual({ skipped: false, reachable: true })
      expect(mockAxios.get).toHaveBeenCalledWith('https://taro.jd.com/', { timeout: 5000 })
      expect(mockExec).toHaveBeenCalledTimes(1)
      expect(mockExec.mock.calls[0][0]).toContain('./bin/taro global-config add-plugin')
      expect(mockLogger.log).toHaveBeenCalledWith('cli postinstall success')
      expect(mockLogger.error).not.toHaveBeenCalled()
    })

    it('does not exec or log error on supported Node when probe fails', async () => {
      const mockAxios = { get: jest.fn(() => Promise.reject(new Error('ETIMEDOUT'))) }
      const mockExec = jest.fn()
      const mockLogger = { log: jest.fn(), error: jest.fn() }

      const res = await runPostinstall({
        nodeVersion: 'v20.19.0',
        axios: mockAxios,
        exec: mockExec,
        logger: mockLogger
      })

      expect(res).toEqual({ skipped: false, reachable: false })
      expect(mockAxios.get).toHaveBeenCalledTimes(1)
      expect(mockExec).not.toHaveBeenCalled()
      expect(mockLogger.log).not.toHaveBeenCalled()
      expect(mockLogger.error).not.toHaveBeenCalled()
    })

    it('does not block postinstall on transitional Node 20.0.0', async () => {
      const mockAxios = { get: jest.fn(() => Promise.reject(new Error('offline'))) }
      const mockExec = jest.fn()
      const mockLogger = { log: jest.fn(), error: jest.fn() }

      const res = await runPostinstall({
        nodeVersion: 'v20.0.0',
        axios: mockAxios,
        exec: mockExec,
        logger: mockLogger
      })

      expect(res).toEqual({ skipped: false, reachable: false })
      expect(mockAxios.get).toHaveBeenCalledTimes(1)
    })
  })
})
