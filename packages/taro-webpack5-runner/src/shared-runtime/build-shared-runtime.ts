import * as crypto from 'node:crypto'
import * as os from 'node:os'
import * as path from 'node:path'

import { fs, REG_SCRIPTS } from '@tarojs/helper'
import { parse } from 'acorn'
import { simple } from 'acorn-walk'
import webpack from 'webpack'
import Chain from 'webpack-chain'

import { assertSharedRuntimeRootAvailable, getSharedRuntimeGlobalObject, RUNTIME_GLOBAL_VERSION, SHARED_ASYNC_PROVIDER_NAME, SHARED_ASYNC_ROOT, SHARED_GLOBAL_ASYNC, SHARED_SYNC_CORE_NAME, SYNC_CORE_REGISTERED_RUNTIMES } from './constants'
import { ASYNC_REACT_MEMBERS, planSyncCoreRuntimes, SHARED_EXTERNAL_ALIASES, SYNC_REACT_MEMBERS } from './externals'

import type { MiniCombination } from '../webpack/MiniCombination'

const buildQueueByOutputDir = new Map<string, Promise<void>>()

/**
 * 主构建成功后，额外跑独立 webpack 子构建产出共享运行时（split 模式）：
 *   - sync-core（taro-shared-sync.js）：随业务包，emit 到 outputDir 根，同步 require。
 *   - async-provider：放异步子包 shared-async-v1/，全局共享一份。
 *
 * 按 outputDir 串行排队，避免 watch 模式下并发重编译时较早启动的子构建回写覆盖较新产物。
 */
export function buildSharedRuntime (combination: MiniCombination, businessAssetNames?: Iterable<string>): Promise<void> {
  const key = path.resolve(combination.outputDir)
  const businessAssets = new Set(Array.from(businessAssetNames || [], name => name.replace(/\\/g, '/')))
  const previous = buildQueueByOutputDir.get(key) || Promise.resolve()
  const current = previous
    .catch(() => {})
    .then(() => runBuildSharedRuntime(combination, businessAssets))

  buildQueueByOutputDir.set(key, current)
  current.finally(() => {
    if (buildQueueByOutputDir.get(key) === current) {
      buildQueueByOutputDir.delete(key)
    }
  }).catch(() => {})

  return current
}

const SHARED_ASYNC_PLACEHOLDER_PAGE = 'placeholder'
// 在 onLoad 内保留静态 require('./index.js')，建立 app.json -> placeholder.js -> index.js -> async-provider.js 依赖边，
// 防止微信开启 ignoreUploadUnusedFiles/ignoreDevUnusedFiles 时误删异步核；占位页不会被导航，使用 ES5 兼容低版本且不会提前执行。
const SHARED_ASYNC_PLACEHOLDER_JS = "Page({ onLoad: function () { require('./index.js') } })\n"
const SHARED_ASYNC_PLACEHOLDER_TEMPL = '<view/>\n'
const SHARED_ASYNC_PLACEHOLDER_CONFIG = '{}\n'
const LEGACY_SHARED_ASYNC_INDEX_TEMPL = '<view/>\n'
const LEGACY_SHARED_ASYNC_INDEX_CONFIG = '{"usingComponents":{}}\n'

function normalizeSubPackageRoot (root: unknown): string {
  return typeof root === 'string'
    ? root.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+/g, '/').replace(/\/$/, '')
    : ''
}

function findBusinessAssetInAsyncRoot (businessAssets: ReadonlySet<string>): string | undefined {
  return Array.from(businessAssets).find(asset => path.posix.normalize(asset).startsWith(`${SHARED_ASYNC_ROOT}/`))
}

function isLegacyGeneratedAsyncSubPackageDeclaration (sub: { root?: string, pages?: string[], independent?: boolean }): boolean {
  return Object.keys(sub).length === 3 &&
    normalizeSubPackageRoot(sub.root) === SHARED_ASYNC_ROOT && sub.independent === false &&
    sub.pages?.length === 1 && sub.pages[0] === 'index'
}

function isGeneratedAsyncSubPackageDeclaration (sub: { root?: string, pages?: string[], independent?: boolean }, includeLegacy = false): boolean {
  if (includeLegacy && isLegacyGeneratedAsyncSubPackageDeclaration(sub)) return true
  return Object.keys(sub).length === 3 &&
    normalizeSubPackageRoot(sub.root) === SHARED_ASYNC_ROOT && sub.independent === false &&
    sub.pages?.length === 1 && sub.pages[0] === SHARED_ASYNC_PLACEHOLDER_PAGE
}

function hasConfirmedLegacyIndexFiles (asyncDir: string, providerEntry: string, templExt: string, configExt: string): boolean {
  const entryPath = path.join(asyncDir, 'index.js')
  const templPath = path.join(asyncDir, `index${templExt}`)
  const configPath = path.join(asyncDir, `index${configExt}`)
  return fs.existsSync(entryPath) && fs.readFileSync(entryPath, 'utf8') === providerEntry &&
    fs.existsSync(templPath) && fs.readFileSync(templPath, 'utf8') === LEGACY_SHARED_ASYNC_INDEX_TEMPL &&
    fs.existsSync(configPath) && fs.readFileSync(configPath, 'utf8') === LEGACY_SHARED_ASYNC_INDEX_CONFIG
}

function assertAsyncProviderTargetAvailable (
  outputDir: string,
  providerEntry: string,
  configExt: string,
  templExt: string,
  sourceAppConfig: any,
  diskAppConfig: any,
  businessAssets: ReadonlySet<string>
) {
  if (sourceAppConfig) assertSharedRuntimeRootAvailable(sourceAppConfig)
  const asyncDir = path.join(outputDir, SHARED_ASYNC_ROOT)
  const expectedFiles: [string, string][] = [
    ['index.js', providerEntry],
    [`${SHARED_ASYNC_PLACEHOLDER_PAGE}.js`, SHARED_ASYNC_PLACEHOLDER_JS],
    [`${SHARED_ASYNC_PLACEHOLDER_PAGE}${templExt}`, SHARED_ASYNC_PLACEHOLDER_TEMPL],
    [`${SHARED_ASYNC_PLACEHOLDER_PAGE}${configExt}`, SHARED_ASYNC_PLACEHOLDER_CONFIG],
  ]
  // 直接调用子构建时也保护已有业务产物；正常 watch 重建允许自己的占位入口与占位页。
  for (const [filename, expectedContent] of expectedFiles) {
    const filePath = path.join(asyncDir, filename)
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') !== expectedContent) {
      throw new Error(`[taro-shared] 共享运行时保留目录 "${SHARED_ASYNC_ROOT}" 已有业务 ${filename}，请修改分包 root。`)
    }
  }
  // 仅迁移能确认由旧版生成器产出的同名模板/配置；归属不明时中止构建并提示清理。
  const legacyIndexFiles: [string, string][] = [
    [`index${templExt}`, LEGACY_SHARED_ASYNC_INDEX_TEMPL],
    [`index${configExt}`, LEGACY_SHARED_ASYNC_INDEX_CONFIG],
  ]
  for (const [filename, legacyContent] of legacyIndexFiles) {
    const filePath = path.join(asyncDir, filename)
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') !== legacyContent) {
      throw new Error(`[taro-shared] 共享运行时保留目录 "${SHARED_ASYNC_ROOT}" 已有无法确认归属的 ${filename}，请先清理后再构建。`)
    }
  }
  const existingEntry = path.join(asyncDir, 'index.js')
  const canMigrateLegacy = hasConfirmedLegacyIndexFiles(asyncDir, providerEntry, templExt, configExt)
  if (diskAppConfig) {
    let canReuseGeneratedDeclaration = fs.existsSync(existingEntry)
    const keepBusinessDeclaration = (sub: { root: string, pages?: string[], independent?: boolean }) => {
      // 只豁免一个与框架生成配置完全一致的声明（含可确认归属的旧版 index 声明），其余业务路径仍需检查。
      if (canReuseGeneratedDeclaration && isGeneratedAsyncSubPackageDeclaration(sub, canMigrateLegacy)) {
        canReuseGeneratedDeclaration = false
        return false
      }
      return true
    }
    assertSharedRuntimeRootAvailable({
      ...diskAppConfig,
      subPackages: diskAppConfig.subPackages?.filter(keepBusinessDeclaration),
      subpackages: diskAppConfig.subpackages?.filter(keepBusinessDeclaration),
    })
  }
  // 仅检查本轮业务产物，允许 watch 重建更新磁盘上的旧框架产物。
  const asyncConflict = findBusinessAssetInAsyncRoot(businessAssets)
  if (asyncConflict) {
    throw new Error(`[taro-shared] 业务产物 "${asyncConflict}" 占用了共享运行时保留目录 "${SHARED_ASYNC_ROOT}"。`)
  }
}

const ASYNC_PROVIDER_GENERATED_BY = 'taro-shared-runtime'
const ASYNC_PROVIDER_OWNER_FILE = '.taro-shared-runtime-owner.json'

function computeProjectOwnerId (appPath: string, outputDir: string): string {
  return crypto
    .createHash('sha256')
    .update(`${path.resolve(appPath)}\0${path.resolve(outputDir)}`)
    .digest('hex')
    .slice(0, 16)
}

function writeAsyncProviderOwnerMarker (outputDir: string, projectId: string) {
  const markerPath = path.join(outputDir, ASYNC_PROVIDER_OWNER_FILE)
  const marker = {
    generatedBy: ASYNC_PROVIDER_GENERATED_BY,
    projectId,
    runtimeProtocolVersion: RUNTIME_GLOBAL_VERSION,
  }
  fs.writeFileSync(markerPath, JSON.stringify(marker, null, 2) + '\n')
}

function hasMatchingOwnerMarker (outputDir: string, projectId: string): boolean {
  const markerPath = path.join(outputDir, ASYNC_PROVIDER_OWNER_FILE)
  if (!fs.existsSync(markerPath)) return false
  try {
    const marker = fs.readJSONSync(markerPath)
    return marker?.generatedBy === ASYNC_PROVIDER_GENERATED_BY && marker?.projectId === projectId
  } catch {
    return false
  }
}

