#!/usr/bin/env node
/* eslint-disable no-console */

/**
 * D01 / D02: Taro Node.js engines.node 全仓清单扫描与一致性校验脚本
 *
 * 用法：
 *   node scripts/check-node-engines.js --mode=inventory [--expected "^20.19.0 || >=22.13.0"] [--json report.json]
 *   node scripts/check-node-engines.js --mode=check [--expected "^20.19.0 || >=22.13.0"] [--expected-packages manifest.json] [--json report.json]
 *   node scripts/check-node-engines.js --self-test
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const DEFAULT_CORE_RANGE = '^20.19.0 || >=22.13.0'

/**
 * napi-rs target triple 到 npm 平台包目录/包名的映射。
 */
const NAPI_DEFAULT_TRIPLES = [
  'x86_64-apple-darwin',
  'x86_64-unknown-linux-gnu',
  'x86_64-pc-windows-msvc'
]

const NAPI_TRIPLE_TO_PLATFORM = {
  'x86_64-apple-darwin': 'darwin-x64',
  'aarch64-apple-darwin': 'darwin-arm64',
  'x86_64-unknown-linux-gnu': 'linux-x64-gnu',
  'x86_64-unknown-linux-musl': 'linux-x64-musl',
  'aarch64-unknown-linux-gnu': 'linux-arm64-gnu',
  'x86_64-pc-windows-msvc': 'win32-x64-msvc'
}

/**
 * 已审批的包级例外清单（D01 / 1.3 节）。
 * 每项必须显式记录：
 * - name: 包名（不可重复）
 * - expected: 批准的 engines.node 范围（必须是核心范围的合法、非空、严格子集）
 * - reason: 限制来源与触发路径
 * - owner: 负责人
 * - approvedBy: 审批人/记录
 * - reviewCondition: 复查条件
 */
const APPROVED_EXCEPTIONS = [
  {
    name: 'eslint-config-taro',
    expected: '^20.19.0 || ^22.13.0 || >=24',
    reason: '#19782 的 typescript-eslint 8 引入 eslint-visitor-keys@5，严格安装额外排除 Node 23',
    owner: 'eslint-config-taro 维护者',
    approvedBy: 'docs/taro-4.4.0-node/migration-guide.md#eslint-config-taro（随该例外合入生效）',
    reviewCondition: 'eslint-visitor-keys 放宽 Node 要求或 Taro 核心范围变更时复查'
  }
]

/**
 * 显式记录并说明排除原因的非扫描路径（D01）。
 */
const DOCUMENTED_EXCLUSIONS = [
  {
    pattern: 'packages/taro-components/loader/package.json',
    reason: '内部 Stencil loader 子包（private: true），非独立发布包'
  },
  {
    pattern: 'packages/taro-cli/templates/**',
    reason: '内置项目/插件模板目录，由 D05 模板建项测试单独验证'
  },
  {
    pattern: 'examples/**',
    reason: '本地示例项目，非发布产物'
  },
  {
    pattern: '**/__tests__/**, **/dist/**, **/harmony_project/**, **/node_modules/**',
    reason: '测试样例、构建产物、原生工程与依赖目录'
  }
]

const EXPLICIT_EXCLUDED_PACKAGE_PATHS = new Set([
  'packages/taro-components/loader/package.json'
])

const ALWAYS_SKIP_DIRS = new Set(['node_modules', '.git'])

// ---------------------------------------------------------------------------
// 复用官方 semver（要求支持 validRange / minVersion / subset）
// ---------------------------------------------------------------------------

function loadSemver (rootDir) {
  const repoRoot = path.resolve(__dirname, '..')
  const searchDirs = [
    path.join(rootDir, 'packages', 'taro-cli'),
    rootDir,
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
        typeof mod.validRange === 'function' &&
        typeof mod.minVersion === 'function' &&
        typeof mod.subset === 'function'
      ) {
        return mod
      }
    } catch (_) {
      // 继续尝试下一个解析路径
    }
  }

  throw new Error('无法加载支持 semver.subset 的 semver@^7 模块，请先在仓库中执行 pnpm install')
}

function validateRangeWithSemver (semver, rangeStr) {
  if (typeof rangeStr !== 'string' || !rangeStr.trim()) {
    return { valid: false, empty: false, error: 'range 为空或非字符串' }
  }
  const normalized = semver.validRange(rangeStr)
  if (!normalized) {
    return { valid: false, empty: false, error: `非法 semver range: "${rangeStr}"` }
  }
  const minVer = semver.minVersion(rangeStr)
  if (!minVer) {
    return { valid: true, empty: true, error: `semver range 为空集: "${rangeStr}"` }
  }
  return { valid: true, empty: false, normalized }
}

function isStrictSubsetWithSemver (semver, subRange, superRange) {
  return semver.subset(subRange, superRange) && !semver.subset(superRange, subRange)
}

// ---------------------------------------------------------------------------
// Workspace 解析与递归扫描（对齐 pnpm-workspace.yaml）
// ---------------------------------------------------------------------------

function globToRegExp (pattern) {
  const normalized = pattern.replace(/\\/g, '/').replace(/\/+$/, '')
  let regexStr = '^'
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?'
          i += 2
        } else {
          regexStr += '.*'
          i += 1
        }
      } else {
        regexStr += '[^/]*'
      }
    } else if (ch === '?') {
      regexStr += '[^/]'
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      regexStr += '\\' + ch
    } else {
      regexStr += ch
    }
  }
  regexStr += '$'
  return new RegExp(regexStr)
}

