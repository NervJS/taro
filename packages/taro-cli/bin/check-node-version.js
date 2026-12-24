'use strict'
/* eslint-disable no-console */

const fs = require('fs')
const os = require('os')
const path = require('path')
const semver = require('semver')

const DEFAULT_SUPPORTED_RANGE = '^20.19.0 || >=22.12.0'
const RECOMMENDED_NODE_VERSION = '24 LTS'
const MIN_MAJOR_VERSION = 20
const WARNED_SYMBOL = Symbol.for('taro.cli.nodeVersionWarned')

function getCliPackageMeta (pkgJsonPath) {
  const manifestPath = pkgJsonPath || path.resolve(__dirname, '..', 'package.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
  const supportedRange = manifest.engines && typeof manifest.engines.node === 'string' && manifest.engines.node.trim()
    ? manifest.engines.node.trim()
    : DEFAULT_SUPPORTED_RANGE

  return {
    name: manifest.name || '@tarojs/cli',
    version: manifest.version || 'unknown',
    supportedRange
  }
}

function evaluateNodeVersion (nodeVersion, supportedRange) {
  const rawVersion = typeof nodeVersion === 'string' ? nodeVersion.trim() : String(process.version || '')
  const range = typeof supportedRange === 'string' && supportedRange.trim()
    ? supportedRange.trim()
    : getCliPackageMeta().supportedRange

  const parsed = semver.parse(rawVersion)
  if (!parsed || parsed.major < MIN_MAJOR_VERSION) {
    return {
      status: 'unsupported',
      currentVersion: rawVersion || '<unknown>',
      parsedVersion: parsed ? parsed.version : null,
      supportedRange: range,
      recommendedVersion: RECOMMENDED_NODE_VERSION
    }
  }

  if (semver.satisfies(parsed, range)) {
    return {
      status: 'supported',
      currentVersion: rawVersion,
      parsedVersion: parsed.version,
      supportedRange: range,
      recommendedVersion: RECOMMENDED_NODE_VERSION
    }
  }

  return {
    status: 'transitional',
    currentVersion: rawVersion,
    parsedVersion: parsed.version,
    supportedRange: range,
    recommendedVersion: RECOMMENDED_NODE_VERSION
  }
}

function classifyCliArgs (argv) {
  if (!Array.isArray(argv) || argv.length !== 1) return 'work'
  const arg = argv[0]
  if (arg === '-v' || arg === '--version') return 'version'
  if (arg === '-h' || arg === '--help') return 'help'
  if (arg === 'info') return 'info'
  return 'work'
}

function formatBasicHelp () {
  return [
    'Usage: taro <command> [options]',
    '',
    'Options:',
    '  -v, --version       output the version number',
    '  -h, --help          output usage information',
    '',
    'Commands:',
    '  init [projectName]  Init a project with default template',
    '  config <cmd>        Taro config',
    '  create              Create page for project',
    '  build               Build a project with options',
    '  update              Update packages of taro',
    '  info                Diagnostics Taro env info',
    '  doctor              Diagnose taro project',
    '  inspect             Inspect the webpack config',
    '  help [cmd]          display help for [cmd]'
  ].join('\n')
}

function formatUnsupportedError (evalResult) {
  return [
    `当前 Node.js 版本 (${evalResult.currentVersion}) 不受 Taro 4.4.0+ 支持。`,
    `支持的核心范围: ${evalResult.supportedRange}（推荐 Node.js ${evalResult.recommendedVersion}，或使用符合核心支持范围的版本）。`,
    '如需暂留旧版 Node.js 18 环境，请固定已验证的 Taro 4.3.x 版本与锁文件。'
  ].join('\n')
}

function formatTransitionalWarning (evalResult) {
  return [
    `[Taro] 警告：当前 Node.js 版本 (${evalResult.currentVersion}) 处于 4.4.0 过渡范围，不在核心支持范围 (${evalResult.supportedRange}) 内。`,
    `严格模式安装（npm/pnpm）或部分编译工具（如 Rspack）可能失败。建议尽快升级至 Node.js ${evalResult.recommendedVersion}，或使用符合核心支持范围的版本。`
  ].join('\n')
}

function formatMinimalInfo (evalResult, meta, env) {
  const platform = (env && env.platform) || os.platform()
  const arch = (env && env.arch) || os.arch()
  return [
    `Taro CLI: ${meta.version}`,
    `Node.js: ${evalResult.currentVersion}`,
    `OS: ${platform} (${arch})`,
    `Supported Node.js range: ${evalResult.supportedRange}`,
    `Recommendation: 推荐 Node.js ${evalResult.recommendedVersion}，或使用符合核心支持范围的版本；如需暂留 Node.js 18，请使用 Taro 4.3.x。`
  ].join('\n')
}

function resetNodeVersionWarningState () {
  delete process[WARNED_SYMBOL]
}

function warnOnceIfTransitional (evalResult, logger) {
  if (!evalResult || evalResult.status !== 'transitional') return false
  if (process[WARNED_SYMBOL]) return false
  process[WARNED_SYMBOL] = true
  const write = typeof logger === 'function' ? logger : console.warn
  write(formatTransitionalWarning(evalResult))
  return true
}

function checkNodeVersionForCli (options) {
  const opts = options || {}
  const meta = getCliPackageMeta(opts.pkgJsonPath)
  const cliVersion = opts.cliVersion || meta.version
  const supportedRange = opts.supportedRange || meta.supportedRange
  const nodeVersion = opts.nodeVersion !== undefined ? opts.nodeVersion : process.version
  const argv = Array.isArray(opts.argv) ? opts.argv : process.argv.slice(2)
  const stdout = typeof opts.stdout === 'function' ? opts.stdout : console.log
  const stderr = typeof opts.stderr === 'function' ? opts.stderr : console.error

  const evalResult = evaluateNodeVersion(nodeVersion, supportedRange)

  if (evalResult.status === 'unsupported') {
    const argKind = classifyCliArgs(argv)
    if (argKind === 'version') {
      stdout(cliVersion)
      return { action: 'exit', exitCode: 0, status: 'unsupported', warned: false, evalResult }
    }
    if (argKind === 'help') {
      stdout(formatBasicHelp())
      return { action: 'exit', exitCode: 0, status: 'unsupported', warned: false, evalResult }
    }
    if (argKind === 'info') {
      stdout(formatMinimalInfo(evalResult, { ...meta, version: cliVersion }, opts.env))
      return { action: 'exit', exitCode: 0, status: 'unsupported', warned: false, evalResult }
    }
    stderr(formatUnsupportedError(evalResult))
    return { action: 'exit', exitCode: 1, status: 'unsupported', warned: false, evalResult }
  }

  const warned = warnOnceIfTransitional(evalResult, stderr)
  return { action: 'continue', exitCode: 0, status: evalResult.status, warned, evalResult }
}

function enforceNodeVersionForCli (options) {
  const res = checkNodeVersionForCli(options)
  if (res.action === 'exit') {
    process.exit(res.exitCode)
  }
  return res
}

function assertNodeVersionForProgrammatic (options) {
  const opts = options || {}
  const meta = getCliPackageMeta(opts.pkgJsonPath)
  const supportedRange = opts.supportedRange || meta.supportedRange
  const nodeVersion = opts.nodeVersion !== undefined ? opts.nodeVersion : process.version
  const evalResult = evaluateNodeVersion(nodeVersion, supportedRange)

  if (evalResult.status === 'unsupported') {
    throw new Error(formatUnsupportedError(evalResult))
  }

  warnOnceIfTransitional(evalResult, opts.logger || console.warn)
  return evalResult
}

function shouldRunPostinstall (options) {
  const opts = options || {}
  const meta = getCliPackageMeta(opts.pkgJsonPath)
  const supportedRange = opts.supportedRange || meta.supportedRange
  const nodeVersion = opts.nodeVersion !== undefined ? opts.nodeVersion : process.version
  const evalResult = evaluateNodeVersion(nodeVersion, supportedRange)
  return evalResult.status !== 'unsupported'
}

module.exports = {
  DEFAULT_SUPPORTED_RANGE,
  RECOMMENDED_NODE_VERSION,
  MIN_MAJOR_VERSION,
  getCliPackageMeta,
  evaluateNodeVersion,
  classifyCliArgs,
  formatBasicHelp,
  formatUnsupportedError,
  formatTransitionalWarning,
  formatMinimalInfo,
  resetNodeVersionWarningState,
  warnOnceIfTransitional,
  checkNodeVersionForCli,
  enforceNodeVersionForCli,
  assertNodeVersionForProgrammatic,
  shouldRunPostinstall
}