function hashFileContent (filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function readOwnedAsyncManifest (asyncDir: string, projectId: string): Record<string, any> | null {
  const manifestPath = path.join(asyncDir, 'runtime-manifest.json')
  if (!fs.existsSync(manifestPath)) return null
  try {
    const manifest = fs.readJSONSync(manifestPath)
    if (manifest?.generatedBy === ASYNC_PROVIDER_GENERATED_BY && manifest?.ownerId === projectId) {
      return manifest
    }
    return null
  } catch {
    return null
  }
}

function hasGeneratedAsyncSubPackageDeclaration (outputDir: string, configExt: string): boolean {
  const appConfigPath = path.join(outputDir, `app${configExt}`)
  if (!fs.existsSync(appConfigPath)) return false
  try {
    const appConfig = fs.readJSONSync(appConfigPath)
    for (const key of ['subPackages', 'subpackages'] as const) {
      if (Array.isArray(appConfig[key]) && appConfig[key].some((sub: any) => isGeneratedAsyncSubPackageDeclaration(sub))) {
        return true
      }
    }
    if (appConfig.preloadRule && typeof appConfig.preloadRule === 'object') {
      for (const rule of Object.values<any>(appConfig.preloadRule)) {
        if (Array.isArray(rule?.packages) && rule.packages.some((pkg: unknown) => normalizeSubPackageRoot(pkg) === SHARED_ASYNC_ROOT)) {
          return true
        }
      }
    }
  } catch {
    return false
  }
  return false
}

function cleanupGeneratedAsyncSubPackageConfig (
  outputDir: string,
  configExt: string,
  includeLegacyDeclaration: boolean,
  keepPlaceholder: boolean
): Set<string> {
  const retainedPages = new Set<string>()
  const appConfigPath = path.join(outputDir, `app${configExt}`)
  if (!fs.existsSync(appConfigPath)) return retainedPages
  const appConfig = fs.readJSONSync(appConfigPath)
  let changed = false
  let hasRemainingAsyncRoot = false
  for (const key of ['subPackages', 'subpackages'] as const) {
    if (!Array.isArray(appConfig[key])) continue
    const filtered = appConfig[key].filter((sub: any) => {
      if (isLegacyGeneratedAsyncSubPackageDeclaration(sub)) return !includeLegacyDeclaration
      return keepPlaceholder || !isGeneratedAsyncSubPackageDeclaration(sub)
    })
    if (filtered.length !== appConfig[key].length) {
      changed = true
      if (filtered.length > 0) appConfig[key] = filtered
      else delete appConfig[key]
    }
    for (const sub of filtered) {
      if (normalizeSubPackageRoot(sub?.root) !== SHARED_ASYNC_ROOT) continue
      hasRemainingAsyncRoot = true
      for (const page of sub.pages || []) retainedPages.add(page)
    }
  }
  // 仍有未确认归属或宿主接管的 shared-async-v1 声明时，保留对应 preloadRule。
  if (!hasRemainingAsyncRoot && appConfig.preloadRule && typeof appConfig.preloadRule === 'object') {
    for (const [page, rule] of Object.entries<any>(appConfig.preloadRule)) {
      if (!Array.isArray(rule?.packages)) continue
      const isSharedAsyncPackage = (pkg: unknown) => normalizeSubPackageRoot(pkg) === SHARED_ASYNC_ROOT
      if (!rule.packages.some(isSharedAsyncPackage)) continue
      const remaining = rule.packages.filter((pkg: unknown) => !isSharedAsyncPackage(pkg))
      changed = true
      if (remaining.length > 0) rule.packages = remaining
      else delete appConfig.preloadRule[page]
    }
    if (Object.keys(appConfig.preloadRule).length === 0) delete appConfig.preloadRule
  }
  if (changed) fs.writeJSONSync(appConfigPath, appConfig, { spaces: 2 })
  return retainedPages
}

function collectProviderFiles (asyncDir: string, names: string[]) {
  const files: string[] = []
  const directories: string[] = []
  // 仅进入本次清单涉及的子目录，清理路径始终取自磁盘目录项，不跟随软链。
  function visit (prefix: string) {
    for (const entry of fs.readdirSync(path.join(asyncDir, prefix), { withFileTypes: true })) {
      const name = prefix + entry.name
      if (entry.isDirectory() && names.some(file => file.startsWith(name + '/'))) {
        visit(name + '/')
        directories.push(name)
      } else {
        files.push(name)
      }
    }
  }
  visit('')
  return { files, directories }
}

// 只沿普通目录、普通文件读取分包内的静态依赖，不跟随宿主软链。
function isLocalScript (asyncDir: string, file: string): boolean {
  const segments = file.split('/')
  let current = asyncDir
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || /[:\\]/.test(segment)) return false
    current = path.join(current, segment)
    if (!fs.existsSync(current) || fs.lstatSync(current).isSymbolicLink()) return false
  }
  return fs.lstatSync(current).isFile()
}

type ResolveAsyncRequestOptions = {
  baseRoot?: string
  allowBareRelative?: boolean
}

function resolveAsyncSubPackageRequest (
  fromFile: string,
  rawRequest: string,
  options: ResolveAsyncRequestOptions = {}
): string | null {
  const normalizedFromFile = fromFile.replace(/\\/g, '/')
  const normalizedRequest = rawRequest.replace(/\\/g, '/')
  const baseRoot = options.baseRoot ?? SHARED_ASYNC_ROOT
  let normalized: string
  if (normalizedRequest.startsWith('/')) {
    normalized = path.posix.normalize(normalizedRequest.slice(1))
  } else if (normalizedRequest.startsWith(`${SHARED_ASYNC_ROOT}/`)) {
    normalized = path.posix.normalize(normalizedRequest)
  } else if (/^\.\.?\//.test(normalizedRequest) || options.allowBareRelative) {
    normalized = path.posix.normalize(path.posix.join(baseRoot, path.posix.dirname(normalizedFromFile), normalizedRequest))
  } else {
    return null
  }
  const prefix = `${SHARED_ASYNC_ROOT}/`
  if (!normalized.startsWith(prefix)) return null
  return normalized.slice(prefix.length)
}

function getStaticStringLiteral (node: any): string | null {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0]?.value?.cooked ?? null
  }
  return null
}

function isRequireCall (node: any): boolean {
  const callee = node?.callee
  if (callee?.type === 'Identifier' && callee.name === 'require') return true
  if (callee?.type !== 'MemberExpression' || callee.object?.type !== 'Identifier' || callee.object.name !== 'require') return false
  if (!callee.computed && callee.property?.type === 'Identifier') {
    return callee.property.name === 'async' || callee.property.name === 'resolve'
  }
  if (callee.computed && callee.property?.type === 'Literal') {
    return callee.property.value === 'async' || callee.property.value === 'resolve'
  }
  return false
}

function getRetainedScriptTarget (request: string, configExt: string, templExt: string): string {
  if (request.endsWith('.js') || request.endsWith(configExt) || request.endsWith(templExt)) return request
  return `${request}.js`
}

function walkScriptDependencies (
  source: string,
  onDependency: (request: string, uncertain: boolean) => void
) {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  const visitSource = (node: any) => {
    const value = getStaticStringLiteral(node)
    if (value == null) onDependency('', true)
    else onDependency(value, false)
  }
  simple(ast, {
    CallExpression (node) {
      if (!isRequireCall(node) || node.arguments.length === 0) return
      visitSource(node.arguments[0])
    },
    ImportExpression (node) {
      visitSource(node.source)
    },
    ImportDeclaration (node) {
      visitSource(node.source)
    },
    ExportNamedDeclaration (node) {
      if (node.source) visitSource(node.source)
    },
    ExportAllDeclaration (node) {
      visitSource(node.source)
    },
  })
}

function collectUsingComponentFiles (
  fromFile: string,
  usingComponents: unknown,
  retainedFiles: Set<string>,
  configExt: string,
  templExt: string,
  baseRoot = SHARED_ASYNC_ROOT
) {
  if (!usingComponents || typeof usingComponents !== 'object') return
  for (const rawTarget of Object.values(usingComponents as Record<string, unknown>)) {
    if (typeof rawTarget !== 'string' || !rawTarget) continue
    const target = rawTarget.replace(/\\/g, '/')
    if (target.startsWith('plugin://')) continue
    const resolved = resolveAsyncSubPackageRequest(fromFile, target, { baseRoot, allowBareRelative: true })
    if (!resolved) continue
    const base = resolved.replace(/\.js$/, '')
    for (const ext of ['.js', templExt, configExt]) retainedFiles.add(base + ext)
  }
}

function resolveOutputComponentRequest (fromFile: string, rawRequest: string): string | null {
  const normalizedFromFile = fromFile.replace(/\\/g, '/')
  const normalizedRequest = rawRequest.replace(/\\/g, '/')
  if (!normalizedRequest || normalizedRequest.includes('://')) return null
  let normalized: string
  if (normalizedRequest.startsWith('/')) {
    normalized = path.posix.normalize(normalizedRequest.slice(1))
  } else if (normalizedRequest.startsWith(`${SHARED_ASYNC_ROOT}/`)) {
    normalized = path.posix.normalize(normalizedRequest)
  } else if (/^\.\.?\//.test(normalizedRequest) || !normalizedRequest.startsWith('@')) {
    // usingComponents 允许裸相对路径；未命中本地文件的包路径会在后续 isLocalScript 检查中被跳过。
    normalized = path.posix.normalize(path.posix.join(path.posix.dirname(normalizedFromFile), normalizedRequest))
  } else {
    return null
  }
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) return null
  return normalized
}

function resolveOutputScriptRequest (fromFile: string, rawRequest: string): string | null {
  const normalizedFromFile = fromFile.replace(/\\/g, '/')
  const normalizedRequest = rawRequest.replace(/\\/g, '/')
  if (!normalizedRequest || normalizedRequest.includes('://')) return null
  let normalized: string
  if (normalizedRequest.startsWith('/')) {
    normalized = path.posix.normalize(normalizedRequest.slice(1))
  } else if (normalizedRequest.startsWith(`${SHARED_ASYNC_ROOT}/`)) {
    normalized = path.posix.normalize(normalizedRequest)
  } else if (/^\.\.?\//.test(normalizedRequest)) {
    normalized = path.posix.normalize(path.posix.join(path.posix.dirname(normalizedFromFile), normalizedRequest))
  } else {
    return null
  }
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) return null
  return normalized
}