function parsePnpmWorkspacePatterns (rootDir) {
  const wsPath = path.join(rootDir, 'pnpm-workspace.yaml')
  if (!fs.existsSync(wsPath)) {
    return {
      source: 'fallback-default',
      includes: ['packages/**', 'npm/**', 'crates/native_binding', 'tests'],
      excludes: [
        'packages/taro-cli/templates/**',
        '**/__tests__/**',
        '**/dist/**',
        '**/harmony_project/**'
      ]
    }
  }

  const content = fs.readFileSync(wsPath, 'utf-8')
  const includes = []
  const excludes = []
  let inPackages = false

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (/^packages\s*:/.test(trimmed)) {
      inPackages = true
      continue
    }
    if (inPackages && !rawLine.startsWith(' ') && !rawLine.startsWith('\t') && !trimmed.startsWith('-')) {
      inPackages = false
      continue
    }
    if (!inPackages) continue

    const itemMatch = trimmed.match(/^-\s+['"]?([^'"]+?)['"]?\s*(?:#.*)?$/)
    if (!itemMatch) continue
    const pat = itemMatch[1].trim()
    if (pat.startsWith('!')) {
      excludes.push(pat.slice(1))
    } else {
      includes.push(pat)
    }
  }

  return { source: 'pnpm-workspace.yaml', includes, excludes }
}

function shouldExcludeDirOrPkg (relDir, excludeRegexes) {
  if (!relDir || relDir === '.') return false
  if (relDir === 'examples' || relDir.startsWith('examples/')) return true
  const pkgPath = `${relDir}/package.json`
  if (EXPLICIT_EXCLUDED_PACKAGE_PATHS.has(pkgPath)) return true
  return excludeRegexes.some(rx => rx.test(relDir) || rx.test(pkgPath))
}

function classifyGroup (relPath) {
  if (relPath === 'package.json') return 'root'
  if (relPath.startsWith('packages/')) return 'packages'
  if (relPath.startsWith('npm/')) return 'npm'
  if (relPath === 'crates/native_binding/package.json') return 'crates/native_binding'
  if (relPath === 'tests/package.json' || relPath.startsWith('tests/')) return 'tests'
  return 'workspace'
}

function discoverPackages (rootDir) {
  const wsConfig = parsePnpmWorkspacePatterns(rootDir)
  const activeIncludes = wsConfig.includes.filter(p => !p.startsWith('examples/'))
  const includeRegexes = activeIncludes.map(globToRegExp)
  const excludeRegexes = wsConfig.excludes.map(globToRegExp)

  const discoveredMap = new Map()
  const rootPkg = path.join(rootDir, 'package.json')
  if (fs.existsSync(rootPkg)) {
    discoveredMap.set('package.json', {
      group: 'root',
      relPath: 'package.json',
      absPath: rootPkg
    })
  }

  const walkRoots = new Set()
  for (const pat of activeIncludes) {
    const clean = pat.replace(/\\/g, '/').replace(/\/+$/, '')
    const firstSegment = clean.split('/')[0]
    walkRoots.add(!firstSegment || firstSegment.includes('*') ? '.' : firstSegment)
  }

  const walk = currentAbs => {
    if (!fs.existsSync(currentAbs)) return
    let stat
    try {
      stat = fs.statSync(currentAbs)
    } catch (_) {
      return
    }
    if (!stat.isDirectory()) return

    const relDir = path.relative(rootDir, currentAbs).replace(/\\/g, '/')
    if (relDir && shouldExcludeDirOrPkg(relDir, excludeRegexes)) return

    if (relDir) {
      const pkgAbs = path.join(currentAbs, 'package.json')
      const pkgRel = `${relDir}/package.json`
      if (
        fs.existsSync(pkgAbs) &&
        !EXPLICIT_EXCLUDED_PACKAGE_PATHS.has(pkgRel) &&
        includeRegexes.some(rx => rx.test(relDir))
      ) {
        discoveredMap.set(pkgRel, {
          group: classifyGroup(pkgRel),
          relPath: pkgRel,
          absPath: pkgAbs
        })
      }
    }

    const entries = fs.readdirSync(currentAbs, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || ALWAYS_SKIP_DIRS.has(entry.name)) continue
      walk(path.join(currentAbs, entry.name))
    }
  }

  for (const startRel of Array.from(walkRoots).sort()) {
    walk(startRel === '.' ? rootDir : path.join(rootDir, startRel))
  }

  const discovered = Array.from(discoveredMap.values()).sort((a, b) => a.relPath.localeCompare(b.relPath))
  const packages = discovered.map(item => {
    const manifest = readJson(item.absPath)
    const enginesNode = manifest.engines && typeof manifest.engines.node === 'string'
      ? manifest.engines.node
      : null
    return {
      group: item.group,
      relPath: item.relPath,
      name: manifest.name || `<unnamed:${item.relPath}>`,
      version: manifest.version || null,
      private: Boolean(manifest.private),
      enginesNode,
      manifest
    }
  })

  return { wsConfig, packages }
}

// ---------------------------------------------------------------------------
// 命令行参数与辅助方法
// ---------------------------------------------------------------------------

