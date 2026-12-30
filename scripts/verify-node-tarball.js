#!/usr/bin/env node
'use strict'
/* eslint-disable no-console */

/**
 * PR 3.4 / D04 / D06 / D07 打包产物与干净消费环境验证脚本
 *
 * 功能：
 * 1. audit-tgz: 自动解包核对 .tgz 清单（包名、版本、engines.node、未解析 workspace: 引用、
 *    候选清单对照、@tarojs/cli 轻量模块、bin/taro 可执行权限与早退顺序、postinstall 实际门控顺序、
 *    dist/index.js / dist/cli.js / dist/create/project.js 程序化门控与 templates/ 完整性）。
 * 2. verify-consumer: 在干净临时目录安装真实 @tarojs/cli tgz，切换多版本真实 Node 进程验证：
 *    - <20 拒绝工作命令/复合参数、放行独立 -v/-h/info、禁绕过环境变量、程序化 CLI/Project 抛错不退出宿主、postinstall 零副作用；
 *    - 过渡版本（如 20.0.0 / 20.18.3）强警告一次并实际执行工作命令，保留原命令退出码（0 与正常非 0）；
 *    - 核心支持版本（如 20.19.0 / 22.13.0 / 24.x）无警告正常运行；
 *    - 另在独立空目录对照 npm 默认安装 vs npm --engine-strict（及可选 pnpm 严格安装）差异，记录精确失败包归因。
 * 3. --self-test: 构造正反例 .tgz 归档自测 D06 审计逻辑与安装归因解析；搭配 --with-pnpm 时离线验证未发布版本的传递依赖安装。
 */

const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const { APPROVED_EXCEPTIONS, DEFAULT_CORE_RANGE } = require('./check-node-engines')

const PACKAGE_NODE_RANGES = Object.fromEntries(APPROVED_EXCEPTIONS.map(({ name, expected }) => [name, expected]))
const MIN_MAJOR_VERSION = 20

function loadSemver (rootDir) {
  const repoRoot = path.resolve(__dirname, '..')
  const baseDir = rootDir ? path.resolve(rootDir) : repoRoot
  const searchDirs = [
    path.join(baseDir, 'packages', 'taro-cli'),
    baseDir,
    path.join(repoRoot, 'packages', 'taro-cli'),
    repoRoot,
    __dirname
  ]

  for (const dir of searchDirs) {
    try {
      const resolved = require.resolve('semver', { paths: [dir] })
      const mod = require(resolved)
      if (
        mod &&
        typeof mod.parse === 'function' &&
        typeof mod.satisfies === 'function' &&
        typeof mod.valid === 'function'
      ) {
        return mod
      }
    } catch (_) {
      // 继续尝试下一个解析路径
    }
  }

  throw new Error('无法加载 semver 模块，请先在仓库中执行 pnpm install（或确保 packages/taro-cli 可解析 semver）')
}

let cachedSemver = null
function getSemver (rootDir) {
  if (!cachedSemver) {
    cachedSemver = loadSemver(rootDir)
  }
  return cachedSemver
}

function runCmd (cmd, args, options) {
  const opts = options || {}
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd,
    env: opts.env || process.env,
    encoding: 'utf-8',
    timeout: opts.timeout || 180000
  })
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error ? res.error.message : null
  }
}

function classifyNodeVersion (versionStr, coreRange) {
  const semver = getSemver()
  const parsed = semver.parse(String(versionStr || '').trim())
  if (!parsed || parsed.major < MIN_MAJOR_VERSION) return 'unsupported'
  if (semver.satisfies(parsed, coreRange || DEFAULT_CORE_RANGE)) return 'supported'
  return 'transitional'
}