function collectHostDependencies (
  outputDir: string,
  appConfig: any,
  configExt: string,
  templExt: string,
  retainedFiles: Set<string>
): boolean {
  if (!appConfig || typeof appConfig !== 'object') return true
  const pending = new Set<string>()
  const visited = new Set<string>()

  const enqueueHostFile = (request: string) => {
    if (!request) return
    const normalized = request.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+/g, '/')
    if (!normalized || normalized === SHARED_ASYNC_ROOT || normalized.startsWith(`${SHARED_ASYNC_ROOT}/`)) return
    pending.add(normalized)
  }

  const enqueuePageFiles = (pagePath: unknown) => {
    if (typeof pagePath !== 'string' || !pagePath) return
    const normalized = pagePath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+/g, '/')
    if (!normalized || normalized === SHARED_ASYNC_ROOT || normalized.startsWith(`${SHARED_ASYNC_ROOT}/`)) return
    if (/\.(?:js|mjs|cjs)$/.test(normalized) || normalized.endsWith(configExt)) {
      enqueueHostFile(normalized)
      return
    }
    enqueueHostFile(`${normalized}${configExt}`)
    enqueueHostFile(`${normalized}.js`)
  }

  const enqueueComponentFiles = (base: string) => {
    if (/\.(?:js|mjs|cjs)$/.test(base) || base.endsWith(configExt)) {
      enqueueHostFile(base)
      return
    }
    enqueueHostFile(`${base}${configExt}`)
    enqueueHostFile(`${base}.js`)
  }

  const enqueueScriptTarget = (resolved: string) => {
    if (/\.(?:js|mjs|cjs)$/.test(resolved) || resolved.endsWith(configExt) || resolved.endsWith(templExt)) {
      enqueueHostFile(resolved)
      return
    }
    enqueueHostFile(`${resolved}.js`)
    enqueueHostFile(`${resolved}/index.js`)
  }

  const addTarget = (fromFile: string, rawTarget: unknown) => {
    if (typeof rawTarget !== 'string' || !rawTarget) return
    const resolved = resolveOutputComponentRequest(fromFile, rawTarget)
    if (!resolved) return
    const base = resolved.replace(/\.js$/, '')
    if (base.startsWith(`${SHARED_ASYNC_ROOT}/`)) {
      const relative = base.slice(SHARED_ASYNC_ROOT.length + 1)
      for (const ext of ['.js', templExt, configExt]) retainedFiles.add(relative + ext)
      return
    }
    enqueueComponentFiles(base)
  }

  const collectUsingComponents = (fromFile: string, usingComponents: unknown) => {
    if (!usingComponents || typeof usingComponents !== 'object') return
    for (const rawTarget of Object.values(usingComponents as Record<string, unknown>)) {
      addTarget(fromFile, rawTarget)
    }
  }

  collectUsingComponents('app.json', appConfig.usingComponents)
  for (const page of appConfig.pages || []) enqueuePageFiles(page)
  for (const component of appConfig.components || []) enqueuePageFiles(component)
  for (const sub of appConfig.subPackages || appConfig.subpackages || []) {
    if (normalizeSubPackageRoot(sub?.root) === SHARED_ASYNC_ROOT) continue
    const root = typeof sub?.root === 'string' ? sub.root.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : ''
    for (const page of sub?.pages || []) {
      if (typeof page !== 'string' || !page) continue
      enqueuePageFiles([root, page].filter(Boolean).join('/'))
    }
  }

  while (pending.size > 0) {
    const file = pending.values().next().value as string
    pending.delete(file)
    if (visited.has(file)) continue
    visited.add(file)
    if (!isLocalScript(outputDir, file)) continue
    if (file.endsWith(configExt)) {
      let configJson: any
      try {
        configJson = fs.readJSONSync(path.join(outputDir, file))
      } catch (error) {
        console.warn(`[taro-shared] 无法确认宿主页面/组件 ${file} 的 usingComponents，已跳过清理。`, error)
        return false
      }
      collectUsingComponents(file, configJson?.usingComponents)
      continue
    }
    if (!/\.(?:js|mjs|cjs)$/.test(file)) continue
    let hasUncertainDependency = false
    try {
      walkScriptDependencies(fs.readFileSync(path.join(outputDir, file), 'utf8'), (rawRequest, uncertain) => {
        if (uncertain) {
          hasUncertainDependency = true
          return
        }
        const resolved = resolveOutputScriptRequest(file, rawRequest)
        if (!resolved) return
        const base = resolved.replace(/\.js$/, '')
        if (base === SHARED_ASYNC_ROOT || base.startsWith(`${SHARED_ASYNC_ROOT}/`)) {
          const relative = base.slice(SHARED_ASYNC_ROOT.length + 1)
          if (relative) retainedFiles.add(getRetainedScriptTarget(relative, configExt, templExt))
          return
        }
        enqueueScriptTarget(resolved)
      })
    } catch (error) {
      console.warn(`[taro-shared] 无法确认宿主脚本 ${file} 的依赖，已跳过清理。`, error)
      return false
    }
    if (hasUncertainDependency) {
      console.warn(`[taro-shared] 无法确认宿主脚本 ${file} 的完整依赖，已跳过清理以避免误删。`)
      return false
    }
  }
  return true
}

function collectRetainedScripts (
  asyncDir: string,
  retainedFiles: Set<string>,
  configExt: string,
  templExt: string
): boolean {
  let hasUncertainDependency = false
  // Set 迭代会访问新增项并自动去重。宿主改过的脚本和配置也要继续扫描，不参与归属判定。
  for (const file of retainedFiles) {
    if (file.endsWith(configExt)) {
      if (!isLocalScript(asyncDir, file)) continue
      let configJson: any
      try {
        configJson = fs.readJSONSync(path.join(asyncDir, file))
      } catch (error) {
        console.warn(`[taro-shared] 无法确认 ${file} 的依赖，已跳过清理。`, error)
        return false
      }
      collectUsingComponentFiles(file, configJson?.usingComponents, retainedFiles, configExt, templExt)
      continue
    }
    if (!file.endsWith('.js') || !isLocalScript(asyncDir, file)) continue
    try {
      walkScriptDependencies(fs.readFileSync(path.join(asyncDir, file), 'utf8'), (rawRequest, uncertain) => {
        if (uncertain) {
          hasUncertainDependency = true
          return
        }
        const request = resolveAsyncSubPackageRequest(file, rawRequest)
        if (!request) return
        retainedFiles.add(getRetainedScriptTarget(request, configExt, templExt))
      })
    } catch (error) {
      console.warn(`[taro-shared] 无法确认 ${file} 的依赖，已跳过清理。`, error)
      return false
    }
  }
  if (hasUncertainDependency) {
    console.warn(`[taro-shared] 无法确认 ${SHARED_ASYNC_ROOT}/ 保留脚本的完整依赖，已跳过清理以避免误删。`)
    return false
  }
  return true
}

/**
 * 关闭异步核产出时，仅当当前项目拥有 dist/.taro-shared-runtime-owner.json 归属标记才清理：
 * - 目录存在且 manifest.ownerId 匹配时，仅删除可确认归属的文件和注册，保留宿主接管的页面；
 * - 目录已缺失但存在当前项目归属标记时，仍清理 dist/app.json 中残留声明并移除归属标记；
 * - 无归属标记（宿主手动放置、外部复制或旧版本无标记产物）时绝不删除目录也不改写 app.json，
 *   但检测到残留目录或声明时输出明确告警提示 clean build，避免静默保留。
 */