function parseArgs (argv) {
  const opts = {
    mode: 'check',
    rootDir: path.resolve(__dirname, '..'),
    expected: null,
    exceptionsFile: null,
    expectedPackagesFile: null,
    jsonOut: null,
    selfTest: false
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--self-test') {
      opts.selfTest = true
    } else if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length)
    } else if (arg === '--mode' && argv[i + 1]) {
      opts.mode = argv[++i]
    } else if (arg.startsWith('--root=')) {
      opts.rootDir = path.resolve(arg.slice('--root='.length))
    } else if (arg === '--root' && argv[i + 1]) {
      opts.rootDir = path.resolve(argv[++i])
    } else if (arg.startsWith('--expected=')) {
      opts.expected = arg.slice('--expected='.length)
    } else if (arg === '--expected' && argv[i + 1]) {
      opts.expected = argv[++i]
    } else if (arg.startsWith('--exceptions=')) {
      opts.exceptionsFile = path.resolve(arg.slice('--exceptions='.length))
    } else if (arg === '--exceptions' && argv[i + 1]) {
      opts.exceptionsFile = path.resolve(argv[++i])
    } else if (arg.startsWith('--expected-packages=')) {
      opts.expectedPackagesFile = path.resolve(arg.slice('--expected-packages='.length))
    } else if (arg === '--expected-packages' && argv[i + 1]) {
      opts.expectedPackagesFile = path.resolve(argv[++i])
    } else if (arg.startsWith('--json=')) {
      opts.jsonOut = path.resolve(arg.slice('--json='.length))
    } else if (arg === '--json' && argv[i + 1]) {
      opts.jsonOut = path.resolve(argv[++i])
    } else if (arg === '-h' || arg === '--help') {
      printHelp()
      process.exit(0)
    } else {
      console.error(`未知参数: ${arg}`)
      printHelp()
      process.exit(2)
    }
  }

  if (!opts.selfTest && !['inventory', 'check'].includes(opts.mode)) {
    console.error(`不支持的 --mode 值: ${opts.mode}（仅支持 inventory 或 check）`)
    process.exit(2)
  }

  return opts
}

function printHelp () {
  console.log([
    '用法: node scripts/check-node-engines.js [options]',
    '',
    '选项:',
    '  --mode=inventory|check       inventory 输出全量清单；check 执行一致性校验（默认 check）',
    '  --expected <range>           指定期望的核心 engines.node（CI 建议显式传入）',
    '  --exceptions <file>          指定外部 JSON 例外清单文件',
    '  --expected-packages <file>   指定独立应发布包清单 JSON（字符串数组或含非空 name 的对象数组）',
    '  --root <dir>                 指定仓库根目录（默认当前脚本上级目录）',
    '  --json <file>                将结构化报告写入指定 JSON 文件',
    '  --self-test                  运行 D02 全量反例自测',
    '  -h, --help                   显示帮助信息'
  ].join('\n'))
}

function getGitSha (rootDir) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: rootDir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch (_) {
    return 'unknown'
  }
}

function readJson (filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'))
}

function loadExceptions (exceptionsFile) {
  if (!exceptionsFile) return APPROVED_EXCEPTIONS
  const loaded = readJson(exceptionsFile)
  if (!Array.isArray(loaded)) {
    throw new Error(`例外清单文件必须为 JSON 数组: ${exceptionsFile}`)
  }
  return loaded
}

function loadExpectedPackages (expectedPackagesFile) {
  if (!expectedPackagesFile) return null
  const loaded = readJson(expectedPackagesFile)
  if (!Array.isArray(loaded)) {
    throw new Error(`候选包清单文件必须为 JSON 数组: ${expectedPackagesFile}`)
  }
  return loaded
}

function deriveExpectedBindingPlatforms (bindingPkg) {
  const platforms = new Set()
  const napiTriples = bindingPkg.manifest && bindingPkg.manifest.napi && bindingPkg.manifest.napi.triples
  if (napiTriples) {
    if (napiTriples.default) {
      for (const triple of NAPI_DEFAULT_TRIPLES) {
        if (NAPI_TRIPLE_TO_PLATFORM[triple]) {
          platforms.add(NAPI_TRIPLE_TO_PLATFORM[triple])
        }
      }
    }
    if (Array.isArray(napiTriples.additional)) {
      for (const triple of napiTriples.additional) {
        if (NAPI_TRIPLE_TO_PLATFORM[triple]) {
          platforms.add(NAPI_TRIPLE_TO_PLATFORM[triple])
        }
      }
    }
  }

  const optDeps = bindingPkg.manifest && bindingPkg.manifest.optionalDependencies
  if (optDeps && typeof optDeps === 'object') {
    for (const depName of Object.keys(optDeps)) {
      const m = depName.match(/^@tarojs\/binding-(.+)$/)
      if (m) platforms.add(m[1])
    }
  }

  return Array.from(platforms).sort()
}

// ---------------------------------------------------------------------------
// 拆分后的子校验函数（保持低圈复杂度）
// ---------------------------------------------------------------------------

function validateBindingPackages (packages, failures) {
  const bindingMain = packages.find(p => p.relPath === 'crates/native_binding/package.json')
  if (!bindingMain) {
    failures.push({
      type: 'missing-binding-main',
      name: '@tarojs/binding',
      relPath: 'crates/native_binding/package.json',
      expected: 'Binding 主包 @tarojs/binding 必须存在',
      actual: '<missing>',
      message: '缺少 Binding 主包 @tarojs/binding (crates/native_binding/package.json)'
    })
    return
  }

  if (bindingMain.name !== '@tarojs/binding' || bindingMain.private) {
    failures.push({
      type: 'invalid-binding-main',
      name: bindingMain.name,
      relPath: bindingMain.relPath,
      expected: '非私有且包名为 "@tarojs/binding"',
      actual: `${bindingMain.name} (private=${bindingMain.private})`,
      message: `Binding 主包配置异常 (${bindingMain.relPath})：实际包名 "${bindingMain.name}"，private=${bindingMain.private}`
    })
  }

  const expectedPlatforms = deriveExpectedBindingPlatforms(bindingMain)
  for (const platform of expectedPlatforms) {
    const expectedRel = `npm/${platform}/package.json`
    const expectedName = `@tarojs/binding-${platform}`
    const pkgAtPath = packages.find(p => p.relPath === expectedRel)
    if (!pkgAtPath) {
      failures.push({
        type: 'missing-binding-platform',
        name: expectedName,
        relPath: expectedRel,
        expected: `Binding 平台包 ${expectedName} 必须存在于 ${expectedRel}`,
        actual: '<missing>',
        message: `缺少 Binding 平台包 ${expectedName} (${expectedRel})`
      })
    } else if (pkgAtPath.name !== expectedName || pkgAtPath.private) {
      failures.push({
        type: 'invalid-binding-platform',
        name: pkgAtPath.name,
        relPath: expectedRel,
        expected: `非私有且包名为 "${expectedName}"`,
        actual: `${pkgAtPath.name} (private=${pkgAtPath.private})`,
        message: `Binding 平台包 ${expectedRel} 异常：期望非私有 "${expectedName}"，实际 "${pkgAtPath.name}" (private=${pkgAtPath.private})`
      })
    }
  }
}