function stripJsComments (source) {
  return String(source || '')
    .replace(/\/\*[\s\S]*?\*\//g, match => ' '.repeat(match.length))
    .replace(/(^|[^:\\])\/\/[^\r\n]*/g, (match, prefix) => `${prefix}${' '.repeat(match.length - prefix.length)}`)
}

function summarizeText (text, maxLen) {
  const limit = maxLen || 320
  const lines = String(text || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
  const joined = lines.slice(0, 6).join(' | ')
  return joined.length > limit ? `${joined.slice(0, limit)}...` : joined
}

function parseTarListing (tgzPath) {
  const listRes = runCmd('tar', ['-tvzf', tgzPath])
  if (listRes.status !== 0) {
    throw new Error(`tar -tvzf 失败 (${tgzPath}): ${listRes.stderr || listRes.error}`)
  }

  const entries = []
  for (const rawLine of listRes.stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const modeMatch = line.match(/^([dlcbps-][rwxstST-]{9})\s+/)
    const mode = modeMatch ? modeMatch[1] : ''
    const pkgIdx = line.indexOf('package/')
    const entryPath = pkgIdx >= 0 ? line.slice(pkgIdx).trim() : line.split(/\s+/).pop()
    entries.push({ path: entryPath, mode })
  }
  return entries
}

function readTarEntryText (tgzPath, entryPath) {
  const res = runCmd('tar', ['-xOzf', tgzPath, entryPath])
  if (res.status !== 0) {
    return null
  }
  return res.stdout
}

function findUnresolvedWorkspaceDeps (manifest) {
  const fields = ['dependencies', 'optionalDependencies', 'peerDependencies']
  const bad = []
  for (const field of fields) {
    const deps = manifest[field]
    if (!deps || typeof deps !== 'object') continue
    for (const [depName, spec] of Object.entries(deps)) {
      if (typeof spec === 'string' && spec.trim().startsWith('workspace:')) {
        bad.push(`${field}.${depName}=${spec}`)
      }
    }
  }
  return bad
}

function checkEnginesRange (actualRange, expectedRange, exceptionsMap, pkgName) {
  const expected = (exceptionsMap && exceptionsMap[pkgName]) || expectedRange || DEFAULT_CORE_RANGE
  if (!actualRange || typeof actualRange !== 'string') {
    return { ok: false, expected, actual: null, reason: 'missing-engines-node' }
  }
  const trimmed = actualRange.trim()
  if (trimmed === expected) {
    return { ok: true, expected, actual: trimmed, reason: null }
  }
  return { ok: false, expected, actual: trimmed, reason: `engines-mismatch (expected "${expected}", got "${trimmed}")` }
}

function checkManifestIdentity (manifest, options, failures) {
  const semver = getSemver()
  const opts = options || {}
  const pkgName = typeof manifest.name === 'string' ? manifest.name.trim() : ''
  const pkgVersion = typeof manifest.version === 'string' ? manifest.version.trim() : ''

  if (!pkgName) {
    failures.push('missing-package-name')
  } else if (opts.expectedName && pkgName !== opts.expectedName) {
    failures.push(`unexpected-package-name (expected "${opts.expectedName}", got "${pkgName}")`)
  }

  if (!pkgVersion) {
    failures.push('missing-version')
  } else if (!semver.valid(pkgVersion)) {
    failures.push(`invalid-version: "${pkgVersion}"`)
  } else if (pkgVersion === '0.0.0') {
    failures.push('placeholder-version-0.0.0')
  }

  if (opts.expectedVersion && pkgVersion && pkgVersion !== opts.expectedVersion) {
    failures.push(`version-mismatch (expected "${opts.expectedVersion}", got "${pkgVersion}")`)
  }

  return { pkgName: pkgName || '<unnamed>', pkgVersion: pkgVersion || null }
}

function checkBinTaroOrder (tgzPath, binTaroEntry, failures) {
  if (!binTaroEntry.mode || binTaroEntry.mode[3] !== 'x') {
    failures.push(`bin-taro-not-executable: mode=${binTaroEntry.mode || '<unknown>'}`)
  }

  const binContent = stripJsComments(readTarEntryText(tgzPath, 'package/bin/taro') || '')
  const gateMatch = /\benforceNodeVersionForCli\s*\(/.exec(binContent)
  if (!gateMatch) {
    failures.push('bin-taro-missing-gate-call')
    return
  }

  const beforeGate = binContent.slice(0, gateMatch.index)
  const reqRegex = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  let match = reqRegex.exec(beforeGate)
  while (match) {
    const target = match[1]
    if (target !== './check-node-version' && target !== './check-node-version.js') {
      failures.push(`bin-taro-early-require-before-gate: ${target}`)
    }
    match = reqRegex.exec(beforeGate)
  }
}

function checkPostinstallOrder (tgzPath, failures) {
  const postContent = stripJsComments(readTarEntryText(tgzPath, 'package/postinstall.js') || '')
  const gateCallMatch = /\bshouldRunPostinstall\s*\(/.exec(postContent)
  if (!gateCallMatch) {
    failures.push('postinstall-missing-gate-call')
    return
  }

  const beforeGateCall = postContent.slice(0, gateCallMatch.index)
  const forbiddenRegex = /\brequire\s*\(\s*['"](axios|child_process|node:child_process)['"]\s*\)/g
  let match = forbiddenRegex.exec(beforeGateCall)
  while (match) {
    failures.push(`postinstall-early-require-before-gate: ${match[1]}`)
    match = forbiddenRegex.exec(beforeGateCall)
  }
}

function checkCompiledProgrammaticGate (tgzPath, entryPath, failureCode, failures) {
  const content = stripJsComments(readTarEntryText(tgzPath, entryPath) || '')
  const hasModuleRef = /check-node-version/.test(content)
  const hasCall = /\bassertNodeVersionForProgrammatic\s*\(/.test(content)
  if (!hasModuleRef || !hasCall) {
    failures.push(failureCode)
  }
}

function auditCliTarballExtras (tgzPath, manifest, entryMap, failures) {
  const requiredFiles = [
    'package/bin/check-node-version.js',
    'package/bin/taro',
    'package/postinstall.js',
    'package/index.js',
    'package/dist/index.js',
    'package/dist/cli.js',
    'package/dist/util/index.js',
    'package/dist/create/project.js'
  ]

  for (const reqFile of requiredFiles) {
    if (!entryMap.has(reqFile)) {
      failures.push(`missing-required-file: ${reqFile}`)
    }
  }

  const binTaroEntry = entryMap.get('package/bin/taro')
  if (binTaroEntry) {
    checkBinTaroOrder(tgzPath, binTaroEntry, failures)
  }

  if (entryMap.has('package/postinstall.js')) {
    checkPostinstallOrder(tgzPath, failures)
  }

  if (entryMap.has('package/dist/cli.js')) {
    checkCompiledProgrammaticGate(tgzPath, 'package/dist/cli.js', 'dist-cli-missing-programmatic-gate', failures)
  }

  if (entryMap.has('package/dist/create/project.js')) {
    checkCompiledProgrammaticGate(tgzPath, 'package/dist/create/project.js', 'dist-project-missing-programmatic-gate', failures)
  }

  const hasTemplate = Array.from(entryMap.keys()).some(p => p.startsWith('package/templates/'))
  if (!hasTemplate) {
    failures.push('missing-templates-directory')
  }

  if (manifest.main !== 'index.js') {
    failures.push(`invalid-main-field: ${JSON.stringify(manifest.main || null)}`)
  }
  if (!manifest.bin || manifest.bin.taro !== 'bin/taro') {
    failures.push(`invalid-bin-taro-field: ${JSON.stringify(manifest.bin || null)}`)
  }
  if (!manifest.scripts || manifest.scripts.postinstall !== 'node postinstall.js') {
    failures.push(`invalid-postinstall-script: ${JSON.stringify(manifest.scripts && manifest.scripts.postinstall)}`)
  }
}

function auditSingleTarball (tgzPath, options) {
  const opts = options || {}
  const absPath = path.resolve(tgzPath)
  const failures = []
  const warnings = []

  if (!fs.existsSync(absPath)) {
    return { tgzPath: absPath, name: null, version: null, ok: false, failures: ['file-not-found'], warnings }
  }

  const entries = parseTarListing(absPath)
  const entryMap = new Map(entries.map(e => [e.path, e]))
  const pkgText = readTarEntryText(absPath, 'package/package.json')
  if (!pkgText) {
    return { tgzPath: absPath, name: null, version: null, ok: false, failures: ['missing-package-json'], warnings }
  }

  let manifest
  try {
    manifest = JSON.parse(pkgText)
  } catch (err) {
    return { tgzPath: absPath, name: null, version: null, ok: false, failures: [`invalid-package-json: ${err.message}`], warnings }
  }

  const { pkgName, pkgVersion } = checkManifestIdentity(manifest, opts, failures)

  const engineCheck = checkEnginesRange(
    manifest.engines && manifest.engines.node,
    opts.coreRange || DEFAULT_CORE_RANGE,
    opts.exceptionsMap || PACKAGE_NODE_RANGES,
    pkgName
  )
  if (!engineCheck.ok) {
    failures.push(engineCheck.reason)
  }

  if (!opts.allowWorkspaceProtocol) {
    const unresolved = findUnresolvedWorkspaceDeps(manifest)
    for (const item of unresolved) {
      failures.push(`unresolved-workspace-dep: ${item}`)
    }
  }

  if (pkgName === '@tarojs/cli' || opts.expectCli) {
    auditCliTarballExtras(absPath, manifest, entryMap, failures)
  }

  if (pkgName.startsWith('@tarojs/binding-')) {
    const hasNative = Array.from(entryMap.keys()).some(p => p.endsWith('.node'))
    if (!hasNative) {
      failures.push('missing-native-node-binary')
    }
  }

  return {
    tgzPath: absPath,
    name: pkgName,
    version: pkgVersion,
    enginesNode: manifest.engines ? manifest.engines.node : null,
    fileCount: entries.length,
    binTaroMode: entryMap.has('package/bin/taro') ? entryMap.get('package/bin/taro').mode : null,
    ok: failures.length === 0,
    failures,
    warnings
  }
}

function loadExpectedPackagesFile (filePath) {
  const raw = JSON.parse(fs.readFileSync(path.resolve(filePath), 'utf-8'))
  if (Array.isArray(raw)) return raw
  if (raw && Array.isArray(raw.packages)) {
    return raw.packages.filter(p => p && !p.private)
  }
  throw new Error(`候选包清单格式非法（需为 JSON 数组或含 packages 数组的对象）: ${filePath}`)
}

function validateExpectedPackages (results, expectedPackages) {
  const manifestErrors = []
  const missingExpected = []
  const versionMismatches = []

  if (!Array.isArray(expectedPackages)) {
    return { manifestErrors, missingExpected, versionMismatches }
  }

  if (expectedPackages.length === 0) {
    manifestErrors.push('empty-expected-packages')
    return { manifestErrors, missingExpected, versionMismatches }
  }

  const byName = new Map(results.filter(r => r.name && r.name !== '<unnamed>').map(r => [r.name, r]))
  const seenExpected = new Set()

  expectedPackages.forEach((entry, idx) => {
    const name = typeof entry === 'string'
      ? entry.trim()
      : (entry && typeof entry === 'object' && typeof entry.name === 'string' ? entry.name.trim() : '')
    const expectedVer = entry && typeof entry === 'object' && typeof entry.version === 'string'
      ? entry.version.trim()
      : null

    if (!name) {
      manifestErrors.push(`invalid-expected-package-entry: index=${idx}`)
      return
    }
    if (seenExpected.has(name)) {
      manifestErrors.push(`duplicate-expected-package-entry: ${name}`)
      return
    }
    seenExpected.add(name)

    const actual = byName.get(name)
    if (!actual) {
      missingExpected.push(name)
    } else if (expectedVer && actual.version !== expectedVer) {
      versionMismatches.push(`${name} (expected "${expectedVer}", got "${actual.version}")`)
    }
  })

  return { manifestErrors, missingExpected, versionMismatches }
}

function auditTarballs (tgzSpecs, options) {
  const opts = options || {}
  const results = tgzSpecs.map(spec => {
    const tgzPath = typeof spec === 'string' ? spec : spec.tgzPath
    const itemOpts = typeof spec === 'string' ? opts : { ...opts, ...spec }
    return auditSingleTarball(tgzPath, itemOpts)
  })

  const seenNames = new Set()
  const duplicateNames = []
  for (const r of results) {
    if (!r.name || r.name === '<unnamed>') continue
    if (seenNames.has(r.name)) duplicateNames.push(r.name)
    seenNames.add(r.name)
  }

  const { manifestErrors, missingExpected, versionMismatches } = validateExpectedPackages(
    results,
    opts.expectedPackages
  )

  const failedCount = results.filter(r => !r.ok).length
  const ok = failedCount === 0 &&
    duplicateNames.length === 0 &&
    missingExpected.length === 0 &&
    manifestErrors.length === 0 &&
    versionMismatches.length === 0

  return {
    ok,
    total: results.length,
    passed: results.length - failedCount,
    failed: failedCount,
    duplicateNames,
    missingExpected,
    manifestErrors,
    versionMismatches,
    results
  }
}

function getNodeInfo (nodeBin) {
  const res = runCmd(nodeBin, ['-p', 'process.version'])
  if (res.status !== 0) {
    throw new Error(`无法执行 Node (${nodeBin}): ${res.stderr || res.error}`)
  }
  const version = res.stdout.trim()
  const binDir = path.dirname(path.resolve(nodeBin))
  const npmBin = path.join(binDir, process.platform === 'win32' ? 'npm.cmd' : 'npm')
  return {
    nodeBin: path.resolve(nodeBin),
    binDir,
    npmBin: fs.existsSync(npmBin) ? npmBin : 'npm',
    version
  }
}

function buildEnvWithNode (nodeInfo, extraEnv) {
  return {
    ...process.env,
    PATH: `${nodeInfo.binDir}${path.delimiter}${process.env.PATH || ''}`,
    ...extraEnv
  }
}

function countWarnings (stderr) {
  const matches = String(stderr || '').match(/\[Taro\] 警告：/g)
  return matches ? matches.length : 0
}

function probeProgrammaticConsumer (nodeInfo, consumerDir, tier) {
  const env = buildEnvWithNode(nodeInfo)
  if (tier === 'unsupported') {
    const script = [
      "const pkg = require('@tarojs/cli')",
      "const CLI = require('@tarojs/cli/dist/cli').default",
      'const results = []',
      'try { new CLI(process.cwd()); results.push("cli:no-throw") } catch (e) { results.push("cli:" + (e && e.message && e.message.includes("不受 Taro 4.4.0+ 支持") ? "ok" : "wrong-err")) }',
      'try { new pkg.Project({ projectDir: process.cwd(), projectName: "probe-app", sourceRoot: "/tmp/taro-nonexistent-probe" }); results.push("project:no-throw") } catch (e) { results.push("project:" + (e && e.message && e.message.includes("不受 Taro 4.4.0+ 支持") ? "ok" : "wrong-err")) }',
      'console.log(results.join(","))'
    ].join('; ')
    const r = runCmd(nodeInfo.nodeBin, ['-e', script], { cwd: consumerDir, env })
    const ok = r.status === 0 && r.signal === null && r.stdout.trim() === 'cli:ok,project:ok'
    return { name: 'programmatic CLI & Project catchable error', ok, status: r.status, stdout: r.stdout.trim(), stderr: summarizeText(r.stderr) }
  }

  const probeSourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-prog-src-'))
  try {
    const script = [
      "const pkg = require('@tarojs/cli')",
      "const CLI = require('@tarojs/cli/dist/cli').default",
      'new CLI(process.cwd())',
      `new pkg.Project({ projectDir: process.cwd(), projectName: 'probe-app', sourceRoot: ${JSON.stringify(probeSourceRoot)}, template: 'default', templateSource: 'default-template', npm: 'npm', css: 'none', framework: 'react' })`,
      "console.log('PROGRAMMATIC_OK')"
    ].join('; ')
    const r = runCmd(nodeInfo.nodeBin, ['-e', script], { cwd: consumerDir, env })
    const warnCount = countWarnings(r.stderr)
    const expectedWarns = tier === 'transitional' ? 1 : 0
    const ok = r.status === 0 && r.signal === null && r.stdout.includes('PROGRAMMATIC_OK') && warnCount === expectedWarns
    return {
      name: tier === 'transitional' ? 'programmatic CLI & Project warn once' : 'programmatic CLI & Project silent',
      ok,
      status: r.status,
      warnCount
    }
  } finally {
    fs.rmSync(probeSourceRoot, { recursive: true, force: true })
  }
}

function probeUnsupportedConsumer (nodeInfo, binTaro, postinstallPath, expectedVersion, consumerDir) {
  const checks = []
  const env = buildEnvWithNode(nodeInfo)
  const record = (name, ok, detail) => checks.push({ name, ok, ...detail })

  for (const flag of ['-v', '--version']) {
    const r = runCmd(nodeInfo.nodeBin, [binTaro, flag], { env })
    record(`standalone ${flag}`, r.status === 0 && r.stdout.trim() === expectedVersion && r.stderr.trim() === '', {
      status: r.status,
      stdout: r.stdout.trim(),
      stderr: r.stderr.trim()
    })
  }

  for (const flag of ['-h', '--help']) {
    const r = runCmd(nodeInfo.nodeBin, [binTaro, flag], { env })
    record(`standalone ${flag}`, r.status === 0 && r.stdout.includes('Usage: taro') && r.stdout.includes('default template') && r.stderr.trim() === '', {
      status: r.status
    })
  }

  {
    const r = runCmd(nodeInfo.nodeBin, [binTaro, 'info'], { env })
    const ok = r.status === 0 &&
      r.stdout.includes(`Taro CLI: ${expectedVersion}`) &&
      r.stdout.includes(`Node.js: ${nodeInfo.version}`) &&
      r.stdout.includes('Supported Node.js range:') &&
      r.stderr.trim() === ''
    record('standalone info', ok, { status: r.status })
  }

  for (const [label, args, extra] of [
    ['work build --type weapp', ['build', '--type', 'weapp'], {}],
    ['compound build --help', ['build', '--help'], {}],
    ['compound info rn', ['info', 'rn'], {}],
    ['bypass env rejected', ['build', '--type', 'weapp'], { TARO_SKIP_NODE_VERSION_CHECK: '1' }]
  ]) {
    const r = runCmd(nodeInfo.nodeBin, [binTaro, ...args], { env: buildEnvWithNode(nodeInfo, extra) })
    const ok = r.status === 1 && r.signal === null && r.stdout.trim() === '' && r.stderr.includes('不受 Taro 4.4.0+ 支持')
    record(label, ok, { status: r.status })
  }

  checks.push(probeProgrammaticConsumer(nodeInfo, consumerDir, 'unsupported'))

  {
    const r = runCmd(nodeInfo.nodeBin, [postinstallPath], { env })
    const ok = r.status === 0 && r.signal === null && r.stdout.trim() === '' && r.stderr.trim() === ''
    record('postinstall silent skip', ok, { status: r.status, stdout: r.stdout, stderr: r.stderr })
  }

  return checks
}

function probeTransitionalConsumer (nodeInfo, binTaro, expectedVersion, workDir) {
  const checks = []
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-home-'))
  const env = buildEnvWithNode(nodeInfo, { HOME: isolatedHome, USERPROFILE: isolatedHome })
  const record = (name, ok, detail) => checks.push({ name, ok, ...detail })

  try {
    {
      const r = runCmd(nodeInfo.nodeBin, [binTaro, '-v'], { env, cwd: workDir })
      const warnCount = countWarnings(r.stderr)
      record('transitional -v warns once', r.status === 0 && r.signal === null && warnCount === 1 && r.stdout.includes(expectedVersion), {
        status: r.status,
        warnCount
      })
    }

    {
      const rSet = runCmd(nodeInfo.nodeBin, [binTaro, 'config', 'set', 'pr34ProbeKey', 'pr34ProbeVal'], { env, cwd: workDir })
      const warnCount = countWarnings(rSet.stderr)
      const ok = rSet.status === 0 && rSet.signal === null && warnCount === 1 && rSet.stdout.includes('set key: pr34ProbeKey')
      record('transitional work cmd (exit 0 preserved)', ok, {
        status: rSet.status,
        warnCount
      })
    }

    {
      const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-empty-work-'))
      try {
        const rFail = runCmd(nodeInfo.nodeBin, [binTaro, 'build', '--type', 'weapp'], { env, cwd: emptyDir })
        const warnCount = countWarnings(rFail.stderr)
        const normalNonZeroExit = rFail.error === null &&
          rFail.signal === null &&
          typeof rFail.status === 'number' &&
          rFail.status > 0 &&
          rFail.status < 128
        const ok = normalNonZeroExit &&
          warnCount === 1 &&
          !rFail.stderr.includes('不受 Taro 4.4.0+ 支持')
        record('transitional failing work cmd (normal non-zero preserved)', ok, {
          status: rFail.status,
          signal: rFail.signal,
          error: rFail.error,
          warnCount,
          outputSummary: summarizeText(`${rFail.stdout}\n${rFail.stderr}`)
        })
      } finally {
        fs.rmSync(emptyDir, { recursive: true, force: true })
      }
    }

    checks.push(probeProgrammaticConsumer(nodeInfo, workDir, 'transitional'))
  } finally {
    fs.rmSync(isolatedHome, { recursive: true, force: true })
  }

  return checks
}

function probeSupportedConsumer (nodeInfo, binTaro, expectedVersion, workDir) {
  const checks = []
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-home-'))
  const env = buildEnvWithNode(nodeInfo, { HOME: isolatedHome, USERPROFILE: isolatedHome })
  const record = (name, ok, detail) => checks.push({ name, ok, ...detail })

  try {
    const rVer = runCmd(nodeInfo.nodeBin, [binTaro, '-v'], { env, cwd: workDir })
    record('supported -v silent', rVer.status === 0 && rVer.signal === null && countWarnings(rVer.stderr) === 0 && rVer.stdout.includes(expectedVersion), {
      status: rVer.status,
      warnCount: countWarnings(rVer.stderr)
    })

    const rCfg = runCmd(nodeInfo.nodeBin, [binTaro, 'config', 'set', 'pr34ProbeKey', 'pr34ProbeVal'], { env, cwd: workDir })
    record('supported work cmd silent', rCfg.status === 0 && rCfg.signal === null && countWarnings(rCfg.stderr) === 0 && rCfg.stdout.includes('set key: pr34ProbeKey'), {
      status: rCfg.status,
      warnCount: countWarnings(rCfg.stderr)
    })

    checks.push(probeProgrammaticConsumer(nodeInfo, workDir, 'supported'))
  } finally {
    fs.rmSync(isolatedHome, { recursive: true, force: true })
  }

  return checks
}

function extractEngineAttribution (combinedOutput) {
  const text = String(combinedOutput || '')
  const hasNpmEngine = /EBADENGINE/i.test(text)
  const hasPnpmEngine = /ERR_PNPM_UNSUPPORTED_ENGINE|Unsupported engine/i.test(text)
  const hasEngineNotice = hasNpmEngine || hasPnpmEngine

  let failedPackage = null
  let requiredNode = null

  const npmPkgMatch = text.match(/EBADENGINE\s+package:\s*([^\s,]+)/i) ||
    text.match(/Not compatible with your version of node\/npm:\s*([^\s,]+)/i)
  const npmReqMatch = text.match(/EBADENGINE\s+required:\s*\{[^}]*node:\s*['"]([^'"]+)['"]/i) ||
    text.match(/Required:\s*\{[^}]*"node"\s*:\s*"([^"]+)"/i)
  const pnpmStoreMatch = text.match(/\.pnpm\/([^/\s"']+@\d[^/\s"']*)\//i)
  const pnpmIncompatibleMatch = text.match(/incompatible with\s+["']([^"'\r\n]+)["']/i)
  const pnpmPkgMatch = text.match(/Unsupported engine:[\s\S]*?package:\s*([^\s]+)/i) ||
    text.match(/ERR_PNPM_UNSUPPORTED_ENGINE[\s\S]*?package:\s*([^\s]+)/i)
  const pnpmReqMatch = text.match(/wanted:\s*\{[^}]*node:\s*['"]([^'"]+)['"]/i) ||
    text.match(/Expected version:\s*["']?([^"'\r\n]+)["']?/i) ||
    text.match(/Expected version\s+"([^"]+)"/i)

  if (npmPkgMatch) {
    failedPackage = npmPkgMatch[1].replace(/['",]/g, '')
  } else if (pnpmStoreMatch) {
    failedPackage = pnpmStoreMatch[1].replace(/\+/, '/')
  } else if (pnpmIncompatibleMatch) {
    failedPackage = pnpmIncompatibleMatch[1].trim()
  } else if (pnpmPkgMatch) {
    failedPackage = pnpmPkgMatch[1].replace(/['",]/g, '')
  }

  if (npmReqMatch) {
    requiredNode = npmReqMatch[1].trim()
  } else if (pnpmReqMatch) {
    requiredNode = pnpmReqMatch[1].trim()
  }

  let attribution = 'none'
  if (hasEngineNotice) {
    if (failedPackage && failedPackage.startsWith('@tarojs/cli')) {
      attribution = 'cli'
    } else if (failedPackage) {
      attribution = 'transitive-dep'
    } else {
      attribution = 'unknown'
    }
  }

  const engineLines = text
    .split(/\r?\n/)
    .filter(l => /EBADENGINE|ERR_PNPM_UNSUPPORTED_ENGINE|Unsupported engine|Expected version|wanted:|required:|package:|incompatible with/i.test(l))
  const errorSummary = summarizeText(engineLines.length > 0 ? engineLines.join('\n') : text)

  return {
    hasEngineNotice,
    failedPackage,
    requiredNode,
    attribution,
    errorSummary
  }
}

function createPnpmProbeManifest (extraTgzs) {
  const manifest = { name: 'taro-install-probe', private: true, packageManager: require('../package.json').packageManager }
  if (!extraTgzs.length) return manifest

  // pnpm 单独安装各个 tgz 时仍会从 registry 解析传递依赖。仅替换与本地归档版本一致的依赖。
  const overrides = {}
  for (const tgz of extraTgzs) {
    const pkg = JSON.parse(readTarEntryText(tgz, 'package/package.json'))
    if (!pkg || !pkg.name || !pkg.version) throw new Error(`依赖归档缺少包名或版本: ${tgz}`)
    overrides[`${pkg.name}@${pkg.version}`] = `file:${tgz}`
  }
  return { ...manifest, pnpm: { overrides } }
}

function probeInstallModes (nodeInfo, cliTgz, extraTgzs, coreRange, options) {
  const opts = options || {}
  const tier = classifyNodeVersion(nodeInfo.version, coreRange)
  const installTargets = [cliTgz, ...extraTgzs]
  const installFlags = opts.offline ? ['--offline'] : []
  if (opts.registry) installFlags.push('--registry', opts.registry)
  const results = []

  const runNpmMode = (modeName, extraFlags) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `taro-install-${modeName}-`))
    try {
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'taro-install-probe', private: true }, null, 2))
      const args = ['install', '--no-audit', '--no-fund', ...extraFlags, ...installFlags, ...installTargets]
      const r = runCmd(nodeInfo.npmBin, args, { cwd: tmpDir, env: buildEnvWithNode(nodeInfo), timeout: 300000 })
      const attr = extractEngineAttribution(`${r.stdout}\n${r.stderr}`)
      let ok
      if (modeName === 'npm-strict') {
        ok = tier === 'supported' ? r.status === 0 : (r.status !== 0 && attr.hasEngineNotice)
      } else {
        ok = tier === 'supported' ? (r.status === 0 && !attr.hasEngineNotice) : (r.status === 0 && attr.hasEngineNotice)
      }
      results.push({
        mode: modeName,
        tier,
        status: r.status,
        hasEngineNotice: attr.hasEngineNotice,
        failedPackage: attr.failedPackage,
        requiredNode: attr.requiredNode,
        attribution: attr.attribution,
        errorSummary: attr.errorSummary,
        ok
      })
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  runNpmMode('npm-strict', ['--engine-strict'])
  runNpmMode('npm-default', [])

  if (opts.withPnpm) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-install-pnpm-strict-'))
    try {
      const manifest = createPnpmProbeManifest(extraTgzs)
      fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify(manifest, null, 2))
      // pnpm 10 直接 add 本地 tgz 时会跳过该包的 engines 校验，按锁文件安装才能验证真实边界。
      const flags = ['--config.engine-strict=true', ...installFlags]
      const cmdOptions = { cwd: tmpDir, env: buildEnvWithNode(nodeInfo), timeout: 300000 }
      const lock = runCmd('pnpm', ['add', '--lockfile-only', ...flags, ...installTargets], cmdOptions)
      const r = lock.status === 0
        ? runCmd('pnpm', ['install', '--frozen-lockfile', ...flags], cmdOptions)
        : lock
      const attr = extractEngineAttribution(`${r.stdout}\n${r.stderr}`)
      const ok = tier === 'supported' ? r.status === 0 : (r.status !== 0 && attr.hasEngineNotice)
      results.push({
        mode: 'pnpm-strict',
        tier,
        status: r.status,
        hasEngineNotice: attr.hasEngineNotice,
        failedPackage: attr.failedPackage,
        requiredNode: attr.requiredNode,
        attribution: attr.attribution,
        errorSummary: attr.errorSummary,
        ok
      })
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  return results
}

function verifyConsumer (options) {
  const opts = options || {}
  const cliTgz = path.resolve(opts.cliTgz)
  const coreRange = opts.coreRange || DEFAULT_CORE_RANGE
  const audit = auditSingleTarball(cliTgz, {
    coreRange,
    expectedName: '@tarojs/cli',
    expectedVersion: opts.expectedVersion || null,
    expectCli: true,
    allowWorkspaceProtocol: opts.allowWorkspaceProtocol
  })
  if (!audit.ok) {
    return { ok: false, stage: 'audit-tgz', audit, entryMatrix: [], installMatrix: [] }
  }

  const nodeInfos = opts.nodeBins.map(getNodeInfo)
  const supportedInstaller = nodeInfos.find(n => classifyNodeVersion(n.version, coreRange) === 'supported')
  if (!supportedInstaller) {
    throw new Error('verify-consumer 至少需要提供一个符合核心支持范围的 Node 路径用于安装干净消费环境')
  }

  const consumerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-clean-consumer-'))
  const extraTgzs = (opts.extraTgzs || []).map(p => path.resolve(p))

  try {
    fs.writeFileSync(path.join(consumerDir, 'package.json'), JSON.stringify({ name: 'taro-consumer-runtime', private: true }, null, 2))
    const installArgs = ['install', '--no-audit', '--no-fund', '--engine-strict', cliTgz, ...extraTgzs]
    if (opts.registry) installArgs.push('--registry', opts.registry)

    const installRes = runCmd(supportedInstaller.npmBin, installArgs, {
      cwd: consumerDir,
      env: buildEnvWithNode(supportedInstaller),
      timeout: 300000
    })
    if (installRes.status !== 0) {
      return {
        ok: false,
        stage: 'consumer-install',
        installerNode: supportedInstaller.version,
        installStatus: installRes.status,
        stderr: installRes.stderr,
        audit,
        entryMatrix: [],
        installMatrix: []
      }
    }

    const installedCliDir = path.join(consumerDir, 'node_modules', '@tarojs', 'cli')
    const binTaro = path.join(installedCliDir, 'bin', 'taro')
    const postinstallPath = path.join(installedCliDir, 'postinstall.js')

    const entryMatrix = nodeInfos.map(nodeInfo => {
      const tier = classifyNodeVersion(nodeInfo.version, coreRange)
      let checks
      if (tier === 'unsupported') {
        checks = probeUnsupportedConsumer(nodeInfo, binTaro, postinstallPath, audit.version, consumerDir)
      } else if (tier === 'transitional') {
        checks = probeTransitionalConsumer(nodeInfo, binTaro, audit.version, consumerDir)
      } else {
        checks = probeSupportedConsumer(nodeInfo, binTaro, audit.version, consumerDir)
      }
      return {
        nodeVersion: nodeInfo.version,
        nodeBin: nodeInfo.nodeBin,
        tier,
        ok: checks.every(c => c.ok),
        checks
      }
    })

    const installMatrix = []
    if (!opts.skipInstallMatrix) {
      for (const nodeInfo of nodeInfos) {
        const modes = probeInstallModes(nodeInfo, cliTgz, extraTgzs, coreRange, opts)
        installMatrix.push({
          nodeVersion: nodeInfo.version,
          tier: classifyNodeVersion(nodeInfo.version, coreRange),
          ok: modes.every(m => m.ok),
          modes
        })
      }
    }

    const ok = entryMatrix.every(e => e.ok) && installMatrix.every(m => m.ok)
    return {
      ok,
      stage: 'complete',
      installerNode: supportedInstaller.version,
      audit,
      entryMatrix,
      installMatrix
    }
  } finally {
    fs.rmSync(consumerDir, { recursive: true, force: true })
  }
}

function createSyntheticTarball (baseDir, name, files) {
  const stageDir = path.join(baseDir, name)
  const pkgDir = path.join(stageDir, 'package')
  fs.mkdirSync(pkgDir, { recursive: true })
  for (const [relPath, fileSpec] of Object.entries(files)) {
    const fullPath = path.join(pkgDir, relPath)
    fs.mkdirSync(path.dirname(fullPath), { recursive: true })
    const content = typeof fileSpec === 'string' ? fileSpec : fileSpec.content
    fs.writeFileSync(fullPath, content)
    if (typeof fileSpec === 'object' && fileSpec.mode !== undefined) {
      fs.chmodSync(fullPath, fileSpec.mode)
    }
  }
  const tgzPath = path.join(baseDir, `${name}.tgz`)
  const r = runCmd('tar', ['-czf', tgzPath, '-C', stageDir, 'package'])
  if (r.status !== 0) {
    throw new Error(`构造自测归档失败: ${r.stderr}`)
  }
  return tgzPath
}

function buildValidCliSelfTestFiles () {
  return {
    'package.json': JSON.stringify({
      name: '@tarojs/cli',
      version: '4.4.0-beta.0',
      main: 'index.js',
      bin: { taro: 'bin/taro' },
      scripts: { postinstall: 'node postinstall.js' },
      engines: { node: DEFAULT_CORE_RANGE },
      dependencies: { semver: '^7.6.0', '@tarojs/helper': '4.4.0-beta.0' }
    }, null, 2),
    'bin/check-node-version.js': "'use strict'\nmodule.exports = {}\n",
    'bin/taro': {
      content: "#!/usr/bin/env node\nrequire('./check-node-version').enforceNodeVersionForCli()\nrequire('../dist/util')\nrequire('../dist/cli')\n",
      mode: 0o755
    },
    'postinstall.js': [
      "const { shouldRunPostinstall } = require('./bin/check-node-version')",
      'if (!shouldRunPostinstall()) process.exit(0)',
      "const axios = require('axios')",
      'module.exports = { axios }'
    ].join('\n'),
    'index.js': "module.exports = require('./dist/index.js').default\n",
    'dist/index.js': 'exports.default = {}\n',
    'dist/cli.js': "const { assertNodeVersionForProgrammatic } = require('../bin/check-node-version')\nclass CLI { constructor () { assertNodeVersionForProgrammatic() } }\nexports.default = CLI\n",
    'dist/util/index.js': 'exports.printPkgVersion = () => {}\n',
    'dist/create/project.js': "const { assertNodeVersionForProgrammatic } = require('../../bin/check-node-version')\nclass Project { constructor () { assertNodeVersionForProgrammatic() } }\nexports.default = Project\n",
    'templates/default/index.js': '// template\n'
  }
}

function testUnpublishedDependencies (tmpDir) {
  const version = '4.4.0-local.1'
  const pack = (name, dependencies) => createSyntheticTarball(tmpDir, name, {
    'package.json': JSON.stringify({ name: `@tarojs-test/${name}`, version, dependencies })
  })
  const cli = pack('cli', { '@tarojs-test/service': version })
  const service = pack('service', { '@tarojs-test/shared': version })
  const shared = pack('shared', {})
  const modes = probeInstallModes(getNodeInfo(process.execPath), cli, [service, shared], DEFAULT_CORE_RANGE, { withPnpm: true, offline: true })
  // 这些模拟包没有 engines 限制，所有 Node 版本都应能离线解析整条依赖链。
  const failures = modes.filter(mode => mode.status !== 0)
  return { name: 'unpublished-workspace-dependencies', passed: failures.length === 0, failures }
}

function testLocalTarballEngine (tmpDir) {
  const nodeInfo = getNodeInfo(process.execPath)
  const unsupportedRange = `>${process.versions.node}`
  const tgz = createSyntheticTarball(tmpDir, 'strict-engine', {
    'package.json': JSON.stringify({ name: '@tarojs-test/strict-engine', version: '1.0.0', engines: { node: unsupportedRange } })
  })
  const modes = probeInstallModes(nodeInfo, tgz, [], unsupportedRange, { withPnpm: true, offline: true })
  const failures = modes.filter(mode => !mode.ok)
  return { name: 'local-tarball-engine', passed: failures.length === 0, failures }
}

function runSelfTest (withPnpm = false) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-tgz-selftest-'))
  try {
    const validFiles = buildValidCliSelfTestFiles()
    const basePkg = JSON.parse(validFiles['package.json'])
    const omitFile = key => Object.fromEntries(Object.entries(validFiles).filter(([k]) => k !== key))
    const eslintConfig = { name: 'eslint-config-taro', version: basePkg.version }

    const cases = [
      {
        name: 'valid-cli-tgz',
        files: validFiles,
        opts: { expectedName: '@tarojs/cli', expectedVersion: '4.4.0-beta.0', expectCli: true },
        expectOk: true
      },
      {
        name: 'missing-check-module',
        files: omitFile('bin/check-node-version.js'),
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'missing-required-file: package/bin/check-node-version.js'
      },
      {
        name: 'non-executable-bin-taro',
        files: { ...validFiles, 'bin/taro': { content: validFiles['bin/taro'].content, mode: 0o644 } },
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'bin-taro-not-executable'
      },
      {
        name: 'unresolved-workspace-dep',
        files: {
          ...validFiles,
          'package.json': JSON.stringify({
            ...basePkg,
            dependencies: { semver: '^7.6.0', '@tarojs/helper': 'workspace:*' }
          })
        },
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'unresolved-workspace-dep'
      },
      {
        name: 'eslint-config-node-exception',
        files: {
          'package.json': JSON.stringify({ ...eslintConfig, engines: { node: '^20.19.0 || ^22.13.0 || >=24' } })
        },
        expectOk: true
      },
      {
        name: 'eslint-config-missing-node-exception',
        files: {
          'package.json': JSON.stringify({ ...eslintConfig, engines: { node: DEFAULT_CORE_RANGE } })
        },
        expectOk: false,
        expectFailure: 'engines-mismatch'
      },
      {
        name: 'wrong-engines-range',
        files: {
          ...validFiles,
          'package.json': JSON.stringify({ ...basePkg, engines: { node: '>= 18' } })
        },
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'engines-mismatch'
      },
      {
        name: 'postinstall-axios-before-gate',
        files: {
          ...validFiles,
          'postinstall.js': "require('axios')\nrequire('./bin/check-node-version').shouldRunPostinstall()\n"
        },
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'postinstall-early-require-before-gate: axios'
      },
      {
        name: 'cli-renamed-to-helper',
        files: {
          ...validFiles,
          'package.json': JSON.stringify({ ...basePkg, name: '@tarojs/helper' })
        },
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'unexpected-package-name'
      },
      {
        name: 'cli-version-0.0.0',
        files: {
          ...validFiles,
          'package.json': JSON.stringify({ ...basePkg, version: '0.0.0' })
        },
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'placeholder-version-0.0.0'
      },
      {
        name: 'cli-version-0.0.0-even-with-expected-version',
        files: {
          ...validFiles,
          'package.json': JSON.stringify({ ...basePkg, version: '0.0.0' })
        },
        opts: { expectedName: '@tarojs/cli', expectedVersion: '0.0.0', expectCli: true },
        expectOk: false,
        expectFailure: 'placeholder-version-0.0.0'
      },
      {
        name: 'cli-missing-version',
        files: {
          ...validFiles,
          'package.json': JSON.stringify({ ...basePkg, version: undefined })
        },
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'missing-version'
      },
      {
        name: 'postinstall-axios-between-import-and-call',
        files: {
          ...validFiles,
          'postinstall.js': [
            "const { shouldRunPostinstall } = require('./bin/check-node-version')",
            "const axios = require('axios')",
            'if (!shouldRunPostinstall()) process.exit(0)',
            'module.exports = { axios }'
          ].join('\n')
        },
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'postinstall-early-require-before-gate: axios'
      },
      {
        name: 'bin-taro-early-require-dist-cli',
        files: {
          ...validFiles,
          'bin/taro': {
            content: "#!/usr/bin/env node\nconst CLI = require('../dist/cli').default\nrequire('./check-node-version').enforceNodeVersionForCli()\nnew CLI().run()\n",
            mode: 0o755
          }
        },
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'bin-taro-early-require-before-gate: ../dist/cli'
      },
      {
        name: 'dist-project-missing-gate',
        files: {
          ...validFiles,
          'dist/create/project.js': 'class Project { constructor () {} }\nexports.default = Project\n'
        },
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'dist-project-missing-programmatic-gate'
      },
      {
        name: 'missing-dist-index',
        files: omitFile('dist/index.js'),
        opts: { expectedName: '@tarojs/cli', expectCli: true },
        expectOk: false,
        expectFailure: 'missing-required-file: package/dist/index.js'
      }
    ]

    const results = []
    let validTgzPath = null
    for (const tc of cases) {
      const tgzPath = createSyntheticTarball(tmpDir, tc.name, tc.files)
      if (tc.name === 'valid-cli-tgz') validTgzPath = tgzPath
      const res = auditSingleTarball(tgzPath, tc.opts)
      const matchedOk = res.ok === tc.expectOk
      const matchedFailure = !tc.expectFailure || res.failures.some(f => f.includes(tc.expectFailure))
      results.push({
        name: tc.name,
        passed: matchedOk && matchedFailure,
        actualOk: res.ok,
        failures: res.failures
      })
    }

    const emptyExpected = auditTarballs([validTgzPath], { expectedPackages: [] })
    const missingExpected = auditTarballs([validTgzPath], {
      expectedPackages: [
        { name: '@tarojs/cli', version: '4.4.0-beta.1' },
        { name: '@tarojs/helper', version: '4.4.0-beta.0' }
      ]
    })
    const expectedCheckPassed = !emptyExpected.ok &&
      emptyExpected.manifestErrors.includes('empty-expected-packages') &&
      !missingExpected.ok &&
      missingExpected.missingExpected.includes('@tarojs/helper') &&
      missingExpected.versionMismatches.some(m => m.includes('@tarojs/cli'))

    results.push({
      name: 'expected-packages-validation',
      passed: expectedCheckPassed,
      actualOk: false,
      failures: [...emptyExpected.manifestErrors, ...missingExpected.missingExpected, ...missingExpected.versionMismatches]
    })

    const pnpm10Sass = extractEngineAttribution([
      'ERR_PNPM_UNSUPPORTED_ENGINE  Unsupported environment (bad pnpm and/or Node.js version)',
      'Your Node version is incompatible with "sass@1.109.0".',
      'Expected version: >=20.19.0',
      'Got: v18.20.8'
    ].join('\n'))
    const pnpm10Cli = extractEngineAttribution([
      'ERR_PNPM_UNSUPPORTED_ENGINE  Unsupported environment',
      'Your Node version is incompatible with "@tarojs/cli@4.3.3".',
      `Expected version: ${DEFAULT_CORE_RANGE}`
    ].join('\n'))
    const npmCli = extractEngineAttribution([
      'npm error code EBADENGINE',
      'npm error EBADENGINE package: @tarojs/cli@4.3.3',
      `npm error EBADENGINE required: { node: '${DEFAULT_CORE_RANGE}' }`
    ].join('\n'))
    const attrPassed = pnpm10Sass.failedPackage === 'sass@1.109.0' &&
      pnpm10Sass.requiredNode === '>=20.19.0' &&
      pnpm10Sass.attribution === 'transitive-dep' &&
      pnpm10Cli.failedPackage === '@tarojs/cli@4.3.3' &&
      pnpm10Cli.attribution === 'cli' &&
      npmCli.failedPackage === '@tarojs/cli@4.3.3' &&
      npmCli.attribution === 'cli'
    results.push({
      name: 'pnpm10-and-npm-attribution',
      passed: attrPassed,
      actualOk: attrPassed,
      failures: attrPassed ? [] : [JSON.stringify({ pnpm10Sass, pnpm10Cli, npmCli })]
    })

    if (withPnpm) results.push(testUnpublishedDependencies(tmpDir), testLocalTarballEngine(tmpDir))
    const allPassed = results.every(r => r.passed)
    return { ok: allPassed, total: results.length, passed: results.filter(r => r.passed).length, results }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

function parseCliArgs (argv) {
  const args = {
    mode: null,
    tgzs: [],
    tgzDir: null,
    cliTgz: null,
    extraTgzs: [],
    nodeBins: [],
    coreRange: DEFAULT_CORE_RANGE,
    expectedVersion: null,
    expectedPackagesFile: null,
    registry: null,
    withPnpm: false,
    skipInstallMatrix: false,
    allowWorkspaceProtocol: false,
    json: false,
    report: null
  }

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--self-test') args.mode = 'self-test'
    else if (a === 'audit-tgz' || a === 'verify-consumer') args.mode = a
    else if (a === '--tgz') args.tgzs.push(argv[++i])
    else if (a === '--tgz-dir') args.tgzDir = argv[++i]
    else if (a === '--cli-tgz') args.cliTgz = argv[++i]
    else if (a === '--extra-tgz') args.extraTgzs.push(argv[++i])
    else if (a === '--node') args.nodeBins.push(argv[++i])
    else if (a === '--core-range') args.coreRange = argv[++i]
    else if (a === '--expected-version') args.expectedVersion = argv[++i]
    else if (a === '--expected-packages') args.expectedPackagesFile = argv[++i]
    else if (a === '--registry') args.registry = argv[++i]
    else if (a === '--with-pnpm') args.withPnpm = true
    else if (a === '--skip-install-matrix') args.skipInstallMatrix = true
    else if (a === '--allow-workspace-protocol') args.allowWorkspaceProtocol = true
    else if (a === '--json') args.json = true
    else if (a === '--report') args.report = argv[++i]
  }
  return args
}

function collectTgzSpecs (args) {
  const seen = new Set()
  const specs = []
  const add = (tgzPath, extra) => {
    const resolved = path.resolve(tgzPath)
    if (seen.has(resolved)) return
    seen.add(resolved)
    specs.push({ tgzPath: resolved, ...extra })
  }

  if (args.cliTgz) {
    add(args.cliTgz, { expectedName: '@tarojs/cli', expectCli: true })
  }
  for (const p of args.tgzs) {
    add(p, {})
  }
  if (args.tgzDir && fs.existsSync(args.tgzDir)) {
    for (const file of fs.readdirSync(args.tgzDir).sort()) {
      if (file.endsWith('.tgz')) {
        add(path.join(args.tgzDir, file), {})
      }
    }
  }
  return specs
}

function main () {
  const args = parseCliArgs(process.argv.slice(2))
  let output

  if (args.mode === 'self-test') {
    output = runSelfTest(args.withPnpm)
  } else if (args.mode === 'audit-tgz') {
    const specs = collectTgzSpecs(args)
    if (specs.length === 0) {
      console.error('请通过 --tgz <file>、--cli-tgz <file> 或 --tgz-dir <dir> 指定待检查的 .tgz 文件')
      process.exit(2)
    }
    const expectedPackages = args.expectedPackagesFile
      ? loadExpectedPackagesFile(args.expectedPackagesFile)
      : null
    output = auditTarballs(specs, {
      coreRange: args.coreRange,
      expectedVersion: args.expectedVersion,
      expectedPackages,
      allowWorkspaceProtocol: args.allowWorkspaceProtocol
    })
  } else if (args.mode === 'verify-consumer') {
    if (!args.cliTgz || args.nodeBins.length === 0) {
      console.error('verify-consumer 需要提供 --cli-tgz <path> 与至少一个 --node <nodeBinPath>')
      process.exit(2)
    }
    output = verifyConsumer(args)
  } else {
    console.log([
      '用法:',
      '  node scripts/verify-node-tarball.js --self-test [--with-pnpm]',
      '  node scripts/verify-node-tarball.js audit-tgz --cli-tgz <path> [--tgz-dir <dir>] [--expected-version <ver>] [--expected-packages <file>] [--report <file>]',
      '  node scripts/verify-node-tarball.js verify-consumer --cli-tgz <path> [--expected-version <ver>] --node <node18> --node <node20.18> --node <node20.19> --node <node22.12> --node <node22.13> --node <node24> [--extra-tgz <path>] [--with-pnpm] [--report <file>]'
    ].join('\n'))
    process.exit(0)
  }

  const serialized = JSON.stringify(output, null, 2)
  if (args.report) {
    fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true })
    fs.writeFileSync(path.resolve(args.report), `${serialized}\n`)
  }
  console.log(serialized)
  process.exit(output.ok ? 0 : 1)
}

if (require.main === module) {
  main()
}

module.exports = {
  DEFAULT_CORE_RANGE,
  loadSemver,
  classifyNodeVersion,
  extractEngineAttribution,
  auditSingleTarball,
  auditTarballs,
  verifyConsumer,
  runSelfTest
}