function cleanupGeneratedAsyncProvider (
  appPath: string,
  outputDir: string,
  providerEntry: string,
  configExt: string,
  templExt: string,
  businessAssets: ReadonlySet<string>
) {
  const projectId = computeProjectOwnerId(appPath, outputDir)
  const asyncDir = path.join(outputDir, SHARED_ASYNC_ROOT)
  const asyncDirExists = fs.existsSync(asyncDir)
  if (asyncDirExists && !fs.lstatSync(asyncDir).isDirectory()) {
    console.warn(`[taro-shared] ${SHARED_ASYNC_ROOT}/ 不是当前项目的普通目录，跳过清理。`)
    return
  }
  const markerPath = path.join(outputDir, ASYNC_PROVIDER_OWNER_FILE)
  const ownsOutputDir = hasMatchingOwnerMarker(outputDir, projectId)

  if (!ownsOutputDir) {
    if (asyncDirExists || hasGeneratedAsyncSubPackageDeclaration(outputDir, configExt)) {
      console.warn(`[taro-shared] 检测到 ${SHARED_ASYNC_ROOT} 目录或 app${configExt} 声明缺少当前项目的归属标记，未自动清理（如为旧版本或历史构建残留，请执行 clean build 清理 dist/）。`)
    }
    return
  }

  let canCleanLegacyDeclaration = false
  let directories: string[] = []
  const ownedFilesToRemove: string[] = []
  const unknownEntries: string[] = []

  if (asyncDirExists) {
    const asyncConflict = findBusinessAssetInAsyncRoot(businessAssets)
    if (asyncConflict) {
      throw new Error(`[taro-shared] 业务产物 "${asyncConflict}" 占用了共享运行时保留目录 "${SHARED_ASYNC_ROOT}"，已中止清理以避免误删。`)
    }
    const manifest = readOwnedAsyncManifest(asyncDir, projectId)
    if (!manifest) {
      console.warn(`[taro-shared] 检测到 ${SHARED_ASYNC_ROOT}/ 非当前项目生成的异步核，已跳过清理以避免误删外部/宿主产物。`)
      return
    }
    canCleanLegacyDeclaration = hasConfirmedLegacyIndexFiles(asyncDir, providerEntry, templExt, configExt)
    const generatedFiles = manifest.generatedFiles && typeof manifest.generatedFiles === 'object'
      ? manifest.generatedFiles as Record<string, unknown>
      : {}
    const expectedContents = new Map<string, string>([
      ['index.js', providerEntry],
      [`index${templExt}`, LEGACY_SHARED_ASYNC_INDEX_TEMPL],
      [`index${configExt}`, LEGACY_SHARED_ASYNC_INDEX_CONFIG],
      [`${SHARED_ASYNC_PLACEHOLDER_PAGE}.js`, SHARED_ASYNC_PLACEHOLDER_JS],
      [`${SHARED_ASYNC_PLACEHOLDER_PAGE}${templExt}`, SHARED_ASYNC_PLACEHOLDER_TEMPL],
      [`${SHARED_ASYNC_PLACEHOLDER_PAGE}${configExt}`, SHARED_ASYNC_PLACEHOLDER_CONFIG],
    ])
    const inventory = collectProviderFiles(asyncDir, Object.keys(generatedFiles))
    directories = inventory.directories
    for (const entry of inventory.files) {
      const entryPath = path.join(asyncDir, entry)
      if (entry === 'runtime-manifest.json' && fs.lstatSync(entryPath).isFile()) {
        continue
      }
      const isRegularFile = fs.lstatSync(entryPath).isFile()
      const hasMatchingDynamicHash = isRegularFile &&
        !expectedContents.has(entry) &&
        Object.prototype.hasOwnProperty.call(generatedFiles, entry) &&
        typeof generatedFiles[entry] === 'string' &&
        hashFileContent(entryPath) === generatedFiles[entry]
      const hasMatchingStaticContent = isRegularFile &&
        expectedContents.has(entry) &&
        fs.readFileSync(entryPath, 'utf8') === expectedContents.get(entry)
      if (hasMatchingDynamicHash || hasMatchingStaticContent) {
        ownedFilesToRemove.push(entry)
      } else {
        unknownEntries.push(entry)
      }
    }
  }

  // 宿主可能只改了入口脚本，已保留注册的页面仍需要同名模板和配置。
  const extensions = ['.js', templExt, configExt]
  const keepPlaceholder = extensions.some(ext => unknownEntries.includes(SHARED_ASYNC_PLACEHOLDER_PAGE + ext))
  const retainedPages = cleanupGeneratedAsyncSubPackageConfig(outputDir, configExt, canCleanLegacyDeclaration, keepPlaceholder)
  const retainedFiles = new Set<string>()
  for (const page of retainedPages) {
    for (const ext of extensions) retainedFiles.add(page + ext)
  }
  let rootAppConfig: any
  const appConfigPath = path.join(outputDir, `app${configExt}`)
  if (fs.existsSync(appConfigPath)) {
    try {
      rootAppConfig = fs.readJSONSync(appConfigPath)
    } catch (error) {
      console.warn(`[taro-shared] 无法确认 app${configExt} 的全局组件依赖，已跳过清理。`, error)
      return
    }
  }
  if (!collectHostDependencies(outputDir, rootAppConfig, configExt, templExt, retainedFiles)) return
  if (!collectRetainedScripts(asyncDir, retainedFiles, configExt, templExt)) return
  for (const name of ownedFilesToRemove) {
    if (retainedFiles.has(name)) unknownEntries.push(name)
    else fs.unlinkSync(path.join(asyncDir, name))
  }
  for (const name of directories) {
    const directory = path.join(asyncDir, name)
    if (!fs.readdirSync(directory).length) fs.rmdirSync(directory)
  }
  if (asyncDirExists && unknownEntries.length > 0) {
    console.warn(`[taro-shared] 检测到 ${SHARED_ASYNC_ROOT}/ 存在非框架生成文件（${unknownEntries.join('、')}），已保留并跳过删除目录。`)
    return
  }
  if (asyncDirExists) {
    fs.unlinkSync(path.join(asyncDir, 'runtime-manifest.json'))
    fs.rmdirSync(asyncDir)
  }
  fs.removeSync(markerPath)
}