function validateExpectedPublishablePackages (packages, expectedPackageEntries, failures) {
  if (!Array.isArray(expectedPackageEntries)) return

  if (expectedPackageEntries.length === 0) {
    failures.push({
      type: 'empty-expected-packages',
      name: '<expected-packages>',
      relPath: '<expected-packages>',
      expected: '显式传入的候选应发布清单至少包含 1 个包',
      actual: '[]',
      message: '显式传入的 --expected-packages 候选应发布清单为空数组 []，拒绝放行以防止上游清单生成失败导致漏检'
    })
    return
  }

  const publicByName = new Map(packages.filter(p => !p.private).map(p => [p.name, p]))
  const privateByName = new Map(packages.filter(p => p.private).map(p => [p.name, p]))
  const seenExpected = new Set()

  expectedPackageEntries.forEach((entry, idx) => {
    const name = typeof entry === 'string'
      ? entry.trim()
      : (entry && typeof entry === 'object' && typeof entry.name === 'string' ? entry.name.trim() : '')

    if (!name) {
      failures.push({
        type: 'invalid-expected-package-entry',
        name: `<index:${idx}>`,
        relPath: '<expected-packages>',
        expected: '非空字符串或包含非空 name 字段的对象',
        actual: JSON.stringify(entry),
        message: `候选应发布清单第 ${idx} 项缺少有效包名: ${JSON.stringify(entry)}`
      })
      return
    }

    if (seenExpected.has(name)) {
      failures.push({
        type: 'duplicate-expected-package-entry',
        name,
        relPath: '<expected-packages>',
        expected: '候选应发布清单中包名唯一',
        actual: name,
        message: `候选应发布清单存在重复条目 "${name}"`
      })
      return
    }
    seenExpected.add(name)

    if (publicByName.has(name)) return

    if (privateByName.has(name)) {
      const privPkg = privateByName.get(name)
      failures.push({
        type: 'expected-package-is-private',
        name,
        relPath: privPkg.relPath,
        expected: '应发布包必须为非私有（private !== true）',
        actual: 'private: true',
        message: `应发布清单中的包 "${name}" (${privPkg.relPath}) 当前被标记为 private: true，未进入可发布集合`
      })
    } else {
      failures.push({
        type: 'missing-expected-package',
        name,
        relPath: '<expected-packages>',
        expected: `应发布清单中的包 ${name} 必须存在`,
        actual: '<missing>',
        message: `应发布清单中的包 "${name}" 在当前扫描结果中缺失`
      })
    }
  })
}

function validateStructureAndManifests (packages, expectedPackageEntries, failures) {
  const rootManifest = packages.find(p => p.group === 'root')
  if (!rootManifest) {
    failures.push({
      type: 'missing-root-manifest',
      name: 'taro',
      relPath: 'package.json',
      expected: '根目录 package.json 必须存在',
      actual: '<missing>',
      message: '根目录 package.json 缺失，无法确认仓库基线'
    })
  }

  const publicPackages = packages.filter(p => !p.private)
  if (publicPackages.length === 0) {
    failures.push({
      type: 'empty-package-inventory',
      name: '<workspace>',
      relPath: '.',
      expected: '至少存在 1 个可发布包',
      actual: '0',
      message: '未扫描到任何非私有发布包，目录或 workspace 配置可能异常'
    })
  }

  validateBindingPackages(packages, failures)

  const nameToPaths = new Map()
  for (const pkg of packages) {
    if (!nameToPaths.has(pkg.name)) nameToPaths.set(pkg.name, [])
    nameToPaths.get(pkg.name).push(pkg.relPath)
  }
  for (const [name, paths] of nameToPaths.entries()) {
    if (paths.length > 1) {
      failures.push({
        type: 'duplicate-package-name',
        name,
        relPath: paths.join(', '),
        expected: '包名在工作区内唯一',
        actual: `${paths.length} 处重复 (${paths.join(', ')})`,
        message: `发现重复包名 "${name}"：${paths.join(', ')}`
      })
    }
  }

  validateExpectedPublishablePackages(packages, expectedPackageEntries, failures)
  return { rootManifest, publicPackages }
}

