import path from 'node:path'

import { REG_SCRIPTS, REG_STYLE } from '@tarojs/helper'
import postcss from 'postcss'

import { createAsyncCommonChunkName, getAsyncRootAssetNames, getAsyncRootForModule, getSingleAsyncRootForModules, getSourceRootForResource, normalizePathForAsyncSubPackage } from './asyncSubPackage'
import { allocateAsyncChunksShared, getModuleMatchPaths, getSourceRelativePath, matchesCandidates, matchesRuleConditionsForCandidates, resolveAsyncSubPackageRule } from './asyncSubPackageConfig'
import { createSharedRuntimeWaitSource } from './asyncSubPackageRuntime'
import { getSharedRuntimeGlobalObject, SHARED_GLOBAL_ASYNC } from './sharedRuntimeConstants'

import type { SubPackage } from '@tarojs/taro'
import type { NormalizedAsyncSubPackageRule } from './asyncSubPackageConfig'
import type { SharedRuntimeGate } from './asyncSubPackageRuntime'
import type { BaseMiniPlugin } from './miniPlugin'
import type { AsyncSubPackageRuntimeRoot } from './subPackageIndiePlugin'

type Compiler = any
type TaroMiniPlugin = BaseMiniPlugin<any, any>

const PLUGIN_NAME = 'TaroAsyncSubPackagePlugin'
const ASYNC_SUBPACKAGE_ENTRY = 'index'
const SHARED_CACHE_GROUP_PATCHED = Symbol.for('taroAsyncSubPackageSharedCacheGroupPatched')
const SHARED_ASYNC_CACHE_GROUP_PREFIX = 'taroAsyncShared_'
const SHARED_ASYNC_CHUNK_HINT_PREFIX = '__taro_async_shared_'
const REGULAR_ASYNC_CACHE_GROUP_PREFIX = 'taroAsyncRegular_'
const REGULAR_ASYNC_CHUNK_HINT_PREFIX = '__taro_async_regular_'
interface RegularSplitDecision {
  splitTargets: Set<string>
  blocked: boolean
}