async function runBuildSharedRuntime (combination: MiniCombination, businessAssets: ReadonlySet<string>): Promise<void> {
  const { appPath, outputDir } = combination
  const config = combination.config
  const emitAsyncProvider = shouldEmitAsyncProvider(config)
  const providerEntry = `require('./${SHARED_ASYNC_PROVIDER_NAME}.js');\n`
  const fileType = config.fileType || { templ: '.wxml', config: '.json' }
  const configExt = fileType.config || '.json'
  const templExt = fileType.templ || '.wxml'
  const appConfigPath = path.join(outputDir, `app${configExt}`)
  const sourceAppConfig = combination.miniPlugin?.appConfig
  const checkHost = emitAsyncProvider && combination.isBuildNativeComp
  const diskAppConfig = (!sourceAppConfig || checkHost) && fs.existsSync(appConfigPath) ? fs.readJSONSync(appConfigPath) : undefined
  const migrateLegacyDeclaration = emitAsyncProvider
    ? hasConfirmedLegacyIndexFiles(path.join(outputDir, SHARED_ASYNC_ROOT), providerEntry, templExt, configExt)
    : false
  if (emitAsyncProvider) {
    assertAsyncProviderTargetAvailable(outputDir, providerEntry, configExt, templExt, sourceAppConfig, diskAppConfig, businessAssets)
  }
  const mainPackageRoots = combination.subPackageIndiePlugin?.getAllMainPackageRoots?.() || []
  const appConfig = sourceAppConfig || diskAppConfig || {}
  const pagePaths: string[] = [
    ...(appConfig.pages || []), ...(appConfig.components || []),
    ...(appConfig.subPackages || appConfig.subpackages || []).flatMap(sub =>
      (sub.pages || []).map(page => `${sub.root}/${page}`)),
  ]
  const declaredScripts = new Set(pagePaths.map(name => `${name.replace(/\\/g, '/').replace(/^\.\//, '')}.js`))
  for (const root of ['', ...mainPackageRoots]) {
    const target = path.posix.join(root.replace(/\\/g, '/'), `${SHARED_SYNC_CORE_NAME}.js`)
    // 只看本轮业务产物/声明，不把磁盘上上一轮的框架同步核当作冲突。
    if (businessAssets.has(target) || declaredScripts.has(target)) {
      throw new Error(`[taro-shared] 同步核目标文件 "${target}" 已被业务产物占用，请修改业务入口路径。`)
    }
  }
  const globalObject = getSharedRuntimeGlobalObject(config)
  const shimDir = path.resolve(__dirname) // dist/shared-runtime（运行时模板所在）
  const userNodeModules = path.resolve(appPath, 'node_modules')
  const projectNodeModules: string[] = []
  for (let dir = path.resolve(appPath); ;) {
    projectNodeModules.push(path.join(dir, 'node_modules'))
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }

  const asyncOnly =
    !!combination.subPackageIndiePlugin &&
    combination.subPackageIndiePlugin.getAllMainPackageRoots().length === 0
  const asyncRequest = getAsyncRequest(config, asyncOnly)

  // 共享运行时模板子构建的 DefinePlugin 常量：按 config 重建 runtime 分支常量（保 DOM 分支与主构建一致），
  // 叠加运行时模板所需的宏。
  const defineConstants = {
    // 透传接入方注入主构建的自定义 DefinePlugin 常量。异步核是独立子构建、不继承主构建
    // DefinePlugin，若不透传，兜底的 'process.env'：'({})' 会把 extraPackages runtime 依赖的
    // 编译期 define（如 process.env.SOME_RUNTIME_FLAG）吞成 undefined，致特性静默失效。
    // 放最前：核心 runtime 常量与模板宏在后覆盖，防业务 define 改写核心分支。
    ...collectUserDefineConstants(combination),
    ...buildDefineConstants(config),
    // 运行时模板（entry.sync.js / async-provider.js）引用的宏，单一来源为 constants.ts + globalObject 配置：
    // 注意：__TARO_GLOBAL_OBJECT__ 是**标识符**（不 JSON.stringify），其它是**字符串常量**（JSON.stringify）。
    __TARO_GLOBAL_OBJECT__: globalObject,
    __TARO_SHARED_GLOBAL__: JSON.stringify(SHARED_GLOBAL_ASYNC),
    __TARO_SHARED_ASYNC_REQUEST__: JSON.stringify(asyncRequest),
    __TARO_RUNTIME_VERSION__: JSON.stringify(RUNTIME_GLOBAL_VERSION),
  }

  // 接入方声明的额外共享包（CLI 不认识具体包名），按加载时机分两类：
  //   - sharedRuntimeExtraPackages: 随异步核加载，多业务包共享（不参与首屏时序的 API 定义/异步初始化）
  //   - sharedRuntimeSyncExtraPackages: 随同步核加载，每业务包各带一份（必须在首屏 window INIT
  //     广播前注册监听器/写全局状态等——异步核 .then 晚于首屏 onLoad，时机敏感副作用放这里）
  // 两者都被 shouldShareExternal 识别为共享 external，不进业务包主 bundle，仅执行时机不同。
  const extraPackages: string[] = config.sharedRuntimeExtraPackages || []
  const syncExtraPackages: string[] = config.sharedRuntimeSyncExtraPackages || []

  // 平台插件（plugin-html/plugin-inject/plugin-http/*-devtools 等）通过 platform.runtimePath 注入的
  // side-effect runtime 也是 @tarojs/*，被主构建 external 成读共享全局，但运行时核只注册固定清单，
  // 会漏掉它们 → 业务包读到 undefined → 其 hooks.tap 从未执行（如 plugin-html 的 <i> 标签映射失效，
  // 报 `Template tmpl_0_i not found`）。这里从 runtimePath 挑出漏网项，一并作为同步核额外入口打包执行，
  // 使其副作用在同步核内（与模板消费方同一 @tarojs/shared 单例）就位。对业务透明，无需手动声明。
  const { beforePlatform, afterPlatform, postRuntimes } = planSyncCoreRuntimes(config.runtimePath, extraPackages, syncExtraPackages)
  const missingRuntimes = [...beforePlatform, ...afterPlatform, ...postRuntimes]

  const hasSyncExtras = beforePlatform.length > 0 || afterPlatform.length > 0 || syncExtraPackages.length > 0 || postRuntimes.length > 0
  let providerAssets: string[] = []
  let tempEntryDir: string | null = null
  try {
    const ensureTempEntryDir = () => {
      if (!tempEntryDir) {
        tempEntryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-shared-entry-'))
      }
      return tempEntryDir
    }

    let syncCoreEntry = path.join(shimDir, 'entry.sync.js')
    if (hasSyncExtras) {
      const afterInstallList = [...afterPlatform, ...syncExtraPackages, ...postRuntimes]
      const lines: string[] = [
        'var GLOBAL_KEY = __TARO_SHARED_GLOBAL__',
        'var shared = (__TARO_GLOBAL_OBJECT__[GLOBAL_KEY] = __TARO_GLOBAL_OBJECT__[GLOBAL_KEY] || {})',
      ]
      if (beforePlatform.length > 0) {
        lines.push('shared.__syncCoreBeforePlatform = function (share) {')
        beforePlatform.forEach((pkg) => {
          lines.push(`  if (!Object.prototype.hasOwnProperty.call(shared, ${JSON.stringify(pkg)})) share(${JSON.stringify(pkg)}, require(${JSON.stringify(pkg)}))`)
        })
        lines.push('}')
      }
      if (afterInstallList.length > 0) {
        lines.push('shared.__syncCoreAfterInstall = function (share) {')
        afterInstallList.forEach((pkg) => {
          lines.push(`  if (!Object.prototype.hasOwnProperty.call(shared, ${JSON.stringify(pkg)})) share(${JSON.stringify(pkg)}, require(${JSON.stringify(pkg)}))`)
        })
        lines.push('}')
      }
      lines.push('require("taro-shared-entry:sync")')
      syncCoreEntry = path.join(ensureTempEntryDir(), 'sync-entry.js')
      fs.writeFileSync(syncCoreEntry, lines.join('\n') + '\n')
    }

    let asyncProviderEntry = path.join(shimDir, 'async-provider.js')
    if (extraPackages.length > 0) {
      const asyncLines: string[] = [
        'var provider = require("taro-shared-entry:async")',
        'provider.registerAsyncExtras(function (share) {',
      ]
      extraPackages.forEach((pkg) => {
        asyncLines.push(`  share(${JSON.stringify(pkg)}, require(${JSON.stringify(pkg)}))`)
      })
      asyncLines.push('})')
      asyncProviderEntry = path.join(ensureTempEntryDir(), 'async-entry.js')
      fs.writeFileSync(asyncProviderEntry, asyncLines.join('\n') + '\n')
    }

    // 扩展可能由后加载的同步核执行；内部桥接复用已发布核心，首次加载才 require 真身。
    // 同步扩展本身不套独立桥接模块（否则会破坏同核首次加载时的 CommonJS 循环依赖），
    // 改为通过 renderModulePackage 包装模块工厂本身实现跨包单例复用。
    const syncCoreAliases: Record<string, string> = {}
    const syncExtensionNames = new Set([...beforePlatform, ...afterPlatform, ...syncExtraPackages, ...postRuntimes])
    if (hasSyncExtras) {
      for (const name of [...SYNC_CORE_REGISTERED_RUNTIMES, ...SYNC_REACT_MEMBERS]) {
        const bridge = path.join(ensureTempEntryDir(), `core-${Object.keys(syncCoreAliases).length}.js`)
        fs.writeFileSync(bridge, [
          'var shared = (__TARO_GLOBAL_OBJECT__[__TARO_SHARED_GLOBAL__] = __TARO_GLOBAL_OBJECT__[__TARO_SHARED_GLOBAL__] || {})',
          `module.exports = Object.prototype.hasOwnProperty.call(shared, ${JSON.stringify(name)}) ? shared[${JSON.stringify(name)}] : (shared[${JSON.stringify(name)}] = require(${JSON.stringify(`taro-shared-core:${name}`)}))`,
        ].join('\n') + '\n')
        syncCoreAliases[`${name}$`] = bridge
      }
      for (const [alias, key] of Object.entries(SHARED_EXTERNAL_ALIASES)) {
        if (syncCoreAliases[`${key}$`]) syncCoreAliases[`${alias}$`] = syncCoreAliases[`${key}$`]
      }
    }

    /**
     * 子构建的 babel-loader 转译选项——复用业务项目的 babel 配置（与主构建给业务代码用的
     * 同一套 preset/targets，默认 ios 9 / android 5），保证两核与业务包语法基线一致：
     *   - cwd/root 指向用户项目（appPath）：babel 从业务项目找 babel.config.js / babel-preset-taro
     *     （node_modules 靠 resolve.modules 的 appPath 定位）。
     *   - babelrc: false + 显式 configFile 查找：两核的输入含 node_modules 里的运行时包，
     *     .babelrc 是 legacy 的**就近生效**文件——node_modules 深处或业务目录里残留的 .babelrc
     *     会意外改变两核转译行为，显式关掉，只认项目根的 babel.config.js 系列。
     *     （这是有意与主构建不同的偏离：主构建的 babel-loader 未关 babelrc，但业务源码都在
     *     项目内、离残留 .babelrc 距离可控；两核输入面更广，收紧更稳。）
     *   - 未找到 configFile 时 babel 落回 root=appPath 的默认查找（含 babel.config.json），
     *     与无 babel 配置项目的主构建行为一致，不引入新分歧。
     *   - 不开 cacheDirectory：与主构建 script rule 保持一致（主构建未开），且 babel-loader 8.2.1
     *     的缓存哈希在 Node 17+（OpenSSL 3）下有 md4 报错风险，避免给两核引入环境相关的坑。
     */
    const getBabelLoaderOptions = () => {
      const findConfigFile = (basename: string) => {
        const file = path.join(appPath, basename)
        return fs.existsSync(file) ? file : undefined
      }
      return {
        cwd: appPath,
        root: appPath,
        // .babelrc 是 legacy 就近生效文件，业务目录下残留会意外改变两核的转译行为；显式关掉。
        babelrc: false,
        // babel.config.js / .babelrc.js / .cjs 均可（与 babel 默认查找一致），找到哪个用哪个。
        configFile: findConfigFile('babel.config.js') || findConfigFile('babel.config.cjs') || findConfigFile('babel.config.mjs') || findConfigFile('.babelrc.js'),
        compact: false,
      }
    }

    /**
     * 同步核/异步核共用的 webpack-chain 骨架。
     *
     * 为什么改用 webpack-chain 而非继续拼裸 config：接入方此前对这两个子构建**没有任何定制入口**
     * （主构建的 webpackChain/modifyWebpackChain 只作用于主 chain），extraPackages 带来的私有
     * runtime 需要 loader/resolve 级定制（如私有语法插件）时无从下手。现在两核各有 chain，
     * 接入方经 config.mini.sharedRuntimeWebpackChain 拿到 (chain, webpack, data) 可自由微调，
     * 与主构建 webpackChain 的签名约定一致（data 携带核心信息，见 ISharedRuntimeChainData）。
     *
     * 内置规则只有一条：script 全量过 babel-loader（无 include 限制——两核的输入全是被主构建
     * external 掉的运行时包，主构建从不转译它们，这里必须兜底转全量），产出 ES5。
     * regenerator-runtime alias 与主构建 MiniBaseConfig 同源：值都解析到 runner 自带的那份
     * regenerator-runtime@0.11（require.resolve 不带 paths，从 runner 自身 node_modules 解析，
     * 不依赖业务项目依赖布局）；不设 alias 时它反而可能经 resolve.modules（userNodeModules
     * 在前）解析到业务项目的另一份，alias 把这个不确定性钉死。
     */
    const base = (name: string, entryPath: string, emitTo: string, outputPath = path.join(outputDir, emitTo)) => {
      const chain = new Chain()
      chain.merge({
        name,
        mode: 'production',
        target: ['web', 'es5'] as any,
        entry: { [name]: entryPath },
        output: {
          path: outputPath,
          filename: `${name}.js`,
          globalObject,
          iife: true,
        },
        optimization: { minimize: true, splitChunks: false as const, runtimeChunk: false as const },
        resolve: {
          modules: [...projectNodeModules, 'node_modules'],
          alias: {
            // 与主构建 MiniBaseConfig 同源（require.resolve 不带 paths，从 runner 自身 node_modules
            // 解析 regenerator-runtime@0.11，不依赖业务项目依赖布局）
            'regenerator-runtime': require.resolve('regenerator-runtime'),
          },
        },
        module: {
          rule: {
            script: {
              test: REG_SCRIPTS,
              use: {
                babelLoader: {
                  loader: require.resolve('babel-loader'),
                  options: getBabelLoaderOptions(),
                },
              },
            },
          },
        },
        plugin: {
          define: { plugin: webpack.DefinePlugin, args: [defineConstants] },
          limitChunkCount: { plugin: webpack.optimize.LimitChunkCountPlugin, args: [{ maxChunks: 1 }] },
        },
      })

      // 内置 externals：先把骨架的 externals/externalsType 装配完，再调接入方钩子——
      // 与主构建同构（主构建在 process() 写完 externals 后才在 post() 里跑 webpackChain，
      // 钩子因此可以覆盖/追加 externals）。若钩子先跑，此处 externals() 会用 deepmerge
      // 合并甚至盖掉钩子写入的条目，接入方定制被静默丢弃。
      // webpack-chain v6 未内置 externalsType 快捷键（extend 列表里没有），直接 set 写 store。
      if (name === SHARED_SYNC_CORE_NAME) {
        // 导出工厂函数：每次调用都重新发起 require.async(...)，避免 webpack 缓存已拒绝的 Promise。
        chain.externals({ [asyncRequest]: `var (function () { return require.async(${JSON.stringify(asyncRequest)}) })` })
      } else {
        // async-provider：凡同步核已提供的包都读共享运行时全局，不打副本，避免双实例。
        chain.externals(reverseExternals(globalObject, [...missingRuntimes, ...syncExtraPackages]))
      }

      // 接入方钩子：对两核的 chain 做最终定制（签名与主构建 webpackChain 同构）。
      // 在内置装配之后调用——最后写的赢，接入方可覆盖/追加 externals、loader、plugin 等。
      if (typeof config.sharedRuntimeWebpackChain === 'function') {
        config.sharedRuntimeWebpackChain(chain, webpack, {
          name,
          emitTo,
          asyncRequest,
          extraPackages,
          syncExtraPackages,
          missingRuntimes,
          appPath,
          outputDir,
          globalObject,
        })
      }

      if (hasSyncExtras || extraPackages.length) {
        const userAliasEntries = Object.entries(chain.resolve.alias.entries() || {})
        // 仅在 webpack 解析阶段转换内部请求；生成源码保留稳定请求名，不包含机器路径。
        const aliases = userAliasEntries
          .map(([key, alias]) => ({ name: key.endsWith('$') ? key.slice(0, -1) : key, alias, onlyModule: key.endsWith('$') }))
        if (name === SHARED_SYNC_CORE_NAME && hasSyncExtras) {
          chain.resolve.alias.clear()
          // 桥接精确别名置于用户前缀别名之前，并覆盖同名精确别名（如 'react$'）；
          // 用户原别名通过 taro-shared-core: 转发时继续生效。
          for (const [key, bridge] of Object.entries(syncCoreAliases)) {
            chain.resolve.alias.set(key, bridge)
          }
          for (const [key, value] of userAliasEntries) {
            if (!Object.prototype.hasOwnProperty.call(syncCoreAliases, key)) {
              chain.resolve.alias.set(key, value)
            }
          }
        }
        if (name === SHARED_SYNC_CORE_NAME && syncExtensionNames.size > 0) {
          chain.plugin('sharedRuntimeSyncExtensionSingleton').use(createSyncExtensionSingletonPlugin(syncExtensionNames, globalObject))
        }
        chain.plugin('sharedRuntimeResolve').use(webpack.NormalModuleReplacementPlugin, [
          /^taro-shared-(?:core|entry):/,
          (data: any) => {
            if (data.request.startsWith('taro-shared-entry:')) {
              data.request = path.join(shimDir, data.request.endsWith(':sync') ? 'entry.sync.js' : 'async-provider.js')
            } else {
              // 复用最终的 browser/module/exports 和自定义 alias，仅跳过桥接自身的 alias。
              data.request = data.request.slice('taro-shared-core:'.length)
              data.context = appPath
              data.resolveOptions = { ...data.resolveOptions, alias: aliases }
            }
          },
        ])
      }
      return chain
    }

    // sync-core：放 outputDir 根。SyncExtraPackages 与 missingRuntimes 通过包装入口按序执行并注册导出。
    const syncCoreChain = base(SHARED_SYNC_CORE_NAME, syncCoreEntry, '')

    // async-provider：放 shared-async-v1/。extraPackages 通过 registerAsyncExtras 延迟到 activate() 执行。
    // 不向 dist 产出异步核时仍编译到临时目录，确保 appendAsyncExternalEsModuleTypes 能采集模块类型，随后在 finally 清理。
    const asyncOutputPath = emitAsyncProvider
      ? path.join(outputDir, SHARED_ASYNC_ROOT)
      : path.join(ensureTempEntryDir(), SHARED_ASYNC_ROOT)
    const asyncChain = base(SHARED_ASYNC_PROVIDER_NAME, asyncProviderEntry, SHARED_ASYNC_ROOT, asyncOutputPath)
    const asyncConfig = asyncChain.toConfig()

    // MultiStats 与传入的配置顺序一致，业务钩子可能给两个子编译设置相同的 name。
    const stats = await runWebpack([syncCoreChain.toConfig(), asyncConfig])
    const provider = stats?.stats?.[1]
    if (emitAsyncProvider) {
      providerAssets = provider?.compilation.getAssets().map(asset => asset.name) || []
    }
    appendAsyncExternalEsModuleTypes(provider?.compilation, extraPackages, globalObject, outputDir)
  } finally {
    if (tempEntryDir) fs.removeSync(tempEntryDir)
  }

  // subPackageIndie 自包含：把刚产出的同步核 taro-shared-sync.js 拷进每个 mainPackageRoot。
  const hasRootNativeComponents = Array.from((combination as any).miniPlugin?.nativeComponents?.keys?.() || [])
    .some((name: any) => {
      const indieRoot = combination.subPackageIndiePlugin?.isInSubPackageIndieRoot?.(name)
      return !indieRoot || !mainPackageRoots.includes(indieRoot)
    })
  copySyncCoreIntoMainPackageRoots(outputDir, mainPackageRoots, hasRootNativeComponents)

  if (emitAsyncProvider) {
    // 低版本微信（如基础库 2.15.0）require.async 仅支持纯 JS 文件，存在同名 .wxml/.json 会报错。
    // 因此 index.js 保持纯 JS 供业务 require.async('../shared-async-v1/index') 加载，
    // subPackages[].pages 注册独立占位页 placeholder（含 placeholder.js/wxml/json）。
    const asyncDir = path.join(outputDir, SHARED_ASYNC_ROOT)
    for (const legacyFile of [`index${templExt}`, `index${configExt}`]) {
      const legacyPath = path.join(asyncDir, legacyFile)
      if (fs.existsSync(legacyPath)) fs.removeSync(legacyPath)
    }
    fs.writeFileSync(path.join(asyncDir, 'index.js'), providerEntry)
    fs.writeFileSync(path.join(asyncDir, `${SHARED_ASYNC_PLACEHOLDER_PAGE}.js`), SHARED_ASYNC_PLACEHOLDER_JS)
    fs.writeFileSync(path.join(asyncDir, `${SHARED_ASYNC_PLACEHOLDER_PAGE}${templExt}`), SHARED_ASYNC_PLACEHOLDER_TEMPL)
    fs.writeFileSync(path.join(asyncDir, `${SHARED_ASYNC_PLACEHOLDER_PAGE}${configExt}`), SHARED_ASYNC_PLACEHOLDER_CONFIG)

    // 产物元数据 manifest：记录项目根安装的包版本及其来源，以及运行时协议版本。
    // 供宿主/接入方排查版本一致性（多业务包 + 宿主 provider 的 react 单例必须版本一致）。
    const projectId = computeProjectOwnerId(appPath, outputDir)
    writeRuntimeManifest(asyncDir, userNodeModules, providerAssets, extraPackages, syncExtraPackages, projectId, configExt, templExt)
    writeAsyncProviderOwnerMarker(outputDir, projectId)

    // dist 自带运行时：把 shared-async 注册进本项目 dist/app.json + 配 preloadRule，使 dist 可直接被开发者工具打开。
    registerAsyncSubPackage(outputDir, configExt, migrateLegacyDeclaration)
  } else {
    if (config.sharedRuntimeEmitAsyncProvider === undefined) {
      console.warn(`[taro-shared] 已配置 sharedRuntimeAsyncRequest ("${asyncRequest}")，默认跳过产出 ${SHARED_ASYNC_ROOT}/（如需产出请设置 mini.sharedRuntimeEmitAsyncProvider: true）。`)
    }
    cleanupGeneratedAsyncProvider(appPath, outputDir, providerEntry, configExt, templExt, businessAssets)
  }
}