function validateCoreRange ({ semver, rootManifest, expectedCoreRange, coreFloorRange, failures }) {
  const coreRange = expectedCoreRange || (rootManifest && rootManifest.enginesNode) || coreFloorRange
  const coreRangeSource = expectedCoreRange
    ? 'cli-arg'
    : (rootManifest && rootManifest.enginesNode ? 'root-package-json' : 'default-constant')

  const coreCheck = validateRangeWithSemver(semver, coreRange)
  const floorCheck = validateRangeWithSemver(semver, coreFloorRange)

  if (!coreCheck.valid || coreCheck.empty) {
    failures.push({
      type: 'invalid-core-range',
      name: (rootManifest && rootManifest.name) || 'taro',
      relPath: 'package.json',
      expected: `合法且非空的 semver 范围（如 "${coreFloorRange}"）`,
      actual: String(coreRange),
      message: `核心范围 "${coreRange}" 校验失败: ${coreCheck.error}`
    })
  } else if (
    !expectedCoreRange &&
    floorCheck.valid &&
    !floorCheck.empty &&
    !semver.subset(coreRange, coreFloorRange)
  ) {
    failures.push({
      type: 'core-range-regression',
      name: (rootManifest && rootManifest.name) || 'taro',
      relPath: 'package.json',
      expected: `不得宽于核心基线 "${coreFloorRange}"`,
      actual: coreRange,
      message: `根目录 engines.node ("${coreRange}") 宽于核心基线 "${coreFloorRange}"，疑似发生整体回退`
    })
  }

  return { coreRange, coreRangeSource, coreValid: coreCheck.valid && !coreCheck.empty }
}

function validateExceptions ({ semver, exceptions, coreRange, coreValid, failures }) {
  const exceptionMap = new Map()

  for (const ex of exceptions) {
    if (!ex || !ex.name || !ex.expected || !ex.reason || !ex.owner || !ex.approvedBy || !ex.reviewCondition) {
      failures.push({
        type: 'invalid-exception-entry',
        name: (ex && ex.name) || '<unknown>',
        relPath: 'APPROVED_EXCEPTIONS',
        expected: '包含 name/expected/reason/owner/approvedBy/reviewCondition',
        actual: JSON.stringify(ex),
        message: `例外条目缺少必要审批字段: ${JSON.stringify(ex)}`
      })
      continue
    }

    if (exceptionMap.has(ex.name)) {
      failures.push({
        type: 'duplicate-exception-entry',
        name: ex.name,
        relPath: 'APPROVED_EXCEPTIONS',
        expected: '每个包最多一条审批例外',
        actual: ex.expected,
        message: `审批例外清单中存在重复包名 "${ex.name}"`
      })
      continue
    }

    const exCheck = validateRangeWithSemver(semver, ex.expected)
    if (!exCheck.valid) {
      failures.push({
        type: 'invalid-exception-range',
        name: ex.name,
        relPath: 'APPROVED_EXCEPTIONS',
        expected: `合法的 semver 范围且严格窄于 "${coreRange}"`,
        actual: ex.expected,
        message: `审批例外 "${ex.name}" 的范围 "${ex.expected}" 非法: ${exCheck.error}`
      })
      continue
    }

    if (exCheck.empty) {
      failures.push({
        type: 'empty-exception-range',
        name: ex.name,
        relPath: 'APPROVED_EXCEPTIONS',
        expected: `非空且严格窄于 "${coreRange}" 的 semver 范围`,
        actual: ex.expected,
        message: `审批例外 "${ex.name}" 的范围 "${ex.expected}" 为空集`
      })
      continue
    }

    if (coreValid && !isStrictSubsetWithSemver(semver, ex.expected, coreRange)) {
      failures.push({
        type: 'exception-not-stricter',
        name: ex.name,
        relPath: 'APPROVED_EXCEPTIONS',
        expected: `严格窄于核心范围 "${coreRange}" 的子集`,
        actual: ex.expected,
        message: `审批例外 "${ex.name}" 的范围 "${ex.expected}" 不是核心范围 "${coreRange}" 的严格子集（禁止放宽或重复声明核心范围）`
      })
      continue
    }

    exceptionMap.set(ex.name, ex)
  }

  return exceptionMap
}

function stripManifest (pkg) {
  return {
    group: pkg.group,
    relPath: pkg.relPath,
    name: pkg.name,
    version: pkg.version,
    private: pkg.private,
    enginesNode: pkg.enginesNode
  }
}

function validatePackageEngines ({ packages, coreRange, exceptionMap, failures }) {
  const seenExceptionNames = new Set()
  const passed = []
  const approvedExceptionHits = []
  const skippedPrivate = []

  for (const pkg of packages) {
    const isRoot = pkg.group === 'root'
    const isPublishable = !pkg.private
    const isPrivateWithEngines = pkg.private && !isRoot && pkg.enginesNode !== null
    const exception = exceptionMap.get(pkg.name)

    if (exception) seenExceptionNames.add(pkg.name)

    const mustCheck = isRoot || isPublishable || isPrivateWithEngines || Boolean(exception)
    if (!mustCheck) {
      skippedPrivate.push(stripManifest(pkg))
      continue
    }

    const expected = exception ? exception.expected : coreRange
    const actual = pkg.enginesNode

    if (actual === null) {
      failures.push({
        type: 'missing-engines-node',
        name: pkg.name,
        relPath: pkg.relPath,
        expected,
        actual: '<missing>',
        message: `${pkg.name} (${pkg.relPath}) 缺少 engines.node，期望 "${expected}"，实际 <missing>`
      })
    } else if (actual !== expected) {
      failures.push({
        type: exception ? 'exception-range-mismatch' : 'range-mismatch',
        name: pkg.name,
        relPath: pkg.relPath,
        expected,
        actual,
        message: `${pkg.name} (${pkg.relPath}) 的 engines.node 不一致（无审批例外或与期望不符），期望 "${expected}"，实际 "${actual}"`
      })
    } else if (exception) {
      approvedExceptionHits.push({ ...stripManifest(pkg), exception })
    } else {
      passed.push(stripManifest(pkg))
    }
  }

  for (const [name, ex] of exceptionMap.entries()) {
    if (!seenExceptionNames.has(name)) {
      failures.push({
        type: 'stale-exception',
        name,
        relPath: 'APPROVED_EXCEPTIONS',
        expected: '对应包存在于当前候选清单中',
        actual: '<not-found>',
        message: `已审批例外 "${name}" (expected: "${ex.expected}") 在当前仓库包清单中未找到`
      })
    }
  }

  return { passed, approvedExceptionHits, skippedPrivate }
}