const EMPTY_TARGET_KEYS = new Set<string>()
const NO_REGULAR_SPLIT: RegularSplitDecision = { splitTargets: EMPTY_TARGET_KEYS, blocked: false }
const BLOCKED_REGULAR_SPLIT: RegularSplitDecision = { splitTargets: EMPTY_TARGET_KEYS, blocked: true }
const STYLE_IMPORT_REQUEST_REG = /^\s*(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^'")\s]+))/i

function getModuleResource (module: any): string {
  return (module?.resource || module?.nameForCondition?.() || '').replace(/\?.*$/, '')
}

function isJavaScriptModule (module: any): boolean {
  const moduleType = module?.type || ''
  const resource = getModuleResource(module)
  if (moduleType.startsWith('css') || REG_STYLE.test(resource)) return false
  return REG_SCRIPTS.test(resource) || /\.cjs$/i.test(resource)
}

function isJsonModule (module: any): boolean {
  const moduleType = module?.type || ''
  if (moduleType === 'json' || moduleType.startsWith('json/')) return true
  return /\.json$/i.test(getModuleResource(module))
}

function getAsyncRootFromChunkName (chunkName: string | undefined, asyncRootMap: Map<string, string>): string | false {
  if (!chunkName) return false
  const normalizedChunkName = normalizePathForAsyncSubPackage(chunkName)
  const sourceRoot = Array.from(asyncRootMap.keys()).find(root => {
    const normalizedRoot = normalizePathForAsyncSubPackage(root)
    return normalizedChunkName === normalizedRoot || normalizedChunkName.startsWith(`${normalizedRoot}/`)
  })
  return sourceRoot ? asyncRootMap.get(sourceRoot) || false : false
}

function getAsyncRootFromChunks (chunks: any[], asyncRootMap: Map<string, string>): string | false {
  const asyncRoots = new Set<string>()
  for (const chunk of chunks) {
    const asyncRoot = getAsyncRootFromChunkName(chunk?.name, asyncRootMap)
    if (!asyncRoot) return false
    asyncRoots.add(asyncRoot)
  }

  if (asyncRoots.size !== 1) return false
  return Array.from(asyncRoots)[0]
}

function createAsyncSplitChunkName (asyncRoot: string, chunks: any[]): string {
  const chunkNames = chunks
    .map(chunk => chunk?.name || String(chunk?.id || 'common'))
    .sort()
    .join('~')
  return createAsyncCommonChunkName(asyncRoot, chunkNames || 'common')
}

function normalizePackagePath (value: string): string {
  return normalizePathForAsyncSubPackage(value).replace(/^\/+|\/+$/g, '')
}

function getHostArtifactRoot (combination: any): string | null {
  if (!combination || typeof combination.appPath !== 'string') return null
  const appPath = path.resolve(combination.appPath)
  const outputRoot = typeof combination.outputRoot === 'string' && combination.outputRoot
    ? combination.outputRoot
    : typeof combination.outputDir === 'string' && combination.outputDir
      ? path.relative(appPath, path.resolve(combination.outputDir))
      : ''
  if (!outputRoot || path.isAbsolute(outputRoot)) return null
  const normalizedOutputRoot = path.posix.normalize(outputRoot.replace(/\\/g, '/')).replace(/\/+$/, '')
  if (!normalizedOutputRoot || path.posix.isAbsolute(normalizedOutputRoot)) return null
  const segments = normalizedOutputRoot.split('/').filter(Boolean)
  const firstRealIndex = segments.findIndex(segment => segment !== '.' && segment !== '..')
  if (firstRealIndex === -1) return null
  return path.resolve(appPath, ...segments.slice(0, firstRealIndex + 1))
}

function assertAsyncRootWithinHostArtifactDir (combination: any, asyncRoot: string): void {
  if (!combination || typeof combination.appPath !== 'string') return
  const hostArtifactRoot = getHostArtifactRoot(combination)
  if (!hostArtifactRoot) return
  const outputRoot = typeof combination.outputRoot === 'string' && combination.outputRoot
    ? combination.outputRoot
    : typeof combination.outputDir === 'string'
      ? path.relative(path.resolve(combination.appPath), path.resolve(combination.outputDir))
      : 'dist'
  const outputDir = typeof combination.outputDir === 'string'
    ? path.resolve(combination.outputDir)
    : path.resolve(combination.appPath, outputRoot)
  const target = path.resolve(outputDir, asyncRoot)
  const relative = path.relative(hostArtifactRoot, target)
  const normalizedRelative = relative.replace(/\\/g, '/')
  if (!normalizedRelative || normalizedRelative === '..' || normalizedRelative.startsWith('../') || path.isAbsolute(relative)) {
    throw new Error(
      `[${PLUGIN_NAME}] 异步分包 root "${asyncRoot}" 解析到 "${normalizePathForAsyncSubPackage(target)}"，` +
      `超出宿主制品目录 "${normalizePathForAsyncSubPackage(hostArtifactRoot)}"，请减少前导 "../" 或调整 outputRoot。`
    )
  }
}

function subPackageRootsOverlap (leftRoot: string, rightRoot: string): boolean {
  const left = normalizePackagePath(leftRoot)
  const right = normalizePackagePath(rightRoot)
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

function createMiniAppConfigContent (content: Record<string, any>, subPackages: SubPackage[]) {
  const result: Record<string, any> = { ...content, subPackages }
  // 编译期配置不能透出到微信小程序 app.json，同时清掉 subPackages 的大小写别名重复键。
  delete result.subPackageIndie
  delete result.asyncSubPackages
  delete result.subpackages
  return result
}

function createRelativeRequestFromRoot (fromRoot: string, toEntry: string): string {
  const fromParts = normalizePathForAsyncSubPackage(fromRoot).split('/').filter(Boolean)
  const toParts = normalizePathForAsyncSubPackage(toEntry).split('/').filter(Boolean)

  while (fromParts.length && toParts.length && fromParts[0] === toParts[0]) {
    fromParts.shift()
    toParts.shift()
  }

  const request = [...fromParts.map(() => '..'), ...toParts].join('/') || '.'
  return request.startsWith('.') ? request : `./${request}`
}

function createNormalizedRuntimeRootEntries (asyncRootEntries: AsyncSubPackageRuntimeRoot[]) {
  return asyncRootEntries.map(({ sourceRoot, asyncRoot }) => {
    const normalizedSourceRoot = normalizePathForAsyncSubPackage(sourceRoot)
    const normalizedAsyncRoot = normalizePathForAsyncSubPackage(asyncRoot)
    return [
      normalizedSourceRoot,
      normalizedAsyncRoot,
      createRelativeRequestFromRoot(normalizedSourceRoot, normalizedAsyncRoot)
    ]
  })
}

function createChunkFilenameRuntimeSource (Template: any, getChunkScriptFilename: string) {
  return [
    `var asyncSubPackageChunkFilename = ${getChunkScriptFilename};`,
    `${getChunkScriptFilename} = function(chunkId) {`,
    Template.indent([
      'return asyncSubPackageChunkFilename(chunkId);'
    ]),
    '};'
  ]
}

function createRequestResolverRuntimeSource (Template: any) {
  return [
    'var resolveAsyncSubPackageRequest = function(rawUrl) {',
    Template.indent([
      'for (var i = 0; i < asyncSubPackageRootEntries.length; i++) {',
      Template.indent([
        'var asyncRoot = asyncSubPackageRootEntries[i][1];',
        'var asyncRootRequest = asyncSubPackageRootEntries[i][2];',
        'if (rawUrl === asyncRoot) return asyncRootRequest;',
        'if (rawUrl.indexOf(asyncRoot + "/") === 0) return asyncRootRequest + rawUrl.slice(asyncRoot.length);'
      ]),
      '}',
      'return rawUrl;'
    ]),
    '};'
  ]
}

function createRequireAsyncLoaderRuntimeSource (
  Template: any,
  loadScript: string
) {
  return [
    'var asyncSubPackageInProgress = {};',
    `${loadScript} = function(url, done) {`,
    Template.indent([
      'var rawUrl = (url || "").replace(/^\\/+/, "").replace(/\\.js$/, "");',
      'var request = resolveAsyncSubPackageRequest(rawUrl);',
      'if (asyncSubPackageInProgress[request]) { asyncSubPackageInProgress[request].push(done); return; }',
      'asyncSubPackageInProgress[request] = [done];',
      'var finish = function(event) {',
      Template.indent([
        'var handlers = asyncSubPackageInProgress[request];',
        'delete asyncSubPackageInProgress[request];',
        'handlers && handlers.forEach(function(handler) { handler(event); });'
      ]),
      '};',
      'require.async(request).then(function() {',
      Template.indent('finish({ type: "load", target: { src: request } });'),
      '}, function(error) {',
      Template.indent('finish({ type: "error", target: { src: request }, error: error });'),
      '});'
    ]),
    '};'
  ]
}

function createSharedRuntimeEnsureChunkHandlerSource (
  Template: any,
  ensureChunkHandlers: string,
  sharedRuntimeGate?: SharedRuntimeGate | null
) {
  if (!sharedRuntimeGate) return []
  return [
    ...createSharedRuntimeWaitSource(Template, sharedRuntimeGate),
    `${ensureChunkHandlers}.sharedRuntime = function(chunkId, promises) {`,
    Template.indent([
      'promises.push(waitSharedRuntime());'
    ]),
    '};'
  ]
}

function createMiniCssRuntimeSource (Template: any, ensureChunkHandlers: string) {
  return [
    `${ensureChunkHandlers}.miniCss = function(chunkId, promises) {`,
    Template.indent([
      '// asyncSubPackage 的样式已在构建产物阶段合并回 sourceRoot 页面样式。',
      '// 小程序环境没有 document，不能执行 mini-css-extract-plugin 的浏览器 CSS loader。'
    ]),
    '};'
  ]
}

function createMiniAsyncSubPackageRuntimeSource (
  Template: any,
  runtimeGlobals: { loadScript: string, ensureChunkHandlers: string, getChunkScriptFilename: string, publicPath: string },
  asyncRootEntries: AsyncSubPackageRuntimeRoot[],
  sharedRuntimeGate?: SharedRuntimeGate | null
) {
  const { loadScript, ensureChunkHandlers, getChunkScriptFilename, publicPath } = runtimeGlobals
  const asyncRootRuntimeEntries = createNormalizedRuntimeRootEntries(asyncRootEntries)

  return Template.asString([
    `${publicPath} = "";`,
    `var asyncSubPackageRootEntries = ${JSON.stringify(asyncRootRuntimeEntries)};`,
    ...createChunkFilenameRuntimeSource(Template, getChunkScriptFilename),
    ...createRequestResolverRuntimeSource(Template),
    ...createRequireAsyncLoaderRuntimeSource(Template, loadScript),
    ...createSharedRuntimeEnsureChunkHandlerSource(Template, ensureChunkHandlers, sharedRuntimeGate),
    ...createMiniCssRuntimeSource(Template, ensureChunkHandlers)
  ])
}

type AsyncSubPackageRuntimeGlobals = {
  loadScript: string
  ensureChunkHandlers: string
  getChunkScriptFilename: string
  publicPath: string
}

function createMiniAsyncSubPackageRuntimeModuleClass (
  webpack: any,
  Template: any,
  runtimeGlobals: AsyncSubPackageRuntimeGlobals,
  sharedRuntimeGate?: SharedRuntimeGate | null
) {
  const RuntimeModule = webpack.RuntimeModule
  const stageAttach = RuntimeModule.STAGE_ATTACH || 10

  return class MiniAsyncSubPackageRuntimeModule extends RuntimeModule {
    private readonly asyncRootEntries: AsyncSubPackageRuntimeRoot[]

    constructor (asyncRootEntries: AsyncSubPackageRuntimeRoot[]) {
      // 在 webpack 原生 runtime module 之后执行，稳定覆盖浏览器 script/css loader。
      super('mini async subpackage chunk loader', stageAttach)
      this.asyncRootEntries = asyncRootEntries
    }

    generate () {
      return createMiniAsyncSubPackageRuntimeSource(Template, runtimeGlobals, this.asyncRootEntries, sharedRuntimeGate)
    }
  }
}

interface GuardedCompilerState {
  compilation: any
  asyncOnlyCache: Map<any, boolean>
}

const guardedCompilerStates = new WeakMap<any, GuardedCompilerState>()

function matchesChunksSpec (chunksSpec: any, chunk: any): boolean {
  if (chunksSpec instanceof RegExp) {
    chunksSpec.lastIndex = 0
    return Boolean(chunk?.name && chunksSpec.test(chunk.name))
  }
  if (typeof chunksSpec === 'function') {
    return Boolean(chunksSpec(chunk))
  }
  return false
}

function isAsyncOnlyChunksSpec (
  chunksSpec: any,
  state?: GuardedCompilerState,
  module?: any,
  context?: any
): boolean {
  if (chunksSpec === 'async') return true
  if (chunksSpec === 'all' || chunksSpec === 'initial' || chunksSpec === undefined) return false
  if (!(chunksSpec instanceof RegExp) && typeof chunksSpec !== 'function') return false

  if (state?.compilation?.chunks) {
    if (state.asyncOnlyCache.has(chunksSpec)) return state.asyncOnlyCache.get(chunksSpec)!
    let hasInitialChunk = false
    for (const chunk of state.compilation.chunks) {
      if (!chunk?.canBeInitial?.()) continue
      hasInitialChunk = true
      try {
        if (matchesChunksSpec(chunksSpec, chunk)) {
          state.asyncOnlyCache.set(chunksSpec, false)
          return false
        }
      } catch {
        state.asyncOnlyCache.set(chunksSpec, false)
        return false
      }
    }
    if (hasInitialChunk) {
      state.asyncOnlyCache.set(chunksSpec, true)
      return true
    }
  }

  // 独立单测（无真实 compilation）兜底：构造带典型名称与属性的探测 chunk。
  const fakeInitial = {
    canBeInitial: () => true,
    hasRuntime: () => false,
    isOnlyInitial: () => true,
    name: 'pages/index/index',
    id: 'pages/index/index',
    groupsIterable: new Set(),
  }
  try {
    if (matchesChunksSpec(chunksSpec, fakeInitial)) return false
  } catch {
    return false
  }

  if (context?.chunkGraph?.getModuleChunksIterable && module) {
    const modChunks = Array.from(context.chunkGraph.getModuleChunksIterable(module) || []) as any[]
    if (modChunks.length > 0) {
      return modChunks.some(chunk => !chunk?.canBeInitial?.() && (() => {
        try { return matchesChunksSpec(chunksSpec, chunk) } catch { return false }
      })())
    }
  }

  if (typeof chunksSpec === 'function') {
    const fakeInitialSameName = {
      ...fakeInitial,
      name: 'pages/sub1/lazy-probe',
      id: 'pages/sub1/lazy-probe',
    }
    const fakeAsync = {
      canBeInitial: () => false,
      hasRuntime: () => false,
      isOnlyInitial: () => false,
      name: 'pages/sub1/lazy-probe',
      id: 'pages/sub1/lazy-probe',
      groupsIterable: new Set(),
    }
    try {
      return !matchesChunksSpec(chunksSpec, fakeInitial) &&
        !matchesChunksSpec(chunksSpec, fakeInitialSameName) &&
        Boolean(matchesChunksSpec(chunksSpec, fakeAsync))
    } catch {
      return false
    }
  }

  return false
}

function isAsyncOnlyCacheGroup (
  cacheGroup: any,
  topLevelChunks: any,
  state?: GuardedCompilerState,
  module?: any,
  context?: any
): boolean {
  const chunksSpec = cacheGroup?.chunks !== undefined
    ? cacheGroup.chunks
    : (typeof cacheGroup?.chunksFilter === 'function' ? cacheGroup.chunksFilter : topLevelChunks)
  return isAsyncOnlyChunksSpec(chunksSpec, state, module, context)
}

function matchesOriginalCacheGroupTest (originalTest: any, module: any, context: any): boolean {
  if (typeof originalTest === 'function') return Boolean(originalTest(module, context))
  if (originalTest instanceof RegExp) {
    originalTest.lastIndex = 0
    const name = (typeof module?.nameForCondition === 'function' ? module.nameForCondition() : '') || getModuleResource(module)
    return Boolean(name && originalTest.test(name))
  }
  if (typeof originalTest === 'string') {
    const name = (typeof module?.nameForCondition === 'function' ? module.nameForCondition() : '') || getModuleResource(module)
    return Boolean(name && name.startsWith(originalTest))
  }
  return originalTest !== false
}

function filterFunctionCacheGroupResult (
  result: any,
  topLevelChunks: any,
  state?: GuardedCompilerState,
  module?: any,
  context?: any
): any {
  if (!result) return result
  const list = Array.isArray(result) ? result : [result]
  const kept = list.filter(item => item && isAsyncOnlyCacheGroup(item, topLevelChunks, state, module, context))
  return Array.isArray(result) ? kept : kept[0]
}

/**
 * 在 webpack 构造内置 SplitChunksPlugin（normalizeCacheGroups）前保护所有可能抽取同步包的用户/默认 cacheGroups，
 * 防止纯异步模块在 splitChunks 阶段被提前抽进 common / vendors / 自定义同步组；显式 `chunks: 'async'` 组及仅命中异步 chunk 的自定义过滤器保持原样放行。
 */
export function guardSplitChunksCacheGroups (
  compiler: Compiler,
  shouldExclude: (module: any, context?: any) => boolean
): void {
  const splitChunks = compiler?.options?.optimization?.splitChunks
  if (!splitChunks || splitChunks === false) return

  let state = guardedCompilerStates.get(compiler)
  if (!state) {
    state = { compilation: null, asyncOnlyCache: new Map() }
    guardedCompilerStates.set(compiler, state)
    if (typeof compiler?.hooks?.compilation?.tap === 'function') {
      compiler.hooks.compilation.tap(`${PLUGIN_NAME}:GuardCacheGroups`, (compilation: any) => {
        if (compilation?.compiler?.isChild?.()) return
        state!.compilation = compilation
        state!.asyncOnlyCache = new Map()
      })
    }
  }

  if (typeof splitChunks.cacheGroups === 'function') {
    const rawGetCacheGroups = splitChunks.cacheGroups as any
    if (rawGetCacheGroups[SHARED_CACHE_GROUP_PATCHED]) return
    const wrapped = (module: any, context?: any) => {
      const result = rawGetCacheGroups(module, context)
      if (!result || !shouldExclude(module, context)) return result
      return filterFunctionCacheGroupResult(result, splitChunks.chunks, state, module, context)
    }
    Object.defineProperty(wrapped, SHARED_CACHE_GROUP_PATCHED, { value: true, enumerable: false })
    splitChunks.cacheGroups = wrapped
    return
  }

  const patchSharedCacheGroup = (cacheGroup: any) => {
    if (!cacheGroup || cacheGroup === false || cacheGroup[SHARED_CACHE_GROUP_PATCHED]) return
    const originalTest = cacheGroup.test
    cacheGroup.test = (module: any, context: any) => {
      // 只保护可能抽取到同步包的组，避免纯异步模块进入 common / vendors / 自定义同步组；
      // 仅选择异步 chunk 的用户自定义 filter/RegExp 保持原样放行。
      if (!isAsyncOnlyCacheGroup(cacheGroup, splitChunks.chunks, state, module, context) && shouldExclude(module, context)) {
        return false
      }
      return matchesOriginalCacheGroupTest(originalTest, module, context)
    }
    // 同一插件实例多次 apply、或 webpack-chain 多次构建 options 时，避免对 test 反复套娃。
    Object.defineProperty(cacheGroup, SHARED_CACHE_GROUP_PATCHED, { value: true, enumerable: false })
  }

  const cacheGroups = splitChunks.cacheGroups || {}
  for (const [key, rawCacheGroup] of Object.entries(cacheGroups)) {
    if (!rawCacheGroup) continue
    if (key === 'asyncSubPackage' || key.startsWith(SHARED_ASYNC_CACHE_GROUP_PREFIX)) continue

    if (typeof rawCacheGroup === 'function') {
      if ((rawCacheGroup as any)[SHARED_CACHE_GROUP_PATCHED]) continue
      const wrapped = (module: any, context?: any) => {
        const result = rawCacheGroup(module, context)
        if (!result || !shouldExclude(module, context)) return result
        return filterFunctionCacheGroupResult(result, splitChunks.chunks, state, module, context)
      }
      Object.defineProperty(wrapped, SHARED_CACHE_GROUP_PATCHED, { value: true, enumerable: false })
      ;(cacheGroups as any)[key] = wrapped
      continue
    }

    if (rawCacheGroup instanceof RegExp || typeof rawCacheGroup === 'string') {
      if (splitChunks.chunks === 'async') continue
      const cacheGroup = ((cacheGroups as any)[key] = { test: rawCacheGroup })
      patchSharedCacheGroup(cacheGroup)
      continue
    }

    if (typeof rawCacheGroup === 'object') {
      if ((rawCacheGroup as any).chunks === 'async') continue
      patchSharedCacheGroup(rawCacheGroup)
    }
  }
  splitChunks.cacheGroups = cacheGroups
}

/**
 * 异步分包插件：集中处理 asyncSubPackage 的 chunk 归属、运行时加载补丁、异步分包入口和 app.json 注册。
 *
 * 当前方案保留 webpack 原生 import()，让 webpack 继续生成异步 chunk；随后在产物阶段把这些 chunk
 * 移到配置的 asyncRoot 下，并生成微信可识别的 asyncRoot/index 占位页面作为分包加载入口。
 */
export default class AsyncSubPackagePlugin {
  miniPlugin: TaroMiniPlugin
  asyncRootMap: Map<string, string> = new Map()
  asyncRuntimeRoots: AsyncSubPackageRuntimeRoot[] = []
  private appliedCompilers: WeakSet<Compiler> = new WeakSet()
  private miniHooksApplied = false
  private asyncModuleCache = new WeakMap<any, string | null | undefined>()
  private asyncModuleSourceRootCache = new WeakMap<any, Set<string>>()
  private asyncChunkRootCache = new WeakMap<any, string | null>()
  private asyncChunkSourceRoots = new Map<string, Set<string>>()
  asyncRules: NormalizedAsyncSubPackageRule[] = []
  private usedAsyncRoots = new Set<string>()
  private generatedAsyncSubPackages = new WeakSet<SubPackage>()
  private blockedAsyncRootCompilations = new WeakSet<object>()
  private styleConsumers = new WeakMap<object, string[]>()
  private asyncChunkConsumers = new Map<string, string[]>()
  private asyncDependencyRuleCache = new WeakMap<any, NormalizedAsyncSubPackageRule | null | undefined>()
  private asyncCrossTargetsCache = new WeakMap<any, Set<string>>()
  private currentCompilation: any = null
  private reportedSharedRuleConflicts = new Set<string>()
  private conflictingRuleModules = new WeakSet<any>()
  private sharedSplitChunksPlugins = new WeakMap<Compiler, any>()
  private compilationPageEntryModules: Map<any, string> | null = null
  private compilationPageCache = new WeakMap<any, Set<string>>()
  private regularSplitChunkCache = new WeakMap<any, RegularSplitDecision>()

  constructor (miniPlugin: TaroMiniPlugin, asyncRootMap?: Map<string, string>) {
    this.miniPlugin = miniPlugin
    if (asyncRootMap) {
      this.updateAsyncRootMap(asyncRootMap)
    }
  }

  updateAsyncRootMap (asyncRootMap: Map<string, string>) {
    this.asyncRootMap = new Map(asyncRootMap)
    this.asyncRuntimeRoots = Array.from(asyncRootMap.entries()).map(([sourceRoot, asyncRoot]) => ({ sourceRoot, asyncRoot }))
    this.assertConfiguredAsyncRootsWithinArtifactDir()
  }

  updateAsyncRuntimeRoots (asyncRuntimeRoots: AsyncSubPackageRuntimeRoot[]) {
    this.asyncRuntimeRoots = asyncRuntimeRoots.map(item => ({ ...item }))
  }

  updateAsyncRules (rules: NormalizedAsyncSubPackageRule[]) {
    this.asyncRules = rules.map(rule => ({ ...rule, roots: [...rule.roots] }))
    this.assertConfiguredAsyncRootsWithinArtifactDir()
  }

  private assertConfiguredAsyncRootsWithinArtifactDir () {
    const combination = this.miniPlugin?.options?.combination
    if (!combination) return
    for (const asyncRoot of this.getConfiguredAsyncRoots()) {
      assertAsyncRootWithinHostArtifactDir(combination, asyncRoot)
    }
  }

  private isEnabled (): boolean {
    return this.asyncRootMap.size > 0 || this.asyncRules.length > 0
  }

  /**
   * webpack 5 的 childCompiler 会继承父编译器除 make/compile/emit/afterEmit/invalid/done/thisCompilation
   * 之外的 hooks（含 compilation，见 webpack/lib/Compiler.js createChildCompiler）。
   * 本插件的 chunk 归属、样式/模板搬迁和 runtime 注入只对主编译生效，
   * independent 分包等子编译必须跳过，否则会在子编译里重复执行归属与产物搬迁。
   */
  private isChildCompilation (compilation: any): boolean {
    return Boolean(compilation?.compiler?.isChild?.())
  }

  private getConfiguredAsyncRoots (): string[] {
    const roots = new Set<string>()
    for (const root of this.asyncRootMap.values()) roots.add(root)
    for (const rule of this.asyncRules) {
      for (const root of rule.roots) roots.add(root)
    }
    return Array.from(roots)
  }

  apply (compiler?: Compiler) {
    this.assertConfiguredAsyncRootsWithinArtifactDir()
    if (compiler && !this.appliedCompilers.has(compiler)) {
      this.appliedCompilers.add(compiler)
      compiler.hooks.compilation.tap(PLUGIN_NAME, (compilation: any) => {
        if (this.isChildCompilation(compilation)) return
        this.currentCompilation = compilation
        this.asyncModuleCache = new WeakMap()
        this.asyncModuleSourceRootCache = new WeakMap()
        this.asyncChunkRootCache = new WeakMap()
        this.asyncChunkSourceRoots = new Map()
        this.usedAsyncRoots = new Set()
        this.styleConsumers = new WeakMap()
        this.asyncChunkConsumers = new Map()
        this.asyncDependencyRuleCache = new WeakMap()
        this.asyncCrossTargetsCache = new WeakMap()
        this.reportedSharedRuleConflicts = new Set()
        this.conflictingRuleModules = new WeakSet()
        this.compilationPageEntryModules = null
        this.compilationPageCache = new WeakMap()
        this.regularSplitChunkCache = new WeakMap()
        this.unnamedChunkKeys = new WeakMap()
        this.unnamedChunkKeySeq = 0
      })
      this.setupAsyncBabel(compiler)
      this.setupAsyncChunkOptimization(compiler)
      this.setupAsyncChunkRuntime(compiler)
      this.setupAsyncChunkAssetExtraction(compiler)
    }

    // 规则配置在 watch 下每次 apply 都会 refresh，
    // 必须同步重建 splitChunks cache groups，避免闭包持有旧 rule 对象。
    if (compiler) this.setupAsyncSplitChunks(compiler)

    if (!this.miniHooksApplied) {
      this.miniHooksApplied = true
      this.setupSubPackageRegistration()
    }
  }

  private setupAsyncBabel (compiler: Compiler) {
    compiler.hooks.compilation.tap(PLUGIN_NAME, (_compilation, { normalModuleFactory }) => {
      if (this.isChildCompilation(_compilation)) return
      normalModuleFactory.hooks.afterResolve.tap(PLUGIN_NAME, data => {
        if (!this.isEnabled()) return
        const { loaders } = data.createData
        if (!loaders) return

        let stamped = false
        for (const [index, loader] of loaders.entries()) {
          if (!/(^|[/\\])babel-loader([/\\]|$)/.test(loader.loader)) continue
          const options = loader.options
          // 仅处理对象 options；string options（inline query 形式）展开会产出
          // 字符索引对象，属于无效配置，直接跳过。
          if (!options || typeof options !== 'object') continue
          // 只为当前 compiler 传递 caller，不修改共享 loader 配置或用户 Babel 配置。
          loaders[index] = {
            ...loader,
            // 对象 options 默认按 rule path 生成稳定 ident，request 中序列化为
            // `loader??ident`；不区分 ident 时两种模式共享同一模块缓存键。
            ident: `${loader.ident ? `${loader.ident}|` : ''}taro-async-subpackage`,
            options: {
              ...options,
              caller: { ...options.caller, taroAsyncSubPackage: true },
            },
          }
          stamped = true
        }

        if (!stamped) return
        // NormalModule.identifier() 直接使用 createData.request，而 request 在 resolve
        // 阶段已用 stringifyLoadersAndResource 生成（afterResolve 之前），仅修改 loaders
        // 或 ident 不会改变 identifier。异步分包模块与普通模块会因此共享同一模块缓存键，
        // 两种 Babel 模式（保留 import() vs 转换为 require()）会相互污染。
        // 按 loaderToIdent 的序列化规则重算 request，使异步模式获得独立 identifier。
        data.createData.request = `${loaders
          .map(loader => {
            if (loader.options && typeof loader.options === 'object' && loader.ident) {
              return `${loader.loader}??${loader.ident}`
            }
            if (loader.options) {
              return `${loader.loader}?${typeof loader.options === 'string' ? loader.options : JSON.stringify(loader.options)}`
            }
            return loader.loader
          })
          .join('!')}!${data.createData.resource}`
      })
    })
  }

  // ==================== Async SplitChunks ====================

  // 此处直接改写共享的 compiler.options.optimization.splitChunks.cacheGroups，
  // 生效前提是 SplitChunksPlugin 在其 normalizeCacheGroups 阶段（compiler.thisCompilation 前）
  // 读取并且引用同一组对象；webpack 升级时请确认该读取时机没有发生变化，
  // 并顺带核对 SplitChunksPlugin README 中 cacheGroups 归一化文档。
  shouldExcludeFromSyncSplitChunks (module: any, context?: any): boolean {
    const effectiveContext = context?.chunkGraph
      ? context
      : {
        chunkGraph: context?.chunkGraph || this.currentCompilation?.chunkGraph,
        moduleGraph: context?.moduleGraph || this.currentCompilation?.moduleGraph,
      }
    return this.isPureAsyncSubPackageModule(module, effectiveContext)
  }

  private setupAsyncSplitChunks (compiler: Compiler) {
    guardSplitChunksCacheGroups(compiler, (module, context) => this.shouldExcludeFromSyncSplitChunks(module, context))

    const splitChunks = compiler.options.optimization?.splitChunks
    // 纯规则模式没有 sourceRoot -> asyncRoot 映射，legacy 共享 cache group 不做事，直接跳过。
    if (splitChunks && splitChunks !== false && this.asyncRules.length === 0 && typeof splitChunks.cacheGroups !== 'function') {
      const cacheGroups = splitChunks.cacheGroups || {}
      ;(cacheGroups as any).asyncSubPackage = {
        chunks: 'async',
        minChunks: 2,
        minSize: 0,
        priority: 20,
        enforce: true,
        name: (_module: any, chunks: any[]) => {
          const asyncRoot = getAsyncRootFromChunks(chunks, this.asyncRootMap)
          if (!asyncRoot) return false
          return createAsyncSplitChunkName(asyncRoot, chunks)
        },
        test: (module: any, context: any) => this.isAsyncSubPackageModule(module, context),
      }
      splitChunks.cacheGroups = cacheGroups
    }

    // 内置 SplitChunksPlugin 已在 webpack(options) 构造阶段固化 cacheGroups 键集合，
    // 新增的共享异步分包规则必须通过独立 SplitChunksPlugin 实例挂到 optimizeChunks（stage 10）才能生效，
    // 且即使用户显式关闭 optimization.splitChunks = false 仍应独立运行。
    this.applySharedAsyncSplitChunksPlugin(compiler)
  }

  private applySharedAsyncSplitChunksPlugin (compiler: Compiler) {
    const SplitChunksPlugin = compiler.webpack?.optimize?.SplitChunksPlugin
    if (!SplitChunksPlugin) return

    const sharedRules = this.getSharedAsyncRules()
    const regularRules = this.getRegularAsyncRules()
    const sharedCacheGroups: Record<string, any> = {
      default: false,
      defaultVendors: false,
    }
    for (const rule of sharedRules) {
      const cacheGroup: Record<string, any> = {
        chunks: 'async',
        // matchesSharedAsyncCacheGroup 已按 crossTargetCount >= rule.minChunks 做语义过滤，
        // 这里设为 1 以支持单个跨页 direct import() chunk 内按 rules 拆分，以及嵌套动态 import() 共享抽离。
        minChunks: 1,
        minSize: rule.minSize ?? 0,
        minRemainingSize: 0,
        maxAsyncRequests: Infinity,
        maxInitialRequests: Infinity,
        priority: rule.priority,
        idHint: `${SHARED_ASYNC_CHUNK_HINT_PREFIX}${rule.index}`,
        reuseExistingChunk: true,
        test: (module: any, context: any) => this.matchesSharedAsyncCacheGroup(rule, module, context),
      }
      if (rule.maxSize != null) {
        // 将共享规则的 maxSize 同步透传给 SplitChunksPlugin，避免超大共享模块合集被打成单个超限 chunk 导致无法装箱。
        cacheGroup.maxSize = rule.maxSize
      }
      sharedCacheGroups[`${SHARED_ASYNC_CACHE_GROUP_PREFIX}${rule.index}`] = cacheGroup
    }
    for (const rule of regularRules) {
      const cacheGroup: Record<string, any> = {
        chunks: 'async',
        minChunks: 1,
        minSize: 0,
        minRemainingSize: 0,
        maxAsyncRequests: Infinity,
        maxInitialRequests: Infinity,
        priority: rule.priority,
        idHint: `${REGULAR_ASYNC_CHUNK_HINT_PREFIX}${rule.index}`,
        reuseExistingChunk: true,
        test: (module: any, context: any) => this.matchesRegularAsyncCacheGroup(rule, module, context),
      }
      if (rule.maxSize != null) {
        cacheGroup.maxSize = rule.maxSize
      }
      sharedCacheGroups[`${REGULAR_ASYNC_CACHE_GROUP_PREFIX}${rule.index}`] = cacheGroup
    }

    const pluginOptions = {
      chunks: 'async',
      minSize: 0,
      minRemainingSize: 0,
      maxAsyncRequests: Infinity,
      maxInitialRequests: Infinity,
      cacheGroups: sharedCacheGroups,
    }
    const existing = this.sharedSplitChunksPlugins.get(compiler)
    if (existing) {
      existing.options = new SplitChunksPlugin(pluginOptions).options
      return
    }
    if (sharedRules.length === 0 && regularRules.length === 0) return

    const plugin = new SplitChunksPlugin(pluginOptions)
    this.sharedSplitChunksPlugins.set(compiler, plugin)
    plugin.apply(compiler)
  }

  private getCachedAsyncRootForModule (module: any, context: any): string | null | undefined {
    if (!module) return undefined
    if (this.asyncModuleCache.has(module)) return this.asyncModuleCache.get(module)
    // getAsyncRootForModule 内部会主动写入 cache（包括递归路径上遇到的所有 module）。
    return getAsyncRootForModule(module, this.miniPlugin.options.sourceDir, this.asyncRootMap, context?.moduleGraph, undefined, this.asyncModuleCache)
  }

  private hasMinChunksRules (): boolean {
    return this.asyncRules.some(rule => rule.minChunks != null)
  }

  private isDirectlyDynamicallyImported (module: any, moduleGraph: any, chunkGraph?: any): boolean {
    if (!module || !moduleGraph?.getIncomingConnections) return false
    for (const connection of moduleGraph.getIncomingConnections(module)) {
      if (connection?.isActive?.(undefined) === false) continue
      const dep = connection?.dependency
      if (!dep) continue
      const block = moduleGraph.getParentBlock?.(dep)
      if (!block || block === connection.originModule) continue
      if (block.constructor?.name === 'AsyncDependenciesBlock' || chunkGraph?.getBlockChunkGroup?.(block)) {
        return true
      }
    }
    return false
  }

  private isLegacyRuleAllowedModule (module: any, moduleGraph?: any, chunkGraph?: any): boolean {
    if (this.isStyleModule(module)) return false
    const resource = getModuleResource(module)
    if (REG_SCRIPTS.test(resource)) return true
    if (!isJavaScriptModule(module) && !isJsonModule(module)) return false
    const rule = this.resolveFileRuleByDependency(module, moduleGraph)
    if (!rule) return false
    if (this.isDirectlyDynamicallyImported(module, moduleGraph, chunkGraph)) return true

    // 同一目标内静态共享的 CJS/JSON 仍允许进入 common，只有跨目标的依赖需要单独拆包。
    const target = this.getRuleTargetKey(rule)
    for (const issuer of this.getModuleIssuers(module, moduleGraph)) {
      const owner = this.resolveFileRuleByDependency(issuer, moduleGraph)
      if (owner && this.getRuleTargetKey(owner) !== target) return true
    }
    return false
  }

  private isAsyncSubPackageModule (module: any, context: any): boolean {
    if (!this.isEnabled()) return false
    if (this.asyncRules.length > 0) {
      if (!this.isPureAsyncModule(module, context)) return false
      const moduleGraph = context?.moduleGraph || this.currentCompilation?.moduleGraph
      const chunkGraph = context?.chunkGraph || this.currentCompilation?.chunkGraph
      return this.hasMinChunksRules()
        ? (isJavaScriptModule(module) || isJsonModule(module) || this.isStyleModule(module))
        : this.isLegacyRuleAllowedModule(module, moduleGraph, chunkGraph)
    }
    if (!isJavaScriptModule(module)) return false
    const asyncRoot = this.getCachedAsyncRootForModule(module, context)
    return Boolean(asyncRoot)
  }

  private isPureAsyncModule (module: any, context: any): boolean {
    const chunks = Array.from(context?.chunkGraph?.getModuleChunksIterable?.(module) || [])
    if (chunks.length === 0) return false
    return chunks.every((chunk: any) => !chunk.canBeInitial?.())
  }

  private isPureAsyncSubPackageModule (module: any, context: any): boolean {
    // 规则模式下 isAsyncSubPackageModule 已等价 isPureAsyncModule，避免重复求值。
    if (this.asyncRules.length > 0) return this.isAsyncSubPackageModule(module, context)
    if (!this.isAsyncSubPackageModule(module, context)) return false
    return this.isPureAsyncModule(module, context)
  }

  private isStyleModule (module: any): boolean {
    const moduleType = module?.type || ''
    if (moduleType.startsWith('css')) return true
    return REG_STYLE.test(getModuleResource(module))
  }

  private isConcatenatedModule (module: any): boolean {
    return module?.constructor?.name === 'ConcatenatedModule'
  }

  /** 递归展开 production scope hoisting 产生的 ConcatenatedModule，避免内部模块漏检。 */
  private collectRuleRelevantModules (module: any, out: any[], moduleGraph?: any, chunkGraph?: any): void {
    if (!module) return
    if (this.isConcatenatedModule(module)) {
      const innerList = Array.from((module as any).modules || []) as any[]
      for (const item of innerList) {
        this.collectRuleRelevantModules(item?.module ?? item, out, moduleGraph, chunkGraph)
      }
      return
    }
    if (this.hasMinChunksRules()) {
      if (isJavaScriptModule(module) || isJsonModule(module) || this.isStyleModule(module)) out.push(module)
    } else if (this.isStyleModule(module) || this.isLegacyRuleAllowedModule(module, moduleGraph, chunkGraph)) {
      out.push(module)
    }
  }

  private getModuleSourceResource (module: any): string | null {
    const resource = getModuleResource(module)
    if (!resource) return null
    return getSourceRelativePath(resource, this.miniPlugin.options.sourceDir)
  }

  private getRegularAsyncRules (): NormalizedAsyncSubPackageRule[] {
    return this.asyncRules.filter(rule => rule.minChunks == null)
  }

  private getSharedAsyncRules (): NormalizedAsyncSubPackageRule[] {
    return this.asyncRules.filter(rule => (rule.minChunks ?? 0) >= 2)
  }

  private getFallbackAsyncRules (): NormalizedAsyncSubPackageRule[] {
    return this.asyncRules.filter(rule => rule.minChunks === 1)
  }

  private resolveFileRuleForModule (module: any, compilation?: any): NormalizedAsyncSubPackageRule | null {
    const regularRules = this.getRegularAsyncRules()
    if (!regularRules.length) return null
    const matchPaths = getModuleMatchPaths(module, this.miniPlugin.options.sourceDir)
    if (!matchPaths.length) return null
    try {
      return resolveAsyncSubPackageRule(regularRules, matchPaths)
    } catch (error) {
      const targetCompilation = compilation || this.currentCompilation
      if (!targetCompilation) throw error
      const message = error instanceof Error ? error.message : String(error)
      const pairMatch = message.match(/同时命中规则 ([\d、]+)/)
      const conflictKey = `regular-conflict:${pairMatch ? pairMatch[1] : message}`
      this.conflictingRuleModules.add(module)
      this.reportSharedRuleConflict(conflictKey, error, targetCompilation)
      return null
    }
  }

  private reportSharedRuleConflict (conflictKey: string, error: unknown, compilation?: any): void {
    const targetCompilation = compilation || this.currentCompilation
    const message = error instanceof Error ? error.message : String(error)
    if (!this.reportedSharedRuleConflicts.has(conflictKey)) {
      this.reportedSharedRuleConflicts.add(conflictKey)
      targetCompilation?.errors?.push(error instanceof Error ? error : new Error(message))
    }
  }

  private getMatchingSharedRulesForModule (
    module: any,
    crossTargetCount: number
  ): { rules: NormalizedAsyncSubPackageRule[], matchPaths: string[] } {
    const eligibleRules = this.getSharedAsyncRules().filter(rule => (rule.minChunks ?? Infinity) <= crossTargetCount)
    if (!eligibleRules.length) return { rules: [], matchPaths: [] }
    const matchPaths = getModuleMatchPaths(module, this.miniPlugin.options.sourceDir)
    if (!matchPaths.length) return { rules: [], matchPaths: [] }
    const rules = eligibleRules
      .filter(rule => matchesRuleConditionsForCandidates(rule, matchPaths))
      .sort((a, b) => b.priority - a.priority || a.index - b.index)
    return { rules, matchPaths }
  }

  private hasPriorityTierConflict (
    priority: number,
    matchedRules: NormalizedAsyncSubPackageRule[],
    matchPaths: string[],
    compilation?: any
  ): boolean {
    const samePriority = matchedRules.filter(item => item.priority === priority)
    if (samePriority.length <= 1) return false
    const firstKey = this.getRuleTargetKey(samePriority[0])
    const conflicting = samePriority.some(item => this.getRuleTargetKey(item) !== firstKey)
    if (!conflicting) return false
    const conflictKey = `shared-conflict:${samePriority.map(item => item.index).sort((a, b) => a - b).join(',')}`
    this.reportSharedRuleConflict(conflictKey, new Error(
      `[taro asyncSubPackage] 文件 "${matchPaths[0]}" 同时命中规则 ${samePriority.map(item => item.index + 1).join('、')}，` +
      '最高 priority 并列但目标配置不同，请调整 priority 或统一 root'
    ), compilation)
    return true
  }

  /**
   * 统一计算模块沿异步 issuer 链可达的跨异步分包目标集合：
   * - 命中常规异步分包规则的节点立即收敛为 `regular:<targetKey>`；
   * - 未命中任何常规规则但直达业务页面/组件入口的节点收敛为 `consumer:<packageRoot>`；
   * - 通过 Tarjan SCC 合并所有外部 issuer 的目标集，避免“常规 + 未匹配/兜底消费方混用”时误短路漏计。
   */
  private getReachableAsyncTargets (module: any, moduleGraph: any, compilation?: any): Set<string> {
    if (!module) return new Set()
    const cached = this.asyncCrossTargetsCache.get(module)
    if (cached) return cached

    const comp = compilation || this.currentCompilation
    const pageEntryModules = comp ? this.getCachedPageEntryModules(comp) : new Map<any, string>()

    let nextIndex = 0
    const indices = new Map<any, number>()
    const lowlink = new Map<any, number>()
    const onStack = new Set<any>()
    const stack: any[] = []

    const strongConnect = (current: any) => {
      if (this.asyncCrossTargetsCache.has(current)) return

      const direct = this.resolveFileRuleForModule(current, comp)
      if (this.conflictingRuleModules.has(current)) {
        this.asyncCrossTargetsCache.set(current, new Set())
        return
      }
      if (direct) {
        this.asyncCrossTargetsCache.set(current, new Set([`regular:${this.getRuleTargetKey(direct)}`]))
        return
      }
      const directPage = pageEntryModules.get(current)
      if (directPage) {
        this.asyncCrossTargetsCache.set(current, new Set([`consumer:${this.getConsumerPackageRoot(directPage)}`]))
        return
      }

      const currentIndex = nextIndex++
      indices.set(current, currentIndex)
      lowlink.set(current, currentIndex)
      stack.push(current)
      onStack.add(current)

      for (const issuerModule of this.getModuleIssuers(current, moduleGraph)) {
        if (this.asyncCrossTargetsCache.has(issuerModule)) continue
        const issuerDirect = this.resolveFileRuleForModule(issuerModule, comp)
        if (this.conflictingRuleModules.has(issuerModule)) {
          this.asyncCrossTargetsCache.set(issuerModule, new Set())
          continue
        }
        if (issuerDirect) {
          this.asyncCrossTargetsCache.set(issuerModule, new Set([`regular:${this.getRuleTargetKey(issuerDirect)}`]))
          continue
        }
        const issuerDirectPage = pageEntryModules.get(issuerModule)
        if (issuerDirectPage) {
          this.asyncCrossTargetsCache.set(issuerModule, new Set([`consumer:${this.getConsumerPackageRoot(issuerDirectPage)}`]))
          continue
        }
        if (!indices.has(issuerModule)) {
          strongConnect(issuerModule)
          lowlink.set(current, Math.min(lowlink.get(current)!, lowlink.get(issuerModule)!))
        } else if (onStack.has(issuerModule)) {
          lowlink.set(current, Math.min(lowlink.get(current)!, indices.get(issuerModule)!))
        }
      }

      if (lowlink.get(current) === indices.get(current)) {
        const scc: any[] = []
        while (stack.length > 0) {
          const node = stack.pop()!
          onStack.delete(node)
          scc.push(node)
          if (node === current) break
        }

        const sccSet = new Set(scc)
        const targets = new Set<string>()
        for (const node of scc) {
          for (const issuerModule of this.getModuleIssuers(node, moduleGraph)) {
            if (sccSet.has(issuerModule)) continue
            const issuerTargets = this.asyncCrossTargetsCache.get(issuerModule)
            if (issuerTargets) {
              for (const key of issuerTargets) targets.add(key)
            }
          }
        }

        for (const node of scc) {
          this.asyncCrossTargetsCache.set(node, targets)
        }
      }
    }

    strongConnect(module)
    return this.asyncCrossTargetsCache.get(module) || new Set()
  }

  private getCachedPageEntryModules (compilation: any): Map<any, string> {
    if (!this.compilationPageEntryModules) {
      this.compilationPageEntryModules = this.getPageEntryModules(compilation)
    }
    return this.compilationPageEntryModules
  }

  private getConsumerPackageRoot (pagePath: string): string {
    const normalized = normalizePackagePath(pagePath)
    const appConfig: any = this.miniPlugin.appConfig || {}
    for (const subPackage of (appConfig.subPackages || appConfig.subpackages || [])) {
      if (!subPackage?.root) continue
      const subRoot = normalizePackagePath(subPackage.root)
      if (normalized === subRoot || normalized.startsWith(`${subRoot}/`)) {
        return `subpkg:${subRoot}`
      }
    }
    const components: string[] = appConfig.components || []
    if (components.some(comp => typeof comp === 'string' && normalizePackagePath(comp) === normalized)) {
      return `comp:${normalized}`
    }
    return 'main'
  }

  /**
   * 计算模块的跨异步分包复用数（兼容常规异步分包、直接页面/组件消费及两者混用场景）。
   */
  private getCrossAsyncTargetCount (module: any, moduleGraph: any, compilation?: any): number {
    return this.getReachableAsyncTargets(module, moduleGraph, compilation).size
  }

  private getAsyncChunkRootModules (
    chunk: any,
    chunkGraph: any,
    moduleGraph: any,
    allChunkModules: Set<any>
  ): any[] {
    const roots = new Set<any>()
    const visitedBlocks = new Set<any>()

    const collectFromBlocks = (blocks: Iterable<any> | undefined, targetGroup: any) => {
      if (!blocks) return
      for (const block of blocks) {
        if (!block || visitedBlocks.has(block)) continue
        visitedBlocks.add(block)
        if (chunkGraph?.getBlockChunkGroup?.(block) === targetGroup) {
          for (const dep of block.dependencies || []) {
            const targetModule = moduleGraph?.getModule?.(dep)
            if (targetModule && allChunkModules.has(targetModule)) {
              roots.add(targetModule)
            }
          }
        }
        collectFromBlocks(block.blocks, targetGroup)
      }
    }

    for (const group of chunk.groupsIterable || []) {
      for (const origin of group.origins || []) {
        const originModule = origin?.module || origin?.originModule
        if (originModule?.blocks) {
          collectFromBlocks(originModule.blocks, group)
        }
      }
    }

    return Array.from(roots)
  }

  private canResidualMatchFallback (
    residualAllModules: any[],
    residualRelevantModules: any[],
    chunkRootModules: any[],
    moduleGraph: any,
    compilation?: any
  ): boolean {
    const fallbackRules = this.getFallbackAsyncRules()
    if (fallbackRules.length === 0 || residualRelevantModules.length === 0) return false

    const residualHasJs = residualRelevantModules.some(m => isJavaScriptModule(m) || isJsonModule(m))
    let residualJsSize = 0
    for (const mod of residualAllModules) {
      if (String(mod?.type || '').startsWith('css')) continue
      if (typeof mod?.size === 'function') residualJsSize += mod.size() || 0
    }

    const eligibleFallbackRules = fallbackRules.filter(rule => {
      if (residualHasJs && residualJsSize < (rule.minSize ?? 0)) return false
      if (!rule.exclude) return true
      return !residualAllModules.some(mod =>
        matchesCandidates(rule.exclude!, getModuleMatchPaths(mod, this.miniPlugin.options.sourceDir))
      )
    })
    if (eligibleFallbackRules.length === 0) return false

    const residualAllSet = new Set(residualAllModules)
    const residualRelevantSet = new Set(residualRelevantModules)
    const directRoots = chunkRootModules.filter(mod => residualRelevantSet.has(mod))
    const originRoots = directRoots.length > 0
      ? directRoots
      : residualRelevantModules.filter(mod => {
        const origins = this.getActiveIncomingOrigins(mod, moduleGraph)
        return origins.length === 0 || origins.some(origin => !residualAllSet.has(origin))
      })
    const candidates = originRoots.length > 0 ? originRoots : residualRelevantModules

    let matched: NormalizedAsyncSubPackageRule | null = null
    for (const candidate of candidates) {
      const matchPaths = getModuleMatchPaths(candidate, this.miniPlugin.options.sourceDir)
      if (!matchPaths.length) return false
      let rule: NormalizedAsyncSubPackageRule | null = null
      try {
        rule = resolveAsyncSubPackageRule(eligibleFallbackRules, matchPaths)
      } catch (error) {
        const targetCompilation = compilation || this.currentCompilation
        if (targetCompilation) {
          const message = error instanceof Error ? error.message : String(error)
          const pairMatch = message.match(/同时命中规则 ([\d、]+)/)
          const conflictKey = `fallback-conflict:${pairMatch ? pairMatch[1] : message}`
          this.conflictingRuleModules.add(candidate)
          this.reportSharedRuleConflict(conflictKey, error, targetCompilation)
        }
        return false
      }
      if (!rule) return false
      if (matched && this.getRuleTargetKey(matched) !== this.getRuleTargetKey(rule)) return false
      matched = rule
    }
    return Boolean(matched)
  }

  private classifyRegularSplitChunkModules (
    relevantModules: any[],
    moduleGraph: any,
    context: any,
    compilation: any
  ) {
    const pureRegularTargets = new Set<string>()
    const targetMinRuleIndex = new Map<string, number>()
    const extractableRegularModules = new Set<any>()
    const extractableSharedModules = new Set<any>()
    const unmanagedResidualSources = new Set<any>()
    const nonPureAsyncRegularTargets = new Set<string>()
    let hasNonPureAsyncUnmanagedSource = false
    let hasConflict = false

    for (const item of relevantModules) {
      const rule = this.resolveFileRuleByDependency(item, moduleGraph)
      if (this.conflictingRuleModules.has(item)) {
        hasConflict = true
        break
      }
      const isPureAsync = this.isPureAsyncModule(item, context)
      if (rule) {
        const targetKey = this.getRuleTargetKey(rule)
        if (isPureAsync) {
          pureRegularTargets.add(targetKey)
          extractableRegularModules.add(item)
          const prevIdx = targetMinRuleIndex.get(targetKey)
          if (prevIdx === undefined || rule.index < prevIdx) {
            targetMinRuleIndex.set(targetKey, rule.index)
          }
        } else {
          nonPureAsyncRegularTargets.add(targetKey)
        }
        continue
      }
      if (!isPureAsync) {
        if (rule === null) hasNonPureAsyncUnmanagedSource = true
        continue
      }

      const targets = this.getReachableAsyncTargets(item, moduleGraph, compilation)
      if (this.conflictingRuleModules.has(item)) {
        hasConflict = true
        break
      }
      const directDynamicEntry = isPureAsync && this.isDirectlyDynamicallyImported(item, moduleGraph, context?.chunkGraph || compilation?.chunkGraph)
      if (targets.size >= 2) {
        const { rules: matchedShared, matchPaths } = this.getMatchingSharedRulesForModule(item, targets.size)
        if (matchedShared.length > 0) {
          const belowMinSize = compilation
            ? this.isBelowMatchedSharedRuleMinSize(item, targets, relevantModules, compilation)
            : false
          if (belowMinSize && !directDynamicEntry) {
            // 未达共享规则 minSize 的私有依赖继续内联在所属锚点分包中；无常规归属的动态入口仍需参与兜底判断。
            continue
          }
          if (!belowMinSize) {
            if (!compilation && this.hasPriorityTierConflict(matchedShared[0].priority, matchedShared, matchPaths, compilation)) {
              hasConflict = true
              break
            }
            extractableSharedModules.add(item)
            continue
          }
        }
      }
      if (rule === null || (rule === undefined && directDynamicEntry)) {
        unmanagedResidualSources.add(item)
      }
    }

    return {
      pureRegularTargets,
      targetMinRuleIndex,
      extractableRegularModules,
      extractableSharedModules,
      unmanagedResidualSources,
      nonPureAsyncRegularTargets,
      hasNonPureAsyncUnmanagedSource,
      hasConflict,
    }
  }

  private resolveRegularSplitAnchorTargetKey (
    chunkRootModules: any[],
    moduleGraph: any,
    context: any
  ): string | null {
    if (chunkRootModules.length === 0) return null
    if (chunkRootModules.some(rootMod => !this.isPureAsyncModule(rootMod, context))) return null

    let bestAnchorRule: NormalizedAsyncSubPackageRule | null = null
    for (const rootMod of chunkRootModules) {
      const rootRule = this.resolveFileRuleByDependency(rootMod, moduleGraph)
      if (!rootRule || !this.isPureAsyncModule(rootMod, context)) continue
      if (
        !bestAnchorRule ||
        rootRule.priority > bestAnchorRule.priority ||
        (rootRule.priority === bestAnchorRule.priority && rootRule.index < bestAnchorRule.index)
      ) {
        bestAnchorRule = rootRule
      }
    }
    return bestAnchorRule ? this.getRuleTargetKey(bestAnchorRule) : null
  }

  private getRegularSplitDecision (chunk: any, context: any): RegularSplitDecision {
    if (!chunk || chunk.hasRuntime?.() || chunk.canBeInitial?.()) return NO_REGULAR_SPLIT
    if (this.regularSplitChunkCache.has(chunk)) return this.regularSplitChunkCache.get(chunk)!

    const chunkGraph = context?.chunkGraph || this.currentCompilation?.chunkGraph
    const moduleGraph = context?.moduleGraph || this.currentCompilation?.moduleGraph
    const compilation = this.currentCompilation
    if (!chunkGraph || !moduleGraph) return NO_REGULAR_SPLIT

    const allChunkModules = this.collectAllChunkModules(chunk, chunkGraph)
    const relevantModules: any[] = []
    for (const mod of chunkGraph.getChunkModulesIterable(chunk)) {
      this.collectRuleRelevantModules(mod, relevantModules, moduleGraph, chunkGraph)
    }
    if (relevantModules.length === 0) {
      this.regularSplitChunkCache.set(chunk, NO_REGULAR_SPLIT)
      return NO_REGULAR_SPLIT
    }

    const {
      pureRegularTargets,
      targetMinRuleIndex,
      extractableRegularModules,
      extractableSharedModules,
      unmanagedResidualSources,
      nonPureAsyncRegularTargets,
      hasNonPureAsyncUnmanagedSource,
      hasConflict,
    } = this.classifyRegularSplitChunkModules(relevantModules, moduleGraph, context, compilation)

    if (hasConflict || hasNonPureAsyncUnmanagedSource) {
      this.regularSplitChunkCache.set(chunk, BLOCKED_REGULAR_SPLIT)
      return BLOCKED_REGULAR_SPLIT
    }
    if (pureRegularTargets.size === 0) {
      this.regularSplitChunkCache.set(chunk, NO_REGULAR_SPLIT)
      return NO_REGULAR_SPLIT
    }

    const chunkRootModules = this.getAsyncChunkRootModules(chunk, chunkGraph, moduleGraph, allChunkModules)

    let result: RegularSplitDecision
    if (unmanagedResidualSources.size > 0) {
      if (nonPureAsyncRegularTargets.size > 0) {
        result = BLOCKED_REGULAR_SPLIT
      } else {
        // 只要存在未归属残余源码（即使 chunk 根节点命中常规规则），就不能把锚点常规模块留在原 chunk，
        // 必须评估残余模块是否能整体命中兜底规则（minChunks: 1），命中时抽离全部常规目标，否则拒绝拆分。
        const residualAllModules = Array.from(allChunkModules).filter(
          mod => !extractableRegularModules.has(mod) && !extractableSharedModules.has(mod)
        )
        const residualRelevantModules = relevantModules.filter(
          mod => !extractableRegularModules.has(mod) && !extractableSharedModules.has(mod)
        )
        result = this.canResidualMatchFallback(
          residualAllModules,
          residualRelevantModules,
          chunkRootModules,
          moduleGraph,
          compilation
        )
          ? { splitTargets: new Set(pureRegularTargets), blocked: false }
          : BLOCKED_REGULAR_SPLIT
      }
    } else {
      const anchorTargetKey = this.resolveRegularSplitAnchorTargetKey(
        chunkRootModules,
        moduleGraph,
        context
      )
      if (anchorTargetKey !== null) {
        if (Array.from(nonPureAsyncRegularTargets).some(key => key !== anchorTargetKey)) {
          result = BLOCKED_REGULAR_SPLIT
        } else if (pureRegularTargets.size > 1) {
          const splitTargets = new Set(pureRegularTargets)
          splitTargets.delete(anchorTargetKey)
          result = { splitTargets, blocked: false }
        } else {
          result = NO_REGULAR_SPLIT
        }
      } else if (nonPureAsyncRegularTargets.size > 0) {
        result = BLOCKED_REGULAR_SPLIT
      } else if (pureRegularTargets.size <= 1) {
        result = NO_REGULAR_SPLIT
      } else {
        let fallbackAnchor: string | null = null
        let bestIndex = Infinity
        for (const targetKey of pureRegularTargets) {
          const idx = targetMinRuleIndex.get(targetKey) ?? Infinity
          if (idx < bestIndex) {
            bestIndex = idx
            fallbackAnchor = targetKey
          }
        }
        const splitTargets = new Set(pureRegularTargets)
        if (fallbackAnchor !== null) splitTargets.delete(fallbackAnchor)
        result = { splitTargets, blocked: false }
      }
    }

    this.regularSplitChunkCache.set(chunk, result)
    return result
  }

  private matchesRegularAsyncCacheGroup (rule: NormalizedAsyncSubPackageRule, module: any, context: any): boolean {
    if (!this.isEnabled()) return false
    if (!isJavaScriptModule(module) && !isJsonModule(module) && !this.isStyleModule(module)) return false
    if (!this.isPureAsyncModule(module, context)) return false
    const resolvedRule = this.resolveFileRuleByDependency(module, context?.moduleGraph)
    if (!resolvedRule || resolvedRule.index !== rule.index) return false
    const targetKey = this.getRuleTargetKey(resolvedRule)
    const chunks = Array.from(context?.chunkGraph?.getModuleChunksIterable?.(module) || [])
    // SplitChunksPlugin 按模块粒度从所有包含它的异步 chunk 中抽离；
    // 只要任一包含该模块的 chunk 存在阻断混包，就拒绝抽离，避免顺带掏空另一侧并掩盖混包报错。
    let shouldExtract = false
    for (const chunk of chunks) {
      const decision = this.getRegularSplitDecision(chunk, context)
      if (decision.blocked) return false
      if (decision.splitTargets.has(targetKey)) shouldExtract = true
    }
    return shouldExtract
  }

  private matchesSharedAsyncCacheGroup (rule: NormalizedAsyncSubPackageRule, module: any, context: any): boolean {
    if (!this.isEnabled()) return false
    if (!isJavaScriptModule(module) && !isJsonModule(module) && !this.isStyleModule(module)) return false
    if (!this.isPureAsyncModule(module, context)) return false
    const crossTargetCount = this.getCrossAsyncTargetCount(module, context?.moduleGraph)
    if (this.conflictingRuleModules.has(module)) return false
    if (crossTargetCount < (rule.minChunks ?? 2)) return false
    const { rules: matchedRules, matchPaths } = this.getMatchingSharedRulesForModule(module, crossTargetCount)
    if (!matchedRules.includes(rule)) return false
    // SplitChunksPlugin 阶段尚无最终 chunk 体积，仅在最高 priority 层存在多个 minSize <= 0 规则时提前拦截冲突；
    // 含 minSize 门槛的并列规则交由 assignAsyncChunksByRules 阶段按实际体积判定。
    const topPriority = matchedRules[0].priority
    const topTierUnconditional = matchedRules.filter(item => item.priority === topPriority && (item.minSize ?? 0) <= 0)
    if (topTierUnconditional.length > 1 && this.hasPriorityTierConflict(topPriority, topTierUnconditional, matchPaths)) return false
    return true
  }

  private getSharedRuleForChunk (chunk: any): NormalizedAsyncSubPackageRule | null {
    const hints: Iterable<string> | undefined = chunk?.idNameHints
    if (!hints) return null
    let best: NormalizedAsyncSubPackageRule | null = null
    for (const hint of hints) {
      if (!hint.startsWith(SHARED_ASYNC_CHUNK_HINT_PREFIX)) continue
      const ruleIndex = Number(hint.slice(SHARED_ASYNC_CHUNK_HINT_PREFIX.length))
      const found = this.asyncRules.find(rule => rule.index === ruleIndex && (rule.minChunks ?? 0) >= 2)
      if (!found) continue
      if (!best || found.priority > best.priority || (found.priority === best.priority && found.index < best.index)) {
        best = found
      }
    }
    return best
  }

  private getModuleChunkSetKey (module: any, chunkGraph: any): string {
    const chunks = Array.from(chunkGraph?.getModuleChunksIterable?.(module) || [])
    return chunks.map(chunk => this.getChunkKey(chunk)).sort().join('\u0000')
  }

  private getTierCandidateJsSize (
    rule: NormalizedAsyncSubPackageRule,
    targetChunkSetKey: string,
    relevantModules: any[],
    compilation: any
  ): number {
    let candidateJsSize = 0
    for (const candidate of relevantModules) {
      if (String(candidate?.type || '').startsWith('css')) continue
      if (this.getModuleChunkSetKey(candidate, compilation.chunkGraph) !== targetChunkSetKey) continue
      const candidateTargets = this.getReachableAsyncTargets(candidate, compilation.moduleGraph, compilation)
      if (candidateTargets.size < (rule.minChunks ?? 2)) continue
      const candidatePaths = getModuleMatchPaths(candidate, this.miniPlugin.options.sourceDir)
      if (!candidatePaths.length || !matchesRuleConditionsForCandidates(rule, candidatePaths)) continue
      if (typeof candidate.size === 'function') candidateJsSize += candidate.size() || 0
    }
    return candidateJsSize
  }

  private isSharedRuleSizeEligible (
    rule: NormalizedAsyncSubPackageRule,
    targetChunkSetKey: string,
    relevantModules: any[],
    compilation: any,
    sizeCache?: Map<string, number>
  ): boolean {
    const minSize = rule.minSize ?? 0
    if (minSize <= 0) return true
    const cacheKey = `${rule.index}\u0000${targetChunkSetKey}`
    let candidateJsSize = sizeCache?.get(cacheKey)
    if (candidateJsSize === undefined) {
      candidateJsSize = this.getTierCandidateJsSize(rule, targetChunkSetKey, relevantModules, compilation)
      sizeCache?.set(cacheKey, candidateJsSize)
    }
    return candidateJsSize >= minSize
  }

  private isBelowMatchedSharedRuleMinSize (
    module: any,
    targets: Set<string>,
    relevantModules: any[],
    compilation: any
  ): boolean {
    if (targets.size < 2) return false
    const { rules: matchedRules, matchPaths } = this.getMatchingSharedRulesForModule(module, targets.size)
    if (matchedRules.length === 0) return false

    const targetChunkSetKey = this.getModuleChunkSetKey(module, compilation.chunkGraph)
    const priorities = Array.from(new Set(matchedRules.map(rule => rule.priority)))
    for (const priority of priorities) {
      const tierRules = matchedRules.filter(rule => rule.priority === priority)
      const eligibleTierRules = tierRules.filter(rule =>
        this.isSharedRuleSizeEligible(rule, targetChunkSetKey, relevantModules, compilation)
      )
      if (eligibleTierRules.length === 0) continue
      if (this.hasPriorityTierConflict(priority, eligibleTierRules, matchPaths, compilation)) {
        return true
      }
      return false
    }
    return true
  }

  private resolveSharedRuleForChunkFallback (
    relevantModules: any[],
    compilation: any,
    hasJs: boolean
  ): NormalizedAsyncSubPackageRule | null {
    if (this.getSharedAsyncRules().length === 0) return null
    const sizeCache = new Map<string, number>()
    let matched: NormalizedAsyncSubPackageRule | null = null
    for (const module of relevantModules) {
      const crossTargetCount = this.getCrossAsyncTargetCount(module, compilation.moduleGraph, compilation)
      if (crossTargetCount < 2) return null
      const { rules: matchedRules, matchPaths } = this.getMatchingSharedRulesForModule(module, crossTargetCount)
      if (matchedRules.length === 0) return null
      const targetChunkSetKey = this.getModuleChunkSetKey(module, compilation.chunkGraph)
      const eligible = hasJs
        ? matchedRules.filter(rule => this.isSharedRuleSizeEligible(rule, targetChunkSetKey, relevantModules, compilation, sizeCache))
        : matchedRules
      if (eligible.length === 0) return null
      if (this.hasPriorityTierConflict(eligible[0].priority, eligible, matchPaths, compilation)) return null
      const sharedRule = eligible[0]
      if (matched && this.getRuleTargetKey(matched) !== this.getRuleTargetKey(sharedRule)) return null
      matched = sharedRule
    }
    return matched
  }

  private collectAllChunkModules (chunk: any, chunkGraph: any): Set<any> {
    const result = new Set<any>()
    const visit = (module: any) => {
      if (!module || result.has(module)) return
      result.add(module)
      if (this.isConcatenatedModule(module)) {
        const innerList = Array.from((module as any).modules || []) as any[]
        for (const item of innerList) {
          visit(item?.module ?? item)
        }
      }
    }
    for (const module of chunkGraph.getChunkModulesIterable(chunk)) {
      visit(module)
    }
    return result
  }

  private resolveFallbackRuleForChunk (
    chunk: any,
    relevantModules: any[],
    compilation: any,
    hasJs: boolean
  ): NormalizedAsyncSubPackageRule | null {
    const fallbackRules = this.getFallbackAsyncRules()
    if (fallbackRules.length === 0) return null

    // exclude 对 chunk 内全部模块（含 node_modules 与 asset/resource 等非脚本资源）生效；
    // minSize 仅过滤实际产出 JS/JSON 的 chunk（纯 CSS chunk 仍需重命名以完成样式回填，且不注册幽灵分包）。
    const allChunkModules = this.collectAllChunkModules(chunk, compilation.chunkGraph)
    const allChunkModuleList = Array.from(allChunkModules)
    const chunkJsSize = hasJs ? this.getChunkJsSize(chunk, compilation.chunkGraph) : 0
    const eligibleFallbackRules = fallbackRules.filter(rule => {
      if (hasJs && chunkJsSize < (rule.minSize ?? 0)) return false
      if (!rule.exclude) return true
      return !allChunkModuleList.some(module =>
        matchesCandidates(rule.exclude!, getModuleMatchPaths(module, this.miniPlugin.options.sourceDir))
      )
    })
    if (eligibleFallbackRules.length === 0) return null

    // test/include 针对 chunk 根模块（存在外部 issuer 或无 active issuer 的入口模块）匹配，
    // 使组件私有 CSS/SCSS 与 helper 自动跟随，不因样式扩展名被 test 过滤误拒。
    const directRoots = this.getAsyncChunkRootModules(chunk, compilation.chunkGraph, compilation.moduleGraph, allChunkModules)
      .filter(module => relevantModules.includes(module))
    const chunkRootModules = directRoots.length > 0
      ? directRoots
      : relevantModules.filter(module => {
        const origins = this.getActiveIncomingOrigins(module, compilation.moduleGraph)
        return origins.length === 0 || origins.some(origin => !allChunkModules.has(origin))
      })
    const candidates = chunkRootModules.length > 0 ? chunkRootModules : relevantModules

    let matched: NormalizedAsyncSubPackageRule | null = null
    for (const module of candidates) {
      const matchPaths = getModuleMatchPaths(module, this.miniPlugin.options.sourceDir)
      if (!matchPaths.length) return null
      const rule = resolveAsyncSubPackageRule(eligibleFallbackRules, matchPaths)
      if (!rule) return null
      if (matched && this.getRuleTargetKey(matched) !== this.getRuleTargetKey(rule)) {
        throw new Error(
          `[taro asyncSubPackage] 未命中常规规则的异步 chunk 同时命中了多个不同目标的兜底规则（minChunks: 1）：` +
          `${matched.index + 1}、${rule.index + 1}。请调整 priority 或统一 root。`
        )
      }
      matched = rule
    }
    return matched
  }

  private emitDuplicatedVendorWarning (compilation: any, duplicatedVendors: Map<string, number>) {
    const entries = Array.from(duplicatedVendors.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    const totalBytes = entries.reduce((sum, [, size]) => sum + size, 0)
    const preview = entries.slice(0, 5).map(([name]) => name).join('、')
    const suffix = entries.length > 5 ? ` 等共 ${entries.length} 个模块` : ''
    compilation.warnings.push(new compilation.compiler.webpack.WebpackError(
      `[${PLUGIN_NAME}] 检测到 ${entries.length} 个第三方模块（约 ${totalBytes} 字节）被多个异步分包重复打包：${preview}${suffix}。` +
      "建议增加共享异步分包规则（如 { minChunks: 2, root: 'async-shared' }）以消除冗余体积。"
    ))
  }

  private getRuleTargetKey (rule: NormalizedAsyncSubPackageRule): string {
    return `${[...rule.roots].sort().join('\u0000')}\u0000${rule.maxSize ?? ''}`
  }

  private getModuleIssuers (module: any, moduleGraph: any): Set<any> {
    const issuers = new Set<any>()
    const issuer = moduleGraph?.getIssuer?.(module)
    let hasInactiveIssuerConnection = false
    const incoming = moduleGraph?.getIncomingConnections?.(module)
    if (incoming) {
      for (const connection of incoming) {
        if (!connection?.originModule) continue
        if (connection.isActive?.(undefined) !== false) {
          issuers.add(connection.originModule)
        } else if (connection.originModule === issuer) {
          hasInactiveIssuerConnection = true
        }
      }
    }
    // getIssuer 不区分连接是否已被 tree-shaking 移除，不能重新加入已知失活来源。
    if (issuer && !hasInactiveIssuerConnection) issuers.add(issuer)
    return issuers
  }

  /**
   * 私有依赖跟随：模块未直接命中 test 时，沿异步 issuer 链找到唯一直接命中的规则。
   * 命中规则返回规则；出现不同目标或无法收敛返回 null；非项目源码且无目标返回 undefined。
   * 通过 Tarjan SCC 按强连通分量收敛循环依赖，避免回访截断污染缓存。
   */
  private resolveFileRuleByDependency (
    module: any,
    moduleGraph: any
  ): NormalizedAsyncSubPackageRule | null | undefined {
    if (!module) return undefined
    if (this.asyncDependencyRuleCache.has(module)) return this.asyncDependencyRuleCache.get(module)

    let nextIndex = 0
    const indices = new Map<any, number>()
    const lowlink = new Map<any, number>()
    const onStack = new Set<any>()
    const stack: any[] = []

    const strongConnect = (current: any) => {
      if (this.asyncDependencyRuleCache.has(current)) return

      const direct = this.resolveFileRuleForModule(current)
      if (this.conflictingRuleModules.has(current)) {
        this.asyncDependencyRuleCache.set(current, null)
        return
      }
      if (direct) {
        this.asyncDependencyRuleCache.set(current, direct)
        return
      }

      const currentIndex = nextIndex++
      indices.set(current, currentIndex)
      lowlink.set(current, currentIndex)
      stack.push(current)
      onStack.add(current)

      const issuers = this.getModuleIssuers(current, moduleGraph)
      for (const issuerModule of issuers) {
        if (this.asyncDependencyRuleCache.has(issuerModule)) continue
        const issuerDirect = this.resolveFileRuleForModule(issuerModule)
        if (this.conflictingRuleModules.has(issuerModule)) {
          this.asyncDependencyRuleCache.set(issuerModule, null)
          continue
        }
        if (issuerDirect) {
          this.asyncDependencyRuleCache.set(issuerModule, issuerDirect)
          continue
        }

        if (!indices.has(issuerModule)) {
          strongConnect(issuerModule)
          lowlink.set(current, Math.min(lowlink.get(current)!, lowlink.get(issuerModule)!))
        } else if (onStack.has(issuerModule)) {
          lowlink.set(current, Math.min(lowlink.get(current)!, indices.get(issuerModule)!))
        }
      }

      if (lowlink.get(current) === indices.get(current)) {
        const scc: any[] = []
        while (stack.length > 0) {
          const node = stack.pop()!
          onStack.delete(node)
          scc.push(node)
          if (node === current) break
        }

        const sccSet = new Set(scc)
        const externalTargets = new Map<string, NormalizedAsyncSubPackageRule>()
        let hasBlockingProjectIssuer = false
        let hasConflictingIssuer = false
        let hasProjectSource = false

        for (const node of scc) {
          if (this.getModuleSourceResource(node) != null) {
            hasProjectSource = true
          }
          for (const issuerModule of this.getModuleIssuers(node, moduleGraph)) {
            if (sccSet.has(issuerModule)) continue
            if (this.conflictingRuleModules.has(issuerModule)) {
              hasConflictingIssuer = true
            }
            const issuerRule = this.asyncDependencyRuleCache.get(issuerModule)
            if (issuerRule === null) {
              hasBlockingProjectIssuer = true
            } else if (issuerRule) {
              externalTargets.set(this.getRuleTargetKey(issuerRule), issuerRule)
            }
          }
        }

        let result: NormalizedAsyncSubPackageRule | null | undefined
        if (hasConflictingIssuer) {
          for (const node of scc) {
            this.conflictingRuleModules.add(node)
          }
          result = null
        } else if (hasBlockingProjectIssuer || externalTargets.size > 1) {
          // 仅项目源码（src/）无法收敛时返回 null 触发混杂报错；
          // 纯外部依赖（node_modules）返回 undefined，避免同步+异步双侧共用三方库误报。
          result = hasProjectSource ? null : undefined
        } else if (externalTargets.size === 1) {
          result = externalTargets.values().next().value
        } else {
          result = hasProjectSource ? null : undefined
        }

        for (const node of scc) {
          this.asyncDependencyRuleCache.set(node, result)
        }
      }
    }

    strongConnect(module)
    return this.asyncDependencyRuleCache.get(module)
  }

  // ==================== Async Chunk Optimization ====================

  private getSingleSourceRoot (sourceRoots: Set<string>): string | null {
    if (sourceRoots.size !== 1) return null
    return Array.from(sourceRoots)[0]
  }

  private getAsyncRootFromSourceRoots (sourceRoots: Set<string>): string | null {
    const asyncRoots = new Set<string>()

    for (const sourceRoot of sourceRoots) {
      const asyncRoot = this.asyncRootMap.get(sourceRoot)
      if (asyncRoot) {
        asyncRoots.add(asyncRoot)
        if (asyncRoots.size > 1) return null
      }
    }

    return asyncRoots.size === 1 ? Array.from(asyncRoots)[0] : null
  }

  private getSourceRootsFromModule (module: any, moduleGraph: any): Set<string> {
    if (!module) return new Set()
    const cached = this.asyncModuleSourceRootCache.get(module)
    if (cached) return cached

    const sourceRootModules = new Map<any, string>()
    const visited = new Set<any>()
    const pending = [module]
    while (pending.length) {
      const current = pending.pop()
      if (!current || visited.has(current) || this.asyncModuleSourceRootCache.has(current)) continue
      visited.add(current)
      const root = getSourceRootForResource(getModuleResource(current), this.miniPlugin.options.sourceDir, this.asyncRootMap)
      if (root) sourceRootModules.set(current, root)
      else pending.push(...this.getModuleIssuers(current, moduleGraph))
    }

    // source roots 与页面路径都是 issuer 可达终点集合，复用 SCC 收敛，保留 getIssuer 兜底。
    return this.getPagePathsFromModule(module, {
      getIncomingConnections: (current: any) => Array.from(this.getModuleIssuers(current, moduleGraph), originModule => ({ originModule }))
    }, sourceRootModules, this.asyncModuleSourceRootCache)
  }

  private getSourceRootsFromChunkGroupOrigins (chunk: any, moduleGraph: any): Set<string> {
    const sourceRoots = new Set<string>()

    for (const group of chunk.groupsIterable || []) {
      for (const origin of group.origins || []) {
        const originModules = [origin?.module, origin?.originModule]
        for (const originModule of originModules) {
          const moduleSourceRoots = this.getSourceRootsFromModule(originModule, moduleGraph)
          for (const sourceRoot of moduleSourceRoots) {
            sourceRoots.add(sourceRoot)
          }
        }
      }
    }

    return sourceRoots
  }

  private setupAsyncChunkOptimization (compiler: Compiler) {
    compiler.hooks.compilation.tap(PLUGIN_NAME, (compilation: any) => {
      if (this.isChildCompilation(compilation)) return
      // legacy 模式保持 stage 0 的旧行为：此时 chunk 尚未被 SplitChunksPlugin 合并/抽取。
      compilation.hooks.optimizeChunks.tap(PLUGIN_NAME, chunks => {
        if (!this.isEnabled()) return
        // 规则模式统一在 SplitChunksPlugin 之后归属，见下方 stage 20 tap。
        if (this.asyncRules.length > 0) return

        for (const chunk of chunks) {
          // 入口 chunk 名要在 app.json/页面注册中保持稳定，不能被改成 asyncRoot 路径。
          if (chunk.hasRuntime?.() || chunk.canBeInitial?.()) continue
          const modules = Array.from(compilation.chunkGraph.getChunkModulesIterable(chunk))
          const jsModules = modules.filter(module => isJavaScriptModule(module))
          if (jsModules.length === 0) continue

          const sourceRoots = this.getSourceRootsFromChunkGroupOrigins(chunk, compilation.moduleGraph)
          let asyncRoot = this.asyncChunkRootCache.get(chunk)
          if (!this.asyncChunkRootCache.has(chunk)) {
            asyncRoot = getSingleAsyncRootForModules(
              jsModules,
              this.miniPlugin.options.sourceDir,
              this.asyncRootMap,
              compilation.moduleGraph,
              this.asyncModuleCache
            ) || this.getAsyncRootFromSourceRoots(sourceRoots)
            this.asyncChunkRootCache.set(chunk, asyncRoot || null)
          }
          if (!asyncRoot) continue

          const fallbackName = jsModules
            .map(module => path.posix.basename(getModuleResource(module)).replace(/\?.*$/, ''))
            .filter(Boolean)
            .sort()
            .join('~') || 'common'
          const asyncChunkName = createAsyncCommonChunkName(asyncRoot, chunk.name || String(chunk.id || chunk.debugId || fallbackName))
          chunk.name = asyncChunkName

          if (sourceRoots.size > 0) {
            this.usedAsyncRoots.add(asyncRoot)
            this.asyncChunkSourceRoots.set(asyncChunkName, new Set(sourceRoots))
            this.asyncChunkConsumers.set(
              asyncChunkName,
              Array.from(sourceRoots).map(root => `${root}/index`)
            )
          }
        }
      })

      // 规则模式统一在 optimizeChunks 之后（stage 20）对已形成的异步 chunk 做源码归属，
      // 以便重命名、记录消费页面并回填样式。共享模块不再依赖单独的 taro-async-shared cache group。
      compilation.hooks.optimizeChunks.tap({ name: PLUGIN_NAME, stage: 20 }, chunks => {
        if (this.asyncRules.length === 0) return
        try {
          this.assignAsyncChunksByRules(compilation, chunks)
        } catch (error) {
          // webpack 5 的 seal 不会捕获 SyncHook tap 抛出的异常，compiler.run 回调不会触发；
          // 必须把 [taro asyncSubPackage] 错误写入 compilation.errors 才能进入 stats。
          compilation.errors.push(error instanceof Error ? error : new Error(String(error)))
        }
      })
    })
  }

  // 同一条规则下 chunk.name/id/debugId 皆空时不能用固定字面量兜底（会互相覆盖装箱结果），
  // 用 WeakMap 递增序号保证同一 compilation 内键值唯一。
  private unnamedChunkKeys = new WeakMap<any, string>()
  private unnamedChunkKeySeq = 0

  private getChunkKey (chunk: any): string {
    const directKey = chunk?.name || (chunk?.id != null ? String(chunk.id) : chunk?.debugId != null ? String(chunk.debugId) : null)
    if (directKey != null) return directKey
    let fallbackKey = this.unnamedChunkKeys.get(chunk)
    if (!fallbackKey) {
      fallbackKey = `unnamed-chunk-${++this.unnamedChunkKeySeq}`
      this.unnamedChunkKeys.set(chunk, fallbackKey)
    }
    return fallbackKey
  }

  private chunkHasJavaScriptAsset (chunk: any, relevantModules: any[], chunkGraph: any): boolean {
    if (typeof chunkGraph?.getChunkModulesIterableBySourceType === 'function') {
      const jsModules = chunkGraph.getChunkModulesIterableBySourceType(chunk, 'javascript')
      if (!jsModules) return false
      const iterator = jsModules[Symbol.iterator]?.()
      return Boolean(iterator && !iterator.next().done)
    }
    return relevantModules.some(module => isJavaScriptModule(module) || isJsonModule(module))
  }

  private getChunkJsSize (chunk: any, chunkGraph: any): number {
    let size = 0
    for (const module of chunkGraph.getChunkModulesIterable(chunk)) {
      if (String(module?.type || '').startsWith('css')) continue
      if (typeof module.size === 'function') size += module.size() || 0
    }
    return size
  }

  private getDeclaredPageSet (): Set<string> {
    const appConfig: any = this.miniPlugin.appConfig || {}
    const pages = new Set<string>(appConfig.pages || [])
    for (const subPackage of (appConfig.subPackages || appConfig.subpackages || [])) {
      for (const page of (subPackage.pages || [])) {
        pages.add(`${subPackage.root}/${page}`.replace(/\/{2,}/g, '/'))
      }
    }
    // 混合模式下自定义组件入口（appConfig.components）同样是异步分包的消费入口，需纳入样式与模板回填。
    for (const component of (appConfig.components || [])) {
      if (typeof component === 'string' && component) {
        pages.add(component.replace(/\/{2,}/g, '/'))
      }
    }
    return pages
  }

  private getPageEntryModules (compilation: any): Map<any, string> {
    const declared = this.getDeclaredPageSet()
    const result = new Map<any, string>()
    for (const chunk of compilation.chunks) {
      if (!chunk.name || !declared.has(chunk.name)) continue
      if (!chunk.canBeInitial?.()) continue
      for (const module of compilation.chunkGraph.getChunkEntryModulesIterable(chunk)) {
        result.set(module, chunk.name)
      }
    }
    return result
  }

  private getActiveIncomingOrigins (module: any, moduleGraph: any): any[] {
    const origins: any[] = []
    const connections = moduleGraph?.getIncomingConnections?.(module)
    if (connections) {
      for (const connection of connections) {
        if (connection?.isActive?.(undefined) === false) continue
        const origin = connection?.originModule
        if (origin) origins.push(origin)
      }
    }
    return origins
  }

  private getPagePathsFromModule (
    module: any,
    moduleGraph: any,
    pageEntryModules: Map<any, string>,
    cache: WeakMap<any, Set<string>>
  ): Set<string> {
    if (!module) return new Set()
    const cached = cache.get(module)
    if (cached) return cached

    let nextIndex = 0
    const indices = new Map<any, number>()
    const lowlink = new Map<any, number>()
    const onStack = new Set<any>()
    const stack: any[] = []

    const strongConnect = (current: any) => {
      if (cache.has(current)) return

      const direct = pageEntryModules.get(current)
      if (direct) {
        cache.set(current, new Set([direct]))
        return
      }

      const currentIndex = nextIndex++
      indices.set(current, currentIndex)
      lowlink.set(current, currentIndex)
      stack.push(current)
      onStack.add(current)

      for (const origin of this.getActiveIncomingOrigins(current, moduleGraph)) {
        if (cache.has(origin)) continue
        const originDirect = pageEntryModules.get(origin)
        if (originDirect) {
          cache.set(origin, new Set([originDirect]))
          continue
        }

        if (!indices.has(origin)) {
          strongConnect(origin)
          lowlink.set(current, Math.min(lowlink.get(current)!, lowlink.get(origin)!))
        } else if (onStack.has(origin)) {
          lowlink.set(current, Math.min(lowlink.get(current)!, indices.get(origin)!))
        }
      }

      if (lowlink.get(current) === indices.get(current)) {
        const scc: any[] = []
        while (stack.length > 0) {
          const node = stack.pop()!
          onStack.delete(node)
          scc.push(node)
          if (node === current) break
        }

        const sccSet = new Set(scc)
        const union = new Set<string>()
        for (const node of scc) {
          for (const origin of this.getActiveIncomingOrigins(node, moduleGraph)) {
            if (sccSet.has(origin)) continue
            const originPages = cache.get(origin)
            if (originPages) {
              for (const page of originPages) {
                union.add(page)
              }
            }
          }
        }

        for (const node of scc) {
          cache.set(node, union)
        }
      }
    }

    strongConnect(module)
    return cache.get(module) || new Set()
  }

  private getConsumerPagesForChunk (
    chunk: any,
    compilation: any,
    pageEntryModules: Map<any, string>,
    cache: WeakMap<any, Set<string>>
  ): string[] {
    const pages = new Set<string>()
    const origins = new Set<any>()
    for (const group of chunk.groupsIterable || []) {
      for (const origin of group.origins || []) {
        if (origin?.module) origins.add(origin.module)
        if (origin?.originModule) origins.add(origin.originModule)
      }
    }
    for (const origin of origins) {
      for (const page of this.getPagePathsFromModule(origin, compilation.moduleGraph, pageEntryModules, cache)) {
        pages.add(page)
      }
    }
    if (pages.size === 0) {
      for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk)) {
        for (const page of this.getPagePathsFromModule(module, compilation.moduleGraph, pageEntryModules, cache)) {
          pages.add(page)
        }
      }
    }
    return Array.from(pages).sort()
  }

  private assignAsyncChunksByRules (compilation: any, chunks: Iterable<any>) {
    const pageEntryModules = this.getCachedPageEntryModules(compilation)
    const pageCache = this.compilationPageCache
    const pending: Array<{ chunk: any, rule: NormalizedAsyncSubPackageRule, consumers: string[], hasJs: boolean }> = []
    const duplicatedVendors = new Map<string, number>()

    for (const chunk of chunks) {
      if (chunk.hasRuntime?.() || chunk.canBeInitial?.()) continue
      const modules = Array.from(compilation.chunkGraph.getChunkModulesIterable(chunk))
      const relevantModules: any[] = []
      for (const module of modules) this.collectRuleRelevantModules(module, relevantModules, compilation.moduleGraph, compilation.chunkGraph)
      if (relevantModules.length === 0) continue

      const consumers = this.getConsumerPagesForChunk(chunk, compilation, pageEntryModules, pageCache)
      const hasJs = this.chunkHasJavaScriptAsset(chunk, relevantModules, compilation.chunkGraph)

      const hintedSharedRule = this.getSharedRuleForChunk(chunk)
      if (hintedSharedRule) {
        let hasHintedConflict = false
        const sizeCache = new Map<string, number>()
        for (const module of relevantModules) {
          const crossTargetCount = this.getCrossAsyncTargetCount(module, compilation.moduleGraph, compilation)
          if (crossTargetCount < (hintedSharedRule.minChunks ?? 2)) continue
          const { rules: matchedRules, matchPaths } = this.getMatchingSharedRulesForModule(module, crossTargetCount)
          const targetChunkSetKey = this.getModuleChunkSetKey(module, compilation.chunkGraph)
          const eligibleRules = hasJs
            ? matchedRules.filter(rule => this.isSharedRuleSizeEligible(rule, targetChunkSetKey, relevantModules, compilation, sizeCache))
            : matchedRules
          if (this.hasPriorityTierConflict(hintedSharedRule.priority, eligibleRules, matchPaths, compilation)) {
            hasHintedConflict = true
          }
        }
        if (!hasHintedConflict) {
          pending.push({ chunk, rule: hintedSharedRule, consumers, hasJs })
        }
        continue
      }

      const matchedRules = new Set<NormalizedAsyncSubPackageRule>()
      const unmanagedResources = new Set<string>()
      let hasCrossTargetUnmanaged = false
      let hasRuleConflict = false
      for (const module of relevantModules) {
        const rule = this.resolveFileRuleByDependency(module, compilation.moduleGraph)
        if (this.conflictingRuleModules.has(module)) {
          hasRuleConflict = true
          continue
        }
        if (rule) {
          matchedRules.add(rule)
          continue
        }
        const targets = this.getReachableAsyncTargets(module, compilation.moduleGraph, compilation)
        const isPureAsync = this.isPureAsyncModule(module, { chunkGraph: compilation.chunkGraph })
        const isDirectDynamicEntry = isPureAsync &&
          this.isDirectlyDynamicallyImported(module, compilation.moduleGraph, compilation.chunkGraph)
        if (!isDirectDynamicEntry && this.isBelowMatchedSharedRuleMinSize(module, targets, relevantModules, compilation)) continue
        const isUnmanagedModule = rule === null || (rule === undefined && isDirectDynamicEntry)
        if (isUnmanagedModule) {
          if (targets.size >= 2) hasCrossTargetUnmanaged = true
          unmanagedResources.add(this.getModuleSourceResource(module) || getModuleResource(module))
        } else if (targets.size >= 2 && compilation.chunkGraph.getNumberOfModuleChunks(module) >= 2) {
          const label = getModuleMatchPaths(module, this.miniPlugin.options.sourceDir)[0] || getModuleResource(module)
          if (!duplicatedVendors.has(label)) {
            duplicatedVendors.set(label, typeof module.size === 'function' ? (module.size() || 0) : 0)
          }
        }
      }
      if (hasRuleConflict) continue
      if (matchedRules.size === 0) {
        const fallbackSharedRule = this.resolveSharedRuleForChunkFallback(relevantModules, compilation, hasJs) ||
          this.resolveFallbackRuleForChunk(chunk, relevantModules, compilation, hasJs)
        if (fallbackSharedRule) pending.push({ chunk, rule: fallbackSharedRule, consumers, hasJs })
        else if (this.hasMinChunksRules() && !this.miniPlugin.options.commonChunks?.includes(chunk.name)) {
          this.styleConsumers.set(chunk, consumers)
        }
        continue
      }

      if (unmanagedResources.size > 0) {
        const suggestion = hasCrossTargetUnmanaged
          ? "请为这些跨异步分包共享的模块配置共享异步分包规则（如 { minChunks: 2, root: 'async-shared' }），并确认 minSize 已达到；或补充 test 规则 / minChunks: 1 兜底规则 / 调整依赖边界。"
          : '请为这些模块补充 test 规则 / minChunks: 1 兜底规则或调整依赖边界。'
        throw new Error(
          `[taro asyncSubPackage] 异步 chunk 同时包含已归属与未归属的源码模块，无法安全拆分：` +
          `${Array.from(unmanagedResources).join('、')}。${suggestion}`
        )
      }

      const targets = new Set(
        Array.from(matchedRules).map(rule => this.getRuleTargetKey(rule))
      )
      if (targets.size > 1) {
        throw new Error(
          `[taro asyncSubPackage] 异步 chunk 同时命中了多个不同目标的规则，无法安全拆分：` +
          `${Array.from(matchedRules).map(rule => rule.index + 1).join('、')}。` +
          "请为共享模块配置共享异步分包规则（如 { minChunks: 2, root: 'async-shared' }），或补充 test 规则 / 调整依赖边界。"
        )
      }

      pending.push({ chunk, rule: matchedRules.values().next().value!, consumers, hasJs })
    }

    if (duplicatedVendors.size > 0) {
      this.emitDuplicatedVendorWarning(compilation, duplicatedVendors)
    }

    // 共享同一物理 root 的规则必须共用容量台账，避免各自填满预算。
    const rulesByIndex = new Map<number, NormalizedAsyncSubPackageRule>()
    const entries = pending.map(item => {
      rulesByIndex.set(item.rule.index, item.rule)
      return {
        name: this.getChunkKey(item.chunk),
        size: item.hasJs ? this.getChunkJsSize(item.chunk, compilation.chunkGraph) : 0,
        ruleIndex: item.rule.index,
      }
    })
    const allocation = allocateAsyncChunksShared(rulesByIndex, entries)

    for (const item of pending) {
      const asyncRoot = allocation.get(this.getChunkKey(item.chunk))
      if (!asyncRoot) continue
      const asyncChunkName = createAsyncCommonChunkName(asyncRoot, this.getChunkKey(item.chunk))
      item.chunk.name = asyncChunkName
      if (item.hasJs) {
        this.usedAsyncRoots.add(asyncRoot)
      }
      this.asyncChunkConsumers.set(asyncChunkName, item.consumers)
    }
  }

  // ==================== Async Chunk Runtime ====================

  private setupAsyncChunkRuntime (compiler: Compiler) {
    const webpack = compiler.webpack as any
    const { RuntimeGlobals, RuntimeModule, Template } = webpack
    const loadScript = RuntimeGlobals?.loadScript
    const ensureChunkHandlers = RuntimeGlobals?.ensureChunkHandlers
    const getChunkScriptFilename = RuntimeGlobals?.getChunkScriptFilename
    const publicPath = RuntimeGlobals?.publicPath
    if (!loadScript || !ensureChunkHandlers || !getChunkScriptFilename || !publicPath || !RuntimeModule) return

    const combinationConfig = this.miniPlugin.options.combination?.config
    const sharedRuntimeGate: SharedRuntimeGate | null = combinationConfig?.sharedRuntime
      ? {
        globalObject: getSharedRuntimeGlobalObject(combinationConfig),
        globalKey: SHARED_GLOBAL_ASYNC,
      }
      : null
    const MiniAsyncSubPackageRuntimeModule = createMiniAsyncSubPackageRuntimeModuleClass(
      webpack,
      Template,
      { loadScript, ensureChunkHandlers, getChunkScriptFilename, publicPath },
      sharedRuntimeGate
    )

    compiler.hooks.compilation.tap(PLUGIN_NAME, (compilation: any) => {
      if (this.isChildCompilation(compilation)) return
      const runtimeAppliedChunks = new WeakSet<any>()
      const addMiniAsyncRuntimeModule = (chunk: any) => {
        if (!this.isEnabled() || runtimeAppliedChunks.has(chunk)) return
        runtimeAppliedChunks.add(chunk)
        compilation.addRuntimeModule(chunk, new MiniAsyncSubPackageRuntimeModule(this.asyncRuntimeRoots))
        return true
      }

      // 不依赖 runtime.js 文本格式，也不只依赖某一个 runtime requirement：
      // dev/prod 下 webpack 可能通过不同 requirement 触发异步 chunk runtime。
      compilation.hooks.runtimeRequirementInTree.for(loadScript).tap(PLUGIN_NAME, addMiniAsyncRuntimeModule)
      compilation.hooks.runtimeRequirementInTree.for(ensureChunkHandlers).tap(PLUGIN_NAME, addMiniAsyncRuntimeModule)
      compilation.hooks.runtimeRequirementInTree.for(getChunkScriptFilename).tap(PLUGIN_NAME, addMiniAsyncRuntimeModule)
    })
  }

  // ==================== Async Chunk Asset Extraction ====================

  private setupAsyncChunkAssetExtraction (compiler: Compiler) {
    compiler.hooks.compilation.tap(PLUGIN_NAME, (compilation: any) => {
      if (this.isChildCompilation(compilation)) return
      // PROCESS_ASSETS_STAGE_OPTIMIZE_TRANSFER 在 webpack 5 中为 300；fallback 仅保留极旧版本兼容。
      const stage = (compilation.constructor as any).PROCESS_ASSETS_STAGE_OPTIMIZE_TRANSFER ?? 300
      compilation.hooks.processAssets.tapPromise(
        { name: PLUGIN_NAME, stage },
        async () => {
          if (!this.isEnabled() || this.blockedAsyncRootCompilations.has(compilation)) return
          const { RawSource } = compilation.compiler.webpack.sources
          await this.moveAsyncRootStylesToConsumers(compilation, RawSource)
          this.moveAsyncRootTemplatesToConsumers(compilation)
          this.createAsyncRootEntries(compilation, RawSource)
          this.warnWhenFinalAssetsExceedBudget(compilation)
        }
      )
    })
  }

  /**
   * 产物阶段预算复核：装箱按未压缩模块体积估算（module.size），minify 前后体积口径不同。
   * 这里按最终 asset 字节再检查一次，与估算偏差大到超限的给出 warning（不阻断构建）。
   */
  private warnWhenFinalAssetsExceedBudget (compilation: any) {
    if (this.asyncRules.length === 0) return
    const warnedRoots = new Set<string>()
    for (const rule of this.asyncRules) {
      const maxSize = rule.maxSize
      if (maxSize == null) continue
      for (const asyncRoot of rule.roots) {
        if (warnedRoots.has(asyncRoot)) continue
        const jsAssets = Object.keys(compilation.assets)
          .filter(name => name.startsWith(`${asyncRoot}/`) && name.endsWith('.js'))
        if (jsAssets.length === 0) continue
        let totalSize = 0
        for (const assetName of jsAssets) {
          const info = compilation.assetsInfo?.get(assetName)
          const source = compilation.assets[assetName]
          totalSize += info?.size ?? source?.size?.() ?? 0
        }
        if (totalSize > maxSize) {
          warnedRoots.add(asyncRoot)
          compilation.warnings.push(new compilation.compiler.webpack.WebpackError(
            `[${PLUGIN_NAME}] async root "${asyncRoot}" 最终产物 ${totalSize} 字节超过预算 ${maxSize} 字节（装箱按未压缩估算，实际已超限）。`
          ))
        }
      }
    }
  }

  private getAsyncRootJsAssets (compilation: any, asyncRoot: string): string[] {
    if (!compilation.chunks) return getAsyncRootAssetNames(compilation.assets, asyncRoot)
    const assets = new Set<string>()
    for (const chunk of compilation.chunks) {
      if (chunk?.hasRuntime?.() || chunk?.canBeInitial?.()) continue
      const chunkName = typeof chunk?.name === 'string' ? chunk.name : ''
      if (!chunkName || (chunkName !== asyncRoot && !chunkName.startsWith(`${asyncRoot}/`))) continue
      for (const file of chunk.files || []) {
        if (file.startsWith(`${asyncRoot}/`) && file.endsWith('.js') && Object.prototype.hasOwnProperty.call(compilation.assets, file)) {
          assets.add(file)
        }
      }
    }
    return Array.from(assets).sort()
  }

  private createAsyncRootEntries (compilation: any, RawSource: any) {
    const templateExt = this.miniPlugin.options.fileType.templ || '.wxml'
    const configExt = this.miniPlugin.options.fileType.config || '.json'
    const subPackages = this.miniPlugin.appConfig?.subPackages || this.miniPlugin.appConfig?.subpackages || []

    // 多个 sourceRoot 可能指向同一个 asyncRoot；同一 asyncRoot 的 index 占位只需要生成一次。
    // 规则模式只生成真正被使用的 asyncRoot；legacy 模式保持“配置即生成”的旧行为。
    const uniqueAsyncRoots = this.asyncRules.length > 0
      ? new Set(this.usedAsyncRoots)
      : new Set(this.asyncRootMap.values())
    const entries: { asyncRoot: string, jsAssets: string[] }[] = []
    for (const asyncRoot of uniqueAsyncRoots) {
      const jsAssets = this.getAsyncRootJsAssets(compilation, asyncRoot)
        .filter(assetName => assetName !== `${asyncRoot}/${ASYNC_SUBPACKAGE_ENTRY}.js`)
      // 规则模式会登记已使用的 root，没有 JS 产物时也需校验目录。
      if (jsAssets.length === 0 && this.asyncRules.length === 0) continue

      const entryPath = `${asyncRoot}/${ASYNC_SUBPACKAGE_ENTRY}`
      const conflict = ['.js', configExt, templateExt]
        .map(ext => entryPath + ext)
        .find(assetName => Object.prototype.hasOwnProperty.call(compilation.assets, assetName))
      if (conflict) {
        compilation.errors.push(new Error(`[${PLUGIN_NAME}] 异步分包占位入口与已有产物冲突: ${conflict}，请使用未占用的分包路径。`))
        return
      }
      if (this.asyncRules.length > 0) {
        const conflictingPackage = subPackages.find(item => item?.root && subPackageRootsOverlap(item.root, asyncRoot) &&
          !(item.root === asyncRoot && this.generatedAsyncSubPackages.has(item)))
        if (conflictingPackage) {
          const packageType = this.generatedAsyncSubPackages.has(conflictingPackage) ? '异步分包' : '业务分包'
          compilation.errors.push(new Error(`[${PLUGIN_NAME}] 异步分包目标 root "${asyncRoot}" 与已有${packageType} root "${conflictingPackage.root}" 存在重名或嵌套冲突，请使用未占用且互不嵌套的分包路径。`))
          return
        }
        const nestedAsyncRoot = Array.from(uniqueAsyncRoots).find(root => root !== asyncRoot && subPackageRootsOverlap(root, asyncRoot))
        if (nestedAsyncRoot) {
          compilation.errors.push(new Error(`[${PLUGIN_NAME}] 异步分包 root "${asyncRoot}" 与 "${nestedAsyncRoot}" 互相嵌套，请使用互不嵌套的分包路径。`))
          return
        }
      }
      if (jsAssets.length === 0) continue
      entries.push({ asyncRoot, jsAssets })
    }

    // 所有入口先检查再写入，避免后续 root 冲突时已覆盖前面的产物。
    for (const { asyncRoot, jsAssets } of entries) {
      // 微信 require.async 只能稳定加载 app.json 中注册过的分包页面入口。
      // 因此 asyncRoot 只注册 index 页面，index.js 再同步 require 真实 webpack async chunk，
      // 让 webpack JSONP runtime 完成 chunk 注册。
      const requires = jsAssets
        .map(assetName => `require('./${path.posix.relative(asyncRoot, assetName)}')`)
        .join('\n')
      compilation.assets[`${asyncRoot}/${ASYNC_SUBPACKAGE_ENTRY}.js`] = new RawSource(requires)
      compilation.assets[`${asyncRoot}/${ASYNC_SUBPACKAGE_ENTRY}${configExt}`] = new RawSource('{}')
      compilation.assets[`${asyncRoot}/${ASYNC_SUBPACKAGE_ENTRY}${templateExt}`] = new RawSource('<view />')
    }
  }

  private moveAsyncRootTemplatesToConsumers (compilation: any) {
    const templateExt = this.miniPlugin.options.fileType.templ || '.wxml'
    const isRulesMode = this.asyncRules.length > 0

    for (const asyncRoot of this.getConfiguredAsyncRoots()) {
      const templateAssets = Object.keys(compilation.assets)
        .filter(assetName => assetName.startsWith(`${asyncRoot}/`) && assetName.endsWith(`-templates${templateExt}`))

      for (const assetName of templateAssets) {
        const templateName = path.posix.basename(assetName)
        const chunkName = `${asyncRoot}/${templateName.slice(0, -`-templates${templateExt}`.length)}`
        const consumers = this.asyncChunkConsumers.get(chunkName)
        if (!consumers?.length) continue
        // legacy 保持旧产物：仅单一 sourceRoot 的模板回填，多消费方模板留在 asyncRoot 下。
        if (!isRulesMode && consumers.length !== 1) continue

        if (!isRulesMode) {
          const sourceRoots = this.asyncChunkSourceRoots.get(chunkName)
          const sourceRoot = sourceRoots ? this.getSingleSourceRoot(sourceRoots) : null
          // legacy 保持旧产物：仅单一 sourceRoot 的模板回填，多消费方模板留在 asyncRoot 下。
          if (!sourceRoot) continue
          compilation.assets[`${sourceRoot}/${templateName}`] = compilation.assets[assetName]
          delete compilation.assets[assetName]
          continue
        }

        for (const consumer of consumers) {
          const dir = path.posix.dirname(consumer)
          const targetTemplateAsset = dir === '.' ? templateName : `${dir}/${templateName}`
          compilation.assets[targetTemplateAsset] = compilation.assets[assetName]
        }
        delete compilation.assets[assetName]
      }
    }
  }

  private async moveAsyncRootStylesToConsumers (compilation: any, RawSource: any): Promise<void> {
    const styleExt = this.miniPlugin.options.fileType.style || '.wxss'
    const styleAssetReg = new RegExp(`\\${styleExt}$`)
    const isRulesMode = this.asyncRules.length > 0
    const warnedGroups = new Set<string>()
    const styleTargets = new Map(this.asyncChunkConsumers)
    if (isRulesMode) {
      for (const chunk of compilation.chunks) {
        const consumers = this.styleConsumers.get(chunk)
        if (!consumers?.length) continue
        for (const file of chunk.files || []) {
          if (!styleAssetReg.test(file)) continue
          const chunkName = file.slice(0, -styleExt.length)
          if (!styleTargets.has(chunkName)) styleTargets.set(chunkName, consumers)
        }
      }
    }

    for (const asyncRoot of isRulesMode ? [''] : this.getConfiguredAsyncRoots()) {
      const asyncStyleAssets = Object.keys(compilation.assets)
        .filter(assetName => (isRulesMode || assetName.startsWith(`${asyncRoot}/`)) && styleAssetReg.test(assetName))
      if (asyncStyleAssets.length === 0) continue

      for (const assetName of asyncStyleAssets) {
        const chunkName = assetName.slice(0, -styleExt.length)
        const asyncStyle = compilation.assets[assetName]?.source?.().toString() || ''
        const targets = new Map<string, string | null>()

        if (isRulesMode) {
          const consumers = styleTargets.get(chunkName)
          if (!consumers?.length) continue
          for (const consumer of consumers) {
            targets.set(`${consumer}${styleExt}`, null)
          }
        } else {
          const sourceRoots = this.asyncChunkSourceRoots.get(chunkName)
          if (!sourceRoots?.size) continue

          // 共享样式在每个已知组的 common 中保留一份；私有样式和未知组沿用 sourceRoot 回迁。
          for (const sourceRoot of sourceRoots) {
            const mainRoot = sourceRoots.size > 1
              ? this.miniPlugin.subPackageIndiePlugin?.getSubPackageIndieMatch(sourceRoot)?.config.mainPackageRoot
              : undefined
            targets.set(mainRoot ? `${mainRoot}/common${styleExt}` : `${sourceRoot}/index${styleExt}`, mainRoot || null)
          }
          const mainRoots = Array.from(new Set(targets.values())).filter((root): root is string => root !== null).sort()
          const warningKey = JSON.stringify([asyncRoot, mainRoots])
          if (mainRoots.length > 1 && !warnedGroups.has(warningKey)) {
            warnedGroups.add(warningKey)
            compilation.warnings.push(new compilation.compiler.webpack.WebpackError(
              `${PLUGIN_NAME}: async root "${asyncRoot}" shares styles across subPackageIndie groups (${mainRoots.join(', ')}); each group retains one copy.`
            ))
          }
        }

        for (const [targetStyleAsset, mainRoot] of targets) {
          const origin = compilation.assets[targetStyleAsset]?.source?.().toString() || ''
          // legacy 保持原行为：仅共享 mainRoot 上提时才 rebase。
          // 规则模式按源/目标目录是否相同决定；目录不同才重算相对资源引用。
          const shouldRebase = isRulesMode
            ? path.posix.dirname(assetName) !== path.posix.dirname(targetStyleAsset)
            : Boolean(mainRoot)
          const relocatedStyle = shouldRebase
            ? await this.rebaseAsyncStyle(compilation, asyncStyle, assetName, targetStyleAsset)
            : asyncStyle
          compilation.assets[targetStyleAsset] = new RawSource([origin, relocatedStyle].filter(Boolean).join('\n'))
          if (mainRoot) this.ensureMainRootCommonStyleImport(compilation, RawSource, mainRoot, styleExt)
        }
        delete compilation.assets[assetName]
      }
    }
  }

  private async rebaseAsyncStyle (compilation: any, css: string, fromAsset: string, toAsset: string): Promise<string> {
    const from = path.resolve(compilation.outputOptions.path, fromAsset)
    const to = path.resolve(compilation.outputOptions.path, toAsset)
    const styles = postcss.parse(css, { from })
    styles.walkAtRules('import', rule => {
      const match = rule.params.match(STYLE_IMPORT_REQUEST_REG)
      const request = match?.[1] || match?.[2] || match?.[3]
      if (!request || /^(?:[a-z][a-z\d+.-]*:|[/#])/i.test(request)) return
      const [, requestPath, suffix] = request.match(/^([^?#]*)(.*)$/)!
      if (!requestPath) return

      const relativePath = path.relative(path.dirname(to), path.resolve(path.dirname(from), requestPath)).split(path.sep).join('/')
      const rebasedRequest = `${relativePath.startsWith('.') ? relativePath : `./${relativePath}`}${suffix}`
      const requestOffset = match![0].lastIndexOf(request)
      rule.params = `${rule.params.slice(0, requestOffset)}${rebasedRequest}${rule.params.slice(requestOffset + request.length)}`
    })
    const result = await postcss([require('postcss-url')({
      url: 'rebase',
      filter: (asset: { url: string }) => !/^(?:[a-z][a-z\d+.-]*:|[/#])/i.test(asset.url),
    })]).process(styles, { from, to })
    return result.css
  }

  private ensureMainRootCommonStyleImport (compilation: any, RawSource: any, mainRoot: string, styleExt: string): void {
    const appStyleAsset = `${mainRoot}/app${styleExt}`
    const commonStylePath = path.posix.resolve('/', mainRoot, `common${styleExt}`)
    const origin = compilation.assets[appStyleAsset]?.source?.().toString() || ''
    let imported = false
    postcss.parse(origin).walkAtRules('import', rule => {
      const match = rule.params.match(STYLE_IMPORT_REQUEST_REG)
      const request = match?.[1] || match?.[2] || match?.[3]
      if (request && path.posix.resolve('/', path.posix.dirname(appStyleAsset), request.split(/[?#]/)[0]) === commonStylePath) {
        imported = true
      }
    })
    if (imported) return

    // Encoding markers must stay ahead of generated imports.
    const prefix = origin.match(/^\uFEFF?(?:@charset\s+(?:"[^"]*"|'[^']*')\s*;\s*)?/i)?.[0] || ''
    const content = [`@import "./common${styleExt}";`, origin.slice(prefix.length)].filter(Boolean).join('\n')
    compilation.assets[appStyleAsset] = new RawSource(`${prefix}${content}`)
  }

  // ==================== app.json Registration ====================

  private setupSubPackageRegistration () {
    this.miniPlugin.hooks.afterGenerateFiles.tap(PLUGIN_NAME, (compilation: any) => {
      if (!this.isEnabled()) return
      const { RawSource } = (compilation.compiler?.webpack?.sources || require('webpack').sources) as any

      const appConfig = this.miniPlugin.appConfig
      const exist = (appConfig as any).subPackages || (appConfig as any).subpackages || []
      const news: SubPackage[] = []
      // 多个 sourceRoot 可以指向同一个 asyncRoot，app.json 中只能注册一次。
      // pages 固定为 index，避免把每个 webpack chunk 当成小程序页面。
      // 规则模式只注册真正被使用的 asyncRoot；legacy 模式保持旧行为。
      const asyncRoots = this.asyncRules.length > 0
        ? new Set(this.usedAsyncRoots)
        : new Set(this.asyncRootMap.values())
      if (this.asyncRules.length > 0) {
        const pages = Array.isArray(appConfig.pages) ? appConfig.pages : []
        const components = Array.isArray(appConfig.components)
          ? appConfig.components.filter((item: any) => typeof item === 'string' && item)
          : []
        for (const asyncRoot of asyncRoots) {
          const rootPrefix = `${normalizePackagePath(asyncRoot)}/`
          const page = pages.find((page: string) => normalizePackagePath(page).startsWith(rootPrefix))
          if (page) {
            compilation.errors.push(new Error(`[${PLUGIN_NAME}] 异步分包目标 root "${asyncRoot}" 包含主包页面 "${page}"，请使用不包含主包页面的分包路径。`))
            this.blockedAsyncRootCompilations.add(compilation)
            return
          }
          const component = components.find((component: string) => normalizePackagePath(component).startsWith(rootPrefix))
          if (component) {
            compilation.errors.push(new Error(`[${PLUGIN_NAME}] 异步分包目标 root "${asyncRoot}" 包含主包组件 "${component}"，请使用不包含主包组件的分包路径。`))
            this.blockedAsyncRootCompilations.add(compilation)
            return
          }
        }
      }
      for (const asyncRoot of asyncRoots) {
        // 前导 ../ 指向 outputRoot 外部的并列分包，由宿主 wxapp 的 app.json 登记，不写入当前 dist/app.json。
        if (normalizePackagePath(asyncRoot).startsWith('../')) continue
        const subPackage: SubPackage = { root: asyncRoot, pages: [ASYNC_SUBPACKAGE_ENTRY], independent: false }
        // 仅豁免本插件生成的声明；业务重新声明相同 root 时仍需报错。
        this.generatedAsyncSubPackages.add(subPackage)
        news.push(subPackage)
      }
      const mergedMap = new Map<string, SubPackage>()
      for (const item of [...exist, ...news]) {
        if (!item?.root || mergedMap.has(item.root)) continue
        mergedMap.set(item.root, item)
      }
      const merged = Array.from(mergedMap.values())
      ;(appConfig as any).subPackages = merged

      const appCfgPath = this.miniPlugin.getConfigFilePath(this.miniPlugin.appEntry)
      const appCfgName = path.basename(appCfgPath).replace(path.extname(appCfgPath), '')
      const fc = (this.miniPlugin as any).filesConfig?.[appCfgName]
      const isBuildNativeComp = Boolean(
        this.miniPlugin.options.combination?.isBuildNativeComp ||
        this.miniPlugin.options.combination?.config?.isBuildNativeComp
      )
      if (fc) {
        fc.content = createMiniAppConfigContent(fc.content, merged)
        // native-components 模式不产出 app.json，避免异步分包注册阶段反向写回。
        if (!isBuildNativeComp) {
          compilation.assets[this.miniPlugin.getConfigPath(appCfgName)] = new RawSource(JSON.stringify(fc.content, null, 2))
        }
      }
    })
  }
}