/**
 * 冷启动的 CJS interop 会立即读取 __esModule；从实际异步编译取类型，不提前执行扩展。
 */
function appendAsyncExternalEsModuleTypes (
  compilation: webpack.Compilation | undefined,
  extraPackages: string[],
  globalObject: string,
  outputDir: string
) {
  const entryDependency = compilation?.entries.get(SHARED_ASYNC_PROVIDER_NAME)?.dependencies[0]
  const entryModule = entryDependency && compilation?.moduleGraph.getModule(entryDependency)
  if (!entryModule || !compilation) return

  const types = new Map<string, boolean | null>()
  for (const dependency of entryModule.dependencies) {
    const request = (dependency as any).request
    if (!extraPackages.includes(request) || ASYNC_REACT_MEMBERS.includes(request)) continue
    const module = compilation.moduleGraph.getModule(dependency)
    if (module) {
      const type = module.getExportsType(compilation.moduleGraph, false)
      // dynamic 表示标志不可静态确定，不能把 esbuild 等动态 CJS 包误记为 false。
      types.set(request, type === 'namespace' ? true : type === 'dynamic' ? null : false)
    }
  }
  // 内置异步 React 包（react-reconciler / scheduler）：ESM/静态 CJS 直接记录类型；
  // webpack 判为 dynamic 时，仅对已确认的官方 NODE_ENV -> ./cjs/* 转发入口记为 false，
  // 其余自定义动态 alias（如 esbuild CJS）显式记 null 以保留冷启动报错与激活后重读路径。
  const providerDependency = extraPackages.length > 0
    ? entryModule.dependencies.find(dep => (dep as any).request === 'taro-shared-entry:async')
    : undefined
  const providerModule = extraPackages.length > 0
    ? (providerDependency && compilation.moduleGraph.getModule(providerDependency))
    : entryModule
  if (providerModule) {
    for (const dependency of providerModule.dependencies) {
      const request = (dependency as any).request
      if (!ASYNC_REACT_MEMBERS.includes(request) || types.has(request)) continue
      const module = compilation.moduleGraph.getModule(dependency)
      if (module) {
        const type = module.getExportsType(compilation.moduleGraph, false)
        if (type === 'namespace') {
          types.set(request, true)
        } else if (type !== 'dynamic' || isOfficialBuiltinReactCjsEntry(request, module)) {
          types.set(request, false)
        } else {
          types.set(request, null)
        }
      }
    }
  }
  if (types.size > 0) {
    // 追加而非前插，保持已有 source-map 行号；后加载包不改写首包的类型约定。
    const lines = [
      ';(function (shared) {',
      'var types = shared.__asyncExternalEsModules || (shared.__asyncExternalEsModules = Object.create(null));',
      ...Array.from(types, ([request, isEsModule]) => {
        const key = JSON.stringify(request)
        return `if (!Object.prototype.hasOwnProperty.call(types, ${key})) types[${key}] = ${isEsModule};`
      }),
      `})(${globalObject}[${JSON.stringify(SHARED_GLOBAL_ASYNC)}]);`,
    ]
    fs.appendFileSync(path.join(outputDir, `${SHARED_SYNC_CORE_NAME}.js`), '\n' + lines.join('\n') + '\n')
  }
}