// ---------------------------------------------------------------------------
// 核心评估入口（D01 / D02）
// ---------------------------------------------------------------------------

function evaluateEngines ({
  rootDir,
  expectedCoreRange = null,
  exceptions = APPROVED_EXCEPTIONS,
  expectedPackageEntries = null,
  coreFloorRange = DEFAULT_CORE_RANGE,
  semverInstance = null
}) {
  const semver = semverInstance || loadSemver(rootDir)
  const { wsConfig, packages } = discoverPackages(rootDir)
  const failures = []

  const { rootManifest, publicPackages } = validateStructureAndManifests(
    packages,
    expectedPackageEntries,
    failures
  )

  const { coreRange, coreRangeSource, coreValid } = validateCoreRange({
    semver,
    rootManifest,
    expectedCoreRange,
    coreFloorRange,
    failures
  })

  const exceptionMap = validateExceptions({
    semver,
    exceptions,
    coreRange,
    coreValid,
    failures
  })

  const { passed, approvedExceptionHits, skippedPrivate } = validatePackageEngines({
    packages,
    coreRange,
    exceptionMap,
    failures
  })

  const sanitizedPackages = packages.map(stripManifest)
  const privatePackages = sanitizedPackages.filter(p => p.private)

  return {
    meta: {
      gitSha: getGitSha(rootDir),
      nodeVersion: process.version,
      generatedAt: new Date().toISOString(),
      rootDir,
      workspaceSource: wsConfig.source,
      coreRange,
      coreRangeSource
    },
    summary: {
      totalScanned: sanitizedPackages.length,
      publicCount: publicPackages.length,
      privateCount: privatePackages.length,
      passedCount: passed.length,
      approvedExceptionCount: approvedExceptionHits.length,
      skippedPrivateCount: skippedPrivate.length,
      failureCount: failures.length
    },
    packages: sanitizedPackages,
    approvedExceptions: approvedExceptionHits,
    skippedPrivate,
    excludedPatterns: DOCUMENTED_EXCLUSIONS,
    failures
  }
}

function printInventory (report) {
  console.log('=== Taro Node.js engines.node 全仓清单（D01）===')
  console.log(`Git SHA:        ${report.meta.gitSha}`)
  console.log(`Workspace:      ${report.meta.workspaceSource}`)
  console.log(`Core Range:     ${report.meta.coreRange} (source: ${report.meta.coreRangeSource})`)
  console.log(`Scanned Total:  ${report.summary.totalScanned} (public: ${report.summary.publicCount}, private: ${report.summary.privateCount})`)
  console.log(`Passed:         ${report.summary.passedCount}`)
  console.log(`Exceptions:     ${report.summary.approvedExceptionCount}`)
  console.log(`Skipped Priv:   ${report.summary.skippedPrivateCount}`)
  console.log(`Mismatches:     ${report.summary.failureCount}`)
  console.log('')

  const byDistribution = new Map()
  for (const pkg of report.packages) {
    const key = `${pkg.private ? 'private' : 'public'} | ${pkg.enginesNode === null ? '<missing>' : pkg.enginesNode}`
    byDistribution.set(key, (byDistribution.get(key) || 0) + 1)
  }

  console.log('分布统计:')
  for (const [k, count] of Array.from(byDistribution.entries()).sort()) {
    console.log(`  - ${k}: ${count}`)
  }

  console.log('\n显式排除路径:')
  for (const ex of report.excludedPatterns) {
    console.log(`  - ${ex.pattern}: ${ex.reason}`)
  }
}

function printCheckResult (report) {
  console.log('=== Taro Node.js engines.node 一致性校验（D02）===')
  console.log(`Git SHA:        ${report.meta.gitSha}`)
  console.log(`Workspace:      ${report.meta.workspaceSource}`)
  console.log(`Core Range:     ${report.meta.coreRange} (source: ${report.meta.coreRangeSource})`)
  console.log(`Total Scanned:  ${report.summary.totalScanned} (public: ${report.summary.publicCount}, private: ${report.summary.privateCount})`)
  console.log(`Passed:         ${report.summary.passedCount}`)
  console.log(`Exceptions:     ${report.summary.approvedExceptionCount}`)
  console.log(`Skipped Priv:   ${report.summary.skippedPrivateCount}`)
  console.log(`Failed:         ${report.summary.failureCount}`)
  console.log('')

  if (report.approvedExceptions.length > 0) {
    console.log('已审批例外命中:')
    for (const item of report.approvedExceptions) {
      console.log(`  - ${item.name} (${item.relPath}): "${item.enginesNode}" [owner: ${item.exception.owner}]`)
    }
    console.log('')
  }

  if (report.failures.length > 0) {
    console.error('❌ 校验失败明细:')
    for (const f of report.failures) {
      console.error(`  - [${f.type}] ${f.message}`)
    }
    return false
  }

  console.log('✅ 所有受检包的 engines.node 均符合核心范围或已审批例外。')
  return true
}

// ---------------------------------------------------------------------------
// D02 全量反例自测
// ---------------------------------------------------------------------------

function writePkg (baseDir, relPath, content) {
  const fullPath = path.join(baseDir, relPath)
  fs.mkdirSync(path.dirname(fullPath), { recursive: true })
  fs.writeFileSync(fullPath, JSON.stringify(content, null, 2) + '\n', 'utf-8')
}

