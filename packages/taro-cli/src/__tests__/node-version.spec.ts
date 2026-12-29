import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const checkNodeVersion = require('../../bin/check-node-version')

const CORE_RANGE = '^20.19.0 || >=22.13.0'

describe('check-node-version (PR 3.2)', () => {
  beforeEach(() => {
    checkNodeVersion.resetNodeVersionWarningState()
  })

  afterEach(() => {
    checkNodeVersion.resetNodeVersionWarningState()
    delete process.env.TARO_SKIP_NODE_VERSION_CHECK
  })

  describe('getCliPackageMeta', () => {
    it('reads version and engines.node exclusively from @tarojs/cli package.json', () => {
      const cliPkg = JSON.parse(
        fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf-8')
      )
      const meta = checkNodeVersion.getCliPackageMeta()

      expect(meta.name).toBe('@tarojs/cli')
      expect(meta.version).toBe(cliPkg.version)
      expect(meta.supportedRange).toBe(cliPkg.engines.node)
      expect(meta.supportedRange).toBe(CORE_RANGE)
      expect(checkNodeVersion.DEFAULT_SUPPORTED_RANGE).toBe(CORE_RANGE)
    })

    it('ignores unrelated package.json in process.cwd()', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-node-ver-cwd-'))
      const origCwd = process.cwd()
      try {
        fs.writeFileSync(
          path.join(tmpDir, 'package.json'),
          JSON.stringify({ name: 'user-app', version: '0.0.1', engines: { node: '>= 14' } })
        )
        process.chdir(tmpDir)
        const meta = checkNodeVersion.getCliPackageMeta()
        expect(meta.name).toBe('@tarojs/cli')
        expect(meta.supportedRange).toBe(CORE_RANGE)
      } finally {
        process.chdir(origCwd)
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe('evaluateNodeVersion boundary matrix', () => {
    it.each([
      'v16.20.2',
      '16.20.2',
      'v18.0.0',
      'v18.20.8',
      'v19.9.0'
    ])('marks %s as unsupported (< 20)', version => {
      const res = checkNodeVersion.evaluateNodeVersion(version, CORE_RANGE)
      expect(res.status).toBe('unsupported')
      expect(res.supportedRange).toBe(CORE_RANGE)
    })

    it.each([
      'v20.0.0',
      'v20.0.0-rc.1',
      'v20.18.3',
      'v20.19.0-rc.1',
      'v21.7.3',
      'v22.0.0',
      'v22.11.0',
      'v22.12.0',
      'v22.13.0-rc.1'
    ])('marks %s as transitional (warn once and continue)', version => {
      const res = checkNodeVersion.evaluateNodeVersion(version, CORE_RANGE)
      expect(res.status).toBe('transitional')
    })

    it.each([
      'v20.19.0',
      'v20.19.2',
      'v22.13.0',
      'v22.23.0',
      'v23.11.0',
      'v24.0.0',
      'v24.13.0',
      'v25.1.0',
      'v26.0.0'
    ])('marks %s as supported (no odd/even rejection >= 22.13.0)', version => {
      const res = checkNodeVersion.evaluateNodeVersion(version, CORE_RANGE)
      expect(res.status).toBe('supported')
    })

    it('treats invalid or empty node version string as unsupported', () => {
      expect(checkNodeVersion.evaluateNodeVersion('', CORE_RANGE).status).toBe('unsupported')
      expect(checkNodeVersion.evaluateNodeVersion('invalid', CORE_RANGE).status).toBe('unsupported')
    })
  })

  describe('classifyCliArgs exact whitelist for < Node 20', () => {
    it.each([
      [['-v'], 'version'],
      [['--version'], 'version'],
      [['-h'], 'help'],
      [['--help'], 'help'],
      [['info'], 'info']
    ])('allows standalone diagnostic args %j as %s', (argv, expected) => {
      expect(checkNodeVersion.classifyCliArgs(argv)).toBe(expected)
    })

    it.each([
      [[]],
      [['build']],
      [['build', '--type', 'weapp']],
      [['build', '--help']],
      [['build', '-h']],
      [['init', 'my-app']],
      [['doctor']],
      [['inspect']],
      [['update']],
      [['info', 'rn']],
      [['info', '--help']],
      [['-v', 'build']],
      [['-h', 'init']],
      [['custom-cmd']]
    ])('classifies %j as work command (never whitelisted)', argv => {
      expect(checkNodeVersion.classifyCliArgs(argv)).toBe('work')
    })
  })

  describe('checkNodeVersionForCli behavior', () => {
    const createCapture = () => {
      const out: string[] = []
      const err: string[] = []
      return {
        out,
        err,
        stdout: (msg: string) => out.push(msg),
        stderr: (msg: string) => err.push(msg)
      }
    }

    it('allows standalone -v / --version on Node 18 with exit code 0', () => {
      for (const flag of ['-v', '--version']) {
        const cap = createCapture()
        const res = checkNodeVersion.checkNodeVersionForCli({
          argv: [flag],
          nodeVersion: 'v18.20.8',
          supportedRange: CORE_RANGE,
          cliVersion: '4.4.0-beta.6',
          stdout: cap.stdout,
          stderr: cap.stderr
        })
        expect(res.action).toBe('exit')
        expect(res.exitCode).toBe(0)
        expect(cap.out.join('\n')).toContain('4.4.0-beta.6')
        expect(cap.err).toHaveLength(0)
      }
    })

    it('allows standalone -h / --help on Node 18 with exit code 0', () => {
      for (const flag of ['-h', '--help']) {
        const cap = createCapture()
        const res = checkNodeVersion.checkNodeVersionForCli({
          argv: [flag],
          nodeVersion: 'v18.20.8',
          supportedRange: CORE_RANGE,
          cliVersion: '4.4.0-beta.6',
          stdout: cap.stdout,
          stderr: cap.stderr
        })
        expect(res.action).toBe('exit')
        expect(res.exitCode).toBe(0)
        expect(cap.out.join('\n')).toContain('Usage: taro <command> [options]')
        expect(cap.err).toHaveLength(0)
      }
    })

    it('allows standalone info on Node 18 with minimal diagnostics and exit code 0', () => {
      const cap = createCapture()
      const res = checkNodeVersion.checkNodeVersionForCli({
        argv: ['info'],
        nodeVersion: 'v18.20.8',
        supportedRange: CORE_RANGE,
        cliVersion: '4.4.0-beta.6',
        stdout: cap.stdout,
        stderr: cap.stderr,
        env: { platform: 'darwin', arch: 'arm64' }
      })
      const output = cap.out.join('\n')
      expect(res.action).toBe('exit')
      expect(res.exitCode).toBe(0)
      expect(output).toContain('4.4.0-beta.6')
      expect(output).toContain('v18.20.8')
      expect(output).toContain('darwin')
      expect(output).toContain('arm64')
      expect(output).toContain(CORE_RANGE)
      expect(output).toContain('24 LTS')
      expect(cap.err).toHaveLength(0)
    })

    it.each([
      [['build', '--type', 'weapp']],
      [['build', '--help']],
      [['init', 'demo']],
      [['info', 'rn']],
      [['doctor']],
      [['inspect']],
      [['update']]
    ])('rejects %j on Node 18 with exit code 1 and single error message', argv => {
      const cap = createCapture()
      const res = checkNodeVersion.checkNodeVersionForCli({
        argv,
        nodeVersion: 'v18.20.8',
        supportedRange: CORE_RANGE,
        cliVersion: '4.4.0-beta.6',
        stdout: cap.stdout,
        stderr: cap.stderr
      })
      expect(res.action).toBe('exit')
      expect(res.exitCode).toBe(1)
      expect(cap.out).toHaveLength(0)
      expect(cap.err).toHaveLength(1)
      expect(cap.err[0]).toContain('v18.20.8')
      expect(cap.err[0]).toContain(CORE_RANGE)
      expect(cap.err[0]).toContain('24 LTS')
    })

    it('does not allow TARO_SKIP_NODE_VERSION_CHECK to bypass rejection', () => {
      process.env.TARO_SKIP_NODE_VERSION_CHECK = '1'
      const cap = createCapture()
      const res = checkNodeVersion.checkNodeVersionForCli({
        argv: ['build'],
        nodeVersion: 'v18.20.8',
        supportedRange: CORE_RANGE,
        cliVersion: '4.4.0-beta.6',
        stdout: cap.stdout,
        stderr: cap.stderr
      })
      expect(res.action).toBe('exit')
      expect(res.exitCode).toBe(1)
    })

    it('warns once and continues on transitional Node 20.18.3', () => {
      const cap1 = createCapture()
      const res1 = checkNodeVersion.checkNodeVersionForCli({
        argv: ['build', '--type', 'weapp'],
        nodeVersion: 'v20.18.3',
        supportedRange: CORE_RANGE,
        cliVersion: '4.4.0-beta.6',
        stdout: cap1.stdout,
        stderr: cap1.stderr
      })
      expect(res1.action).toBe('continue')
      expect(res1.status).toBe('transitional')
      expect(res1.warned).toBe(true)
      expect(cap1.err).toHaveLength(1)
      expect(cap1.err[0]).toContain('v20.18.3')
      expect(cap1.err[0]).toContain(CORE_RANGE)
      expect(cap1.err[0]).toContain('24 LTS')

      // 第二次调用（例如进入 CLI / Project 构造函数）不得重复告警
      const cap2 = createCapture()
      const res2 = checkNodeVersion.checkNodeVersionForCli({
        argv: ['build', '--type', 'weapp'],
        nodeVersion: 'v20.18.3',
        supportedRange: CORE_RANGE,
        cliVersion: '4.4.0-beta.6',
        stdout: cap2.stdout,
        stderr: cap2.stderr
      })
      expect(res2.action).toBe('continue')
      expect(res2.warned).toBe(false)
      expect(cap2.err).toHaveLength(0)
    })

    it('continues silently on supported Node 20.19.0 and 24.13.0', () => {
      for (const nodeVersion of ['v20.19.0', 'v24.13.0']) {
        const cap = createCapture()
        const res = checkNodeVersion.checkNodeVersionForCli({
          argv: ['build', '--type', 'weapp'],
          nodeVersion,
          supportedRange: CORE_RANGE,
          cliVersion: '4.4.0-beta.6',
          stdout: cap.stdout,
          stderr: cap.stderr
        })
        expect(res.action).toBe('continue')
        expect(res.status).toBe('supported')
        expect(res.warned).toBe(false)
        expect(cap.out).toHaveLength(0)
        expect(cap.err).toHaveLength(0)
      }
    })
  })

  describe('programmatic API and postinstall gating', () => {
    it('throws catchable error on < Node 20 without terminating host process', () => {
      expect(() => {
        checkNodeVersion.assertNodeVersionForProgrammatic({
          nodeVersion: 'v18.20.8',
          supportedRange: CORE_RANGE
        })
      }).toThrow(/v18\.20\.8/)
    })

    it('warns at most once across CLI and Project programmatic calls on transitional versions', () => {
      const warnings: string[] = []
      const logger = (msg: string) => warnings.push(msg)

      checkNodeVersion.assertNodeVersionForProgrammatic({
        nodeVersion: 'v22.11.0',
        supportedRange: CORE_RANGE,
        logger
      })
      checkNodeVersion.assertNodeVersionForProgrammatic({
        nodeVersion: 'v22.11.0',
        supportedRange: CORE_RANGE,
        logger
      })

      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('v22.11.0')
      expect(warnings[0]).toContain(CORE_RANGE)
    })

    it('gates postinstall: false for < 20, true for transitional and supported', () => {
      expect(checkNodeVersion.shouldRunPostinstall({ nodeVersion: 'v18.20.8', supportedRange: CORE_RANGE })).toBe(false)
      expect(checkNodeVersion.shouldRunPostinstall({ nodeVersion: 'v16.20.2', supportedRange: CORE_RANGE })).toBe(false)
      expect(checkNodeVersion.shouldRunPostinstall({ nodeVersion: 'v20.18.3', supportedRange: CORE_RANGE })).toBe(true)
      expect(checkNodeVersion.shouldRunPostinstall({ nodeVersion: 'v20.19.0', supportedRange: CORE_RANGE })).toBe(true)
      expect(checkNodeVersion.shouldRunPostinstall({ nodeVersion: 'v24.13.0', supportedRange: CORE_RANGE })).toBe(true)
    })
  })
})