function isOfficialBuiltinReactCjsEntry (request: string, module: any): boolean {
  const resolveData = module?.resourceResolveData
  const pkg = resolveData?.descriptionFileData
  const root = resolveData?.descriptionFileRoot
  const resource = module?.resource
  if (!pkg || !root || !resource) return false
  if (pkg.name !== request || pkg.type === 'module') return false
  const mainEntry = path.resolve(root, typeof pkg.main === 'string' && pkg.main ? pkg.main : 'index.js')
  try {
    if (fs.realpathSync(resource) !== fs.realpathSync(mainEntry)) return false
  } catch {
    return false
  }
  const depRequests = (module.dependencies || [])
    .map((dep: any) => dep?.request)
    .filter((req: unknown): req is string => typeof req === 'string')
  return depRequests.length > 0 && depRequests.every(req => req.startsWith('./cjs/'))
}

/**
 * 直接包装同步扩展模块的 webpack factory：
 *   - 首次同核加载时模块本身进入 __webpack_module_cache__，保留原生 CommonJS 循环依赖语义；
 *   - 后加载业务包检测到 shared 中已注册同名扩展时直接复用并跳过工厂执行。
 */
function createSyncExtensionSingletonPlugin (syncExtensionNames: ReadonlySet<string>, globalObject: string) {
  return class SharedRuntimeSyncExtensionSingletonPlugin {
    apply (compiler: webpack.Compiler) {
      compiler.hooks.compilation.tap('SharedRuntimeSyncExtensionSingletonPlugin', (compilation) => {
        const moduleToSharedKey = new Map<webpack.Module, string>()
        compilation.hooks.afterOptimizeDependencies.tap('SharedRuntimeSyncExtensionSingletonPlugin', () => {
          moduleToSharedKey.clear()
          const entryDep = compilation.entries.get(SHARED_SYNC_CORE_NAME)?.dependencies[0]
          const entryMod = entryDep && compilation.moduleGraph.getModule(entryDep)
          if (!entryMod) return
          for (const dep of entryMod.dependencies) {
            const req = (dep as any).request
            if (!syncExtensionNames.has(req)) continue
            const mod = compilation.moduleGraph.getModule(dep)
            if (mod) moduleToSharedKey.set(mod, req)
          }
        })
        const hooks = webpack.javascript.JavascriptModulesPlugin.getCompilationHooks(compilation)
        hooks.renderModulePackage.tap('SharedRuntimeSyncExtensionSingletonPlugin', (source, module, renderContext) => {
          if (!renderContext.factory) return source
          const sharedKey = moduleToSharedKey.get(module) || ((module as any).rootModule && moduleToSharedKey.get((module as any).rootModule))
          if (!sharedKey) return source
          const keyLit = JSON.stringify(sharedKey)
          const globalLit = JSON.stringify(SHARED_GLOBAL_ASYNC)
          const shorthand = renderContext.renderInObject === true && renderContext.runtimeTemplate.supportsMethodShorthand()
          const header = shorthand
            ? '(module, exports, __webpack_require__) {\n'
            : '(function(module, exports, __webpack_require__) {\n'
          const invokePrefix = shorthand ? '(function' : '(\n'
          const invokeSuffix = shorthand ? ').call(this, module, exports, __webpack_require__);\n' : '\n).call(this, module, exports, __webpack_require__);\n'
          const footer = shorthand ? '}' : '})'
          return new webpack.sources.ConcatSource(
            header,
            `var __taro_shared = (${globalObject}[${globalLit}] = ${globalObject}[${globalLit}] || {});\n`,
            `if (Object.prototype.hasOwnProperty.call(__taro_shared, ${keyLit})) { module.exports = __taro_shared[${keyLit}]; return; }\n`,
            invokePrefix, source, invokeSuffix,
            `if (!Object.prototype.hasOwnProperty.call(__taro_shared, ${keyLit})) { __taro_shared[${keyLit}] = module.exports; }\n`,
            footer
          )
        })
      })
    }
  }
}

/**
 * subPackageIndie 自包含：把 outputDir 根的 taro-shared-sync.js（及其 .LICENSE.txt）拷进每个
 * mainPackageRoot，使其与被 subPackageIndie 搬进去的 app.js 同级（app.js 头部 require 的是
 * "./taro-shared-sync"，天然同级）。mainPackageRoots 为空时（非 subPackageIndie）直接跳过。
 *
 * 拷贝后清理根级冗余：subPackageIndie 的 optimizeAssets 已删根级 app.js(SubPackageIndiePlugin
 * 接管了根级 ENTRY)，故根级 taro-shared-sync.js 不再有消费者（ENTRY app.js 没了；native-components
 * 是互斥的另一种构建，不会有 mainPackageRoot)。此时删根级那份，与 taro-blended-project@main 的
 * 产物结构对齐（businessRoot 根不含同步核）。保守判断：仅当根级确无 app.js 时才删，避免误伤。
 */
function copySyncCoreIntoMainPackageRoots (outputDir: string, mainPackageRoots: string[], hasRootNativeComponents = false) {
  if (!mainPackageRoots.length) return
  const syncCoreFile = `${SHARED_SYNC_CORE_NAME}.js`
  const src = path.join(outputDir, syncCoreFile)
  if (!fs.existsSync(src)) return
  const licenseFile = `${syncCoreFile}.LICENSE.txt`
  const licenseSrc = path.join(outputDir, licenseFile)
  const hasLicense = fs.existsSync(licenseSrc)
  for (const root of mainPackageRoots) {
    const destDir = path.join(outputDir, root)
    if (!fs.existsSync(destDir)) continue
    fs.copySync(src, path.join(destDir, syncCoreFile), { overwrite: true })
    if (hasLicense) fs.copySync(licenseSrc, path.join(destDir, licenseFile), { overwrite: true })
  }
  // 根级冗余清理：根级 app.js 已被 subPackageIndie 删除且没有落在根级同步核的 nativeComponents 时，删之对齐 main。
  if (!hasRootNativeComponents && !fs.existsSync(path.join(outputDir, 'app.js'))) {
    fs.removeSync(src)
    if (hasLicense) fs.removeSync(licenseSrc)
  }
}

/**
 * 写产物元数据 manifest（runtime-manifest.json）到异步子包目录。
 * 包版本来自项目根 node_modules/<package>/package.json，不代表子构建实际打包版本。
 * resolve.alias、嵌套依赖等可能改变子构建解析结果；packageVersionSource 显式标注来源。
 * 定位：仅产物元数据，供宿主/人工排查；运行时跨包错配由同步核/异步核的 __rtVersion 校验兜底。
 *
 * extraPackages 与 syncExtraPackages 的包根安装版本也一并记录，供人工比对。
 * 读取不到的包不写入版本表；这里不校验包版本兼容性，运行时只校验协议版本号。
 */