function writeWorkspaceYaml (baseDir) {
  fs.mkdirSync(baseDir, { recursive: true })
  fs.writeFileSync(
    path.join(baseDir, 'pnpm-workspace.yaml'),
    [
      'packages:',
      "  - 'packages/**'",
      "  - 'tests'",
      "  - 'examples/demo'",
      "  - '!packages/taro-cli/templates/**'",
      "  - '!**/__tests__/**'",
      "  - '!**/dist/**'",
      "  - '!**/harmony_project/**'",
      "  - 'npm/**'",
      "  - 'crates/native_binding'",
      ''
    ].join('\n'),
    'utf-8'
  )
}

function buildSelfTestFixture (dir, range) {
  const allPlatforms = [
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64-gnu',
    'linux-x64-gnu',
    'linux-x64-musl',
    'win32-x64-msvc'
  ]
  writeWorkspaceYaml(dir)
  writePkg(dir, 'package.json', { name: 'taro', private: true, engines: { node: range } })
  writePkg(dir, 'packages/pkg-a/package.json', { name: '@tarojs/pkg-a', version: '4.4.0', engines: { node: range } })
  writePkg(dir, 'crates/native_binding/package.json', {
    name: '@tarojs/binding',
    version: '4.4.0',
    engines: { node: range },
    napi: {
      binaryName: 'taro',
      triples: {
        default: true,
        additional: [
          'aarch64-apple-darwin',
          'x86_64-unknown-linux-musl',
          'aarch64-unknown-linux-gnu'
        ]
      }
    }
  })
  for (const plat of allPlatforms) {
    writePkg(dir, `npm/${plat}/package.json`, {
      name: `@tarojs/binding-${plat}`,
      version: '4.4.0',
      engines: { node: range }
    })
  }
  writePkg(dir, 'tests/package.json', { name: '@tarojs/tests', private: true })
  writePkg(dir, 'packages/taro-components/loader/package.json', { name: 'taro-components-loader', private: true })
  writePkg(dir, 'examples/demo/package.json', { name: 'demo', private: true })
}

function assertTest (cond, msg) {
  if (!cond) throw new Error(`自测断言失败: ${msg}`)
}

function runStructureSelfTests (tmpDir, core) {
  const passDir = path.join(tmpDir, 'case-pass')
  buildSelfTestFixture(passDir, core)
  const passReport = evaluateEngines({ rootDir: passDir, expectedCoreRange: core, exceptions: [] })
  assertTest(passReport.summary.failureCount === 0, `正例应无失败，实际: ${JSON.stringify(passReport.failures)}`)

  const noRootDir = path.join(tmpDir, 'case-no-root')
  buildSelfTestFixture(noRootDir, core)
  fs.unlinkSync(path.join(noRootDir, 'package.json'))
  assertTest(
    evaluateEngines({ rootDir: noRootDir, expectedCoreRange: core, exceptions: [] })
      .failures.some(f => f.type === 'missing-root-manifest'),
    '缺失根 package.json 必须失败'
  )

  const noBindingDir = path.join(tmpDir, 'case-no-binding')
  buildSelfTestFixture(noBindingDir, core)
  fs.unlinkSync(path.join(noBindingDir, 'crates/native_binding/package.json'))
  assertTest(
    evaluateEngines({ rootDir: noBindingDir, expectedCoreRange: core, exceptions: [] })
      .failures.some(f => f.type === 'missing-binding-main'),
    '缺失 Binding 主包必须失败'
  )

  const noMuslDir = path.join(tmpDir, 'case-no-musl')
  buildSelfTestFixture(noMuslDir, core)
  fs.unlinkSync(path.join(noMuslDir, 'npm/linux-x64-musl/package.json'))
  assertTest(
    evaluateEngines({ rootDir: noMuslDir, expectedCoreRange: core, exceptions: [] })
      .failures.some(f => f.type === 'missing-binding-platform' && f.name === '@tarojs/binding-linux-x64-musl'),
    '缺失 linux-x64-musl 平台包必须失败'
  )

  const wrongPlatNameDir = path.join(tmpDir, 'case-wrong-binding-name')
  buildSelfTestFixture(wrongPlatNameDir, core)
  writePkg(wrongPlatNameDir, 'npm/linux-x64-musl/package.json', {
    name: '@tarojs/binding-wrong-name',
    version: '4.4.0',
    engines: { node: core }
  })
  assertTest(
    evaluateEngines({ rootDir: wrongPlatNameDir, expectedCoreRange: core, exceptions: [] })
      .failures.some(f => f.type === 'invalid-binding-platform'),
    'Binding 平台包路径正确但包名错误必须失败'
  )

  const emptyDir = path.join(tmpDir, 'case-empty')
  fs.mkdirSync(emptyDir, { recursive: true })
  const emptyReport = evaluateEngines({ rootDir: emptyDir, expectedCoreRange: core, exceptions: [] })
  assertTest(
    emptyReport.failures.some(f => f.type === 'empty-package-inventory') &&
    emptyReport.failures.some(f => f.type === 'missing-root-manifest'),
    '空目录必须失败'
  )

  const privTurnDir = path.join(tmpDir, 'case-priv-turn')
  buildSelfTestFixture(privTurnDir, core)
  writePkg(privTurnDir, 'packages/pkg-a/package.json', {
    name: '@tarojs/pkg-a',
    version: '4.4.0',
    private: true,
    engines: { node: core }
  })
  const privTurnReport = evaluateEngines({
    rootDir: privTurnDir,
    expectedCoreRange: core,
    exceptions: [],
    expectedPackageEntries: ['@tarojs/pkg-a', '@tarojs/missing-pkg', { noName: true }]
  })
  assertTest(privTurnReport.failures.some(f => f.type === 'expected-package-is-private'), '应发布包变成私有包必须失败')
  assertTest(privTurnReport.failures.some(f => f.type === 'missing-expected-package'), '候选清单缺包必须失败')
  assertTest(privTurnReport.failures.some(f => f.type === 'invalid-expected-package-entry'), '候选清单缺少 name 字段的条目必须失败')

  const emptyExpectedReport = evaluateEngines({
    rootDir: passDir,
    expectedCoreRange: core,
    exceptions: [],
    expectedPackageEntries: []
  })
  assertTest(emptyExpectedReport.failures.some(f => f.type === 'empty-expected-packages'), '显式传入空的候选应发布清单 [] 必须失败')
}

function runSemverAndWorkspaceSelfTests (tmpDir, core) {
  const mkEx = (name, expected) => ({
    name,
    expected,
    reason: 'test',
    owner: '@tester',
    approvedBy: 'self-test',
    reviewCondition: 'after test'
  })

  const exDir = path.join(tmpDir, 'case-exceptions')
  const stricterRange = '^20.19.0 || ^22.13.0 || >=24'
  buildSelfTestFixture(exDir, core)
  writePkg(exDir, 'packages/eslint-config-taro/package.json', {
    name: 'eslint-config-taro',
    version: '4.4.0',
    engines: { node: stricterRange }
  })
  const strictOk = evaluateEngines({
    rootDir: exDir,
    expectedCoreRange: core,
    exceptions: [mkEx('eslint-config-taro', stricterRange)]
  })
  assertTest(strictOk.summary.failureCount === 0 && strictOk.summary.approvedExceptionCount === 1, '合法严格子集例外应通过')

  const invalidOrLooserRanges = [
    '>= 18',
    '*',
    'bad-range',
    '>=22.013.0',
    '>=22.13.0-',
    '>=22.13.0-rc.1',
    '>=24.0.0 <20.0.0',
    core
  ]
  for (const badRange of invalidOrLooserRanges) {
    const badDir = path.join(tmpDir, `case-bad-ex-${Buffer.from(badRange).toString('hex')}`)
    buildSelfTestFixture(badDir, core)
    writePkg(badDir, 'packages/eslint-config-taro/package.json', {
      name: 'eslint-config-taro',
      version: '4.4.0',
      engines: { node: badRange }
    })
    const badReport = evaluateEngines({
      rootDir: badDir,
      expectedCoreRange: core,
      exceptions: [mkEx('eslint-config-taro', badRange)]
    })
    assertTest(badReport.summary.failureCount > 0, `非法、非严格子集或放宽例外 "${badRange}" 必须被拒绝`)
  }

  const dupExReport = evaluateEngines({
    rootDir: exDir,
    expectedCoreRange: core,
    exceptions: [
      mkEx('eslint-config-taro', stricterRange),
      mkEx('eslint-config-taro', '^20.19.0 || >=22.14.0')
    ]
  })
  assertTest(dupExReport.failures.some(f => f.type === 'duplicate-exception-entry'), '重复审批项必须被拒绝')

  const nestedDir = path.join(tmpDir, 'case-nested-workspace')
  buildSelfTestFixture(nestedDir, core)
  writePkg(nestedDir, 'packages/group/new/package.json', { name: '@tarojs/nested-new', version: '4.4.0' })
  assertTest(
    evaluateEngines({ rootDir: nestedDir, expectedCoreRange: core, exceptions: [] })
      .failures.some(f => f.type === 'missing-engines-node' && f.name === '@tarojs/nested-new'),
    '嵌套 workspace 新包必须被扫描并报缺失 engines.node'
  )

  const rollbackDir = path.join(tmpDir, 'case-rollback')
  buildSelfTestFixture(rollbackDir, '>= 18')
  assertTest(
    evaluateEngines({ rootDir: rollbackDir, expectedCoreRange: null, exceptions: [] })
      .failures.some(f => f.type === 'core-range-regression'),
    '整体回退为 >= 18 必须被拦截'
  )
}

function runSelfTest () {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-engines-selftest-'))
  try {
    const core = DEFAULT_CORE_RANGE
    runStructureSelfTests(tmpDir, core)
    runSemverAndWorkspaceSelfTests(tmpDir, core)
    console.log('✅ D02 全量反例自测全部通过（含应发布包转私有、Binding 包名校验、官方 semver 严格子集、嵌套 workspace 与回退防护）。')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

function main () {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.selfTest) {
    runSelfTest()
    return
  }

  const exceptions = loadExceptions(opts.exceptionsFile)
  const expectedPackageEntries = loadExpectedPackages(opts.expectedPackagesFile)
  const report = evaluateEngines({
    rootDir: opts.rootDir,
    expectedCoreRange: opts.expected,
    exceptions,
    expectedPackageEntries
  })

  if (opts.jsonOut) {
    fs.mkdirSync(path.dirname(opts.jsonOut), { recursive: true })
    fs.writeFileSync(opts.jsonOut, JSON.stringify(report, null, 2) + '\n', 'utf-8')
    console.log(`已写入报告: ${opts.jsonOut}`)
  }

  if (opts.mode === 'inventory') {
    printInventory(report)
    process.exit(0)
  }

  const ok = printCheckResult(report)
  process.exit(ok ? 0 : 1)
}

if (require.main === module) {
  main()
}

module.exports = {
  DEFAULT_CORE_RANGE,
  APPROVED_EXCEPTIONS,
  DOCUMENTED_EXCLUSIONS,
  loadSemver,
  validateRangeWithSemver,
  isStrictSubsetWithSemver,
  discoverPackages,
  evaluateEngines
}