function writeRuntimeManifest (
  asyncDir: string,
  userNodeModules: string,
  providerAssets: string[],
  extraPackages: string[] = [],
  syncExtraPackages: string[] = [],
  ownerId?: string,
  configExt = '.json',
  templExt = '.wxml'
) {
  const REACT_FAMILY = ['react', 'react-dom', 'react-reconciler', 'scheduler', '@tarojs/react']
  const versions: Record<string, string> = {}
  REACT_FAMILY.forEach((pkg) => {
    const v = readPackageVersion(userNodeModules, pkg)
    if (v) versions[pkg] = v
  })
  // extraPackages 可能带子路径（如 '@scope/my-shared-plugin/runtime-mini'），
  // 版本要从包根 package.json 读——取 scope/包名部分（前 1 或 2 段）作为 readPackageVersion 的 key。
  const collectVersions = (pkgs: string[]) => {
    const out: Record<string, string> = {}
    pkgs.forEach((pkg) => {
      const pkgRoot = pkg.startsWith('@') ? pkg.split('/').slice(0, 2).join('/') : pkg.split('/')[0]
      const v = readPackageVersion(userNodeModules, pkgRoot)
      if (v) out[pkgRoot] = v
    })
    return out
  }
  const extraVersions = collectVersions(extraPackages)
  const syncExtraVersions = collectVersions(syncExtraPackages)
  const generatedFiles: Record<string, string> = {}
  // 归属来自子构建实际产物和框架写出的入口，不能仅凭文件名认领磁盘上的宿主文件。
  const candidateFiles = [
    ...providerAssets.map(name => path.posix.normalize(name.replace(/\\/g, '/'))),
    'index.js',
    `${SHARED_ASYNC_PLACEHOLDER_PAGE}.js`,
    `${SHARED_ASYNC_PLACEHOLDER_PAGE}${templExt}`,
    `${SHARED_ASYNC_PLACEHOLDER_PAGE}${configExt}`,
  ]
  const current = new Set(candidateFiles)
  // watch 中可能先关闭 sourcemap，再关闭 provider。旧文件只有内容未变时才继续归本项目。
  const previous = ownerId && hasMatchingOwnerMarker(path.dirname(asyncDir), ownerId)
    ? readOwnedAsyncManifest(asyncDir, ownerId)?.generatedFiles
    : undefined
  const names = [...current, ...Object.keys(previous || {})]
  for (const filename of collectProviderFiles(asyncDir, names).files) {
    if (!current.has(filename) && typeof previous?.[filename] !== 'string') continue
    const filePath = path.join(asyncDir, filename)
    if (!fs.lstatSync(filePath).isFile()) continue
    const hash = hashFileContent(filePath)
    if (current.has(filename) || hash === previous?.[filename]) generatedFiles[filename] = hash
  }
  const manifest = {
    generatedBy: ASYNC_PROVIDER_GENERATED_BY,
    ...(ownerId ? { ownerId } : {}),
    runtimeProtocolVersion: RUNTIME_GLOBAL_VERSION,
    global: SHARED_GLOBAL_ASYNC,
    subPackage: SHARED_ASYNC_ROOT,
    packageVersionSource: 'project-root-node-modules',
    reactFamilyVersions: versions,
    extraPackageVersions: extraVersions,
    syncExtraPackageVersions: syncExtraVersions,
    generatedFiles,
  }
  fs.writeFileSync(path.join(asyncDir, 'runtime-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
}

/** 从指定 node_modules 读取包的 version（读不到返回空串，不阻断构建） */
function readPackageVersion (nodeModules: string, pkg: string): string {
  try {
    const pkgJson = fs.readJSONSync(path.join(nodeModules, pkg, 'package.json'))
    return pkgJson.version || ''
  } catch {
    return ''
  }
}

/** 把 shared-async 注册进 dist/app.json 的 subPackages（幂等），并配 preloadRule 预下载 */
function registerAsyncSubPackage (outputDir: string, configExt: string, migrateLegacyDeclaration = false) {
  const appConfigPath = path.join(outputDir, `app${configExt}`)
  if (!fs.existsSync(appConfigPath)) return
  const appConfig = fs.readJSONSync(appConfigPath)
  // 保留项目原用的大小写键：subPackages（默认）或小写 subpackages。避免两种大小写同时写回导致微信双注册冲突。
  const key = appConfig.subpackages && !appConfig.subPackages ? 'subpackages' : 'subPackages'
  const subPackages = appConfig[key] || []
  const existing = subPackages.find((s: any) => normalizeSubPackageRoot(s?.root) === SHARED_ASYNC_ROOT)
  if (!existing) {
    subPackages.push({ root: SHARED_ASYNC_ROOT, pages: [SHARED_ASYNC_PLACEHOLDER_PAGE], independent: false })
  } else if (migrateLegacyDeclaration && isLegacyGeneratedAsyncSubPackageDeclaration(existing)) {
    existing.pages = [SHARED_ASYNC_PLACEHOLDER_PAGE]
  }
  appConfig[key] = subPackages
  addPreloadRule(appConfig)
  fs.writeJSONSync(appConfigPath, appConfig, { spaces: 2 })
}

/**
 * 配 preloadRule：进入业务页面前预下载 shared-async 分包，缩小首屏异步窗口。
 * 仅对 dist 自带运行时场景（本项目 dist 可直接被开发者工具打开）；宿主场景由接入方按布局自配。
 * 幂等：已存在的 preloadRule 项不覆盖，只对未声明的业务页补 shared-async。
 */
function addPreloadRule (appConfig: any) {
  const preloadRule = appConfig.preloadRule || {}
  // 收集业务页面路径：主包 pages + 各业务子包页面（排除 shared-async 自身）
  const triggerPages: string[] = []
  ;(appConfig.pages || []).forEach((p: string) => triggerPages.push(p))
  ;(appConfig.subPackages || appConfig.subpackages || []).forEach((sub: any) => {
    if (normalizeSubPackageRoot(sub?.root) === SHARED_ASYNC_ROOT) return
    ;(sub.pages || []).forEach((pg: string) => triggerPages.push(`${sub.root}/${pg}`.replace(/\/+/g, '/')))
  })
  triggerPages.forEach((page) => {
    const existing = preloadRule[page]
    if (!existing) {
      preloadRule[page] = { packages: [SHARED_ASYNC_ROOT], network: 'all' }
    } else if (
      Array.isArray(existing.packages) &&
      !existing.packages.some((pkg: unknown) => normalizeSubPackageRoot(pkg) === SHARED_ASYNC_ROOT)
    ) {
      existing.packages.push(SHARED_ASYNC_ROOT)
    }
  })
  if (Object.keys(preloadRule).length) appConfig.preloadRule = preloadRule
}

/**
 * async-provider 的反向 external：凡同步核已提供的包都读共享运行时全局，不打副本，避免双实例。
 * react 全家桶部分（含开发模式 jsx-dev-runtime）与 entry.sync.js 同步注册的清单保持一致——
 * 单一真理源为 externals.ts 的 SYNC_REACT_MEMBERS，改动只需改那一处。
 */
function reverseExternals (globalObject: string, syncExtensions: string[] = []) {
  const g = `${globalObject}.${SHARED_GLOBAL_ASYNC}`
  const ext = (key: string) => `var ${g}[${JSON.stringify(key)}]`
  const result: Record<string, string> = {
    // 非 react 部分：@tarojs/* 运行时和平台 runtime，同步核已提供
    '@tarojs/runtime': ext('@tarojs/runtime'),
    '@tarojs/shared': ext('@tarojs/shared'),
    '@tarojs/plugin-platform-weapp/dist/runtime': ext('@tarojs/plugin-platform-weapp/dist/runtime'),
  }
  // react 全家桶部分：从 externals.ts 单一清单展开
  for (const m of SYNC_REACT_MEMBERS) result[m] = ext(m)
  for (const name of syncExtensions) result[name] = ext(name)
  for (const [alias, key] of Object.entries(SHARED_EXTERNAL_ALIASES)) {
    if (result[key]) result[alias] = result[key]
  }
  return result
}

export function getAsyncRequest (config: any, asyncOnly: boolean): string {
  // 允许接入方通过 config.mini.sharedRuntimeAsyncRequest 覆盖（业务独立编译不预知宿主布局）
  const custom = config.sharedRuntimeAsyncRequest
  if (typeof custom === 'string' && custom) return custom
  if (asyncOnly) return `./${SHARED_ASYNC_ROOT}/index`
  // indie 模式默认值保持原有行为（业务被拷进宿主子包后由接入方按实际布局配置覆盖）
  return `${SHARED_ASYNC_ROOT}/index`
}

export function shouldEmitAsyncProvider (config: any): boolean {
  if (typeof config?.sharedRuntimeEmitAsyncProvider === 'boolean') {
    return config.sharedRuntimeEmitAsyncProvider
  }
  const custom = config?.sharedRuntimeAsyncRequest
  return !(typeof custom === 'string' && custom)
}

/**
 * 从主构建 webpack chain 收集接入方注入的自定义 DefinePlugin 常量，透传给异步核子构建。
 *
 * 场景：某私有插件通过 webpackChain 独立 new DefinePlugin 注入 `process.env.SOME_RUNTIME_FLAG`
 * 等编译期开关控制其 runtime 行为。其 runtime 被 sharedRuntimeExtraPackages 打进异步核，但异步核
 * 是独立子构建、不继承主构建 DefinePlugin，若不透传，这些 `process.env.X` 会被兜底的
 * 'process.env'：'({})' 吞成 undefined，致特性静默失效（真机现象：根字号开关失效 → root-font-size
 * 空 → 字体变小）。
 *
 * 仅收集**具名精确键**（如 'process.env.X'、裸标识符），显式跳过 'process' / 'process.env' 这类
 * 前缀/裸键——它们由 buildDefineConstants 兜底统一处理，不能被业务值覆盖。调用时机在主构建结束后
 * （chain 已 finalize，业务 DefinePlugin 都已装配），从 combination.chain 遍历。
 */
function collectUserDefineConstants (combination: MiniCombination): Record<string, any> {
  const result: Record<string, any> = {}
  const chain: any = (combination as any).chain
  const store = chain?.plugins?.store
  if (!store || typeof store.forEach !== 'function') return result
  store.forEach((plugin: any) => {
    try {
      // 识别 DefinePlugin：优先引用相等（同一 webpack 实例时成立）；兜底按构造器名——业务插件自行
      // require('webpack') 解析到未被 pnpm 去重的另一实例时引用相等会失败，靠 .name === 'DefinePlugin'
      // 仍能命中，避免静默漏收其 define 常量。
      const ctor = plugin?.get?.('plugin')
      if (ctor !== webpack.DefinePlugin && ctor?.name !== 'DefinePlugin') return
      const defs = (plugin.get('args') || [])[0]
      if (!defs || typeof defs !== 'object') return
      Object.keys(defs).forEach((key) => {
        // 跳过前缀/裸键，交给兜底；其余具名键透传（后续 buildDefineConstants 会覆盖同名核心键）
        if (key === 'process' || key === 'process.env') return
        result[key] = defs[key]
      })
    } catch {
      /* 单个插件读取失败不影响整体，跳过 */
    }
  })
  return result
}

/** 主构建 DefinePlugin 不可得时，按 config 重建 runtime 分支常量 */
function buildDefineConstants (config: any): Record<string, any> {
  const runtime = config.runtime || {}
  const framework = config.framework || 'react'
  const buildAdapter = config.buildAdapter || 'weapp'
  return {
    'process.env.FRAMEWORK': JSON.stringify(framework),
    'process.env.TARO_ENV': JSON.stringify(buildAdapter),
    'process.env.TARO_PLATFORM': JSON.stringify(process.env.TARO_PLATFORM || 'mini'),
    'process.env.SUPPORT_TARO_POLYFILL': config.env?.SUPPORT_TARO_POLYFILL || '"disabled"',
    'process.env.NODE_ENV': JSON.stringify(config.mode || 'production'),
    ENABLE_INNER_HTML: runtime.enableInnerHTML ?? true,
    ENABLE_ADJACENT_HTML: runtime.enableAdjacentHTML ?? false,
    ENABLE_SIZE_APIS: runtime.enableSizeAPIs ?? false,
    ENABLE_TEMPLATE_CONTENT: runtime.enableTemplateContent ?? false,
    ENABLE_CLONE_NODE: runtime.enableCloneNode ?? false,
    ENABLE_CONTAINS: runtime.enableContains ?? false,
    ENABLE_MUTATION_OBSERVER: runtime.enableMutationObserver ?? false,
    // 兜底：额外共享包可能用未知的 process.env.X 或裸 process，
    // 小程序无 process 全局 → 未显式定义的都替换掉，避免 "process is not defined"。
    // webpack DefinePlugin 精确键（上面的 process.env.NODE_ENV 等）优先于 'process.env' 前缀键。
    'process.env': '({})',
    process: '({"env":{}})',
  }
}

function runWebpack (configs: any[]): Promise<webpack.MultiStats | undefined> {
  return new Promise((resolve, reject) => {
    webpack(configs, (err, stats) => {
      if (err) return reject(err)
      if (stats?.hasErrors()) return reject(new Error(stats.toString({ errors: true } as any)))
      resolve(stats)
    })
  })
}
