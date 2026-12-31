import path from 'node:path'

import { fs, META_TYPE, printLog, processTypeEnum, resolveMainFilePath, taroJsComponents } from '@tarojs/helper'
import { urlToRequest } from 'loader-utils'

import { getRelativeOutputPath, isPathInsideOf } from './componentName'
import { addRequireToSourceWith } from './loadChunks'
import {
  type BaseMiniPlugin,
  type IBaseMiniPluginResolvedOptions,
  baseCompName,
  customWrapperName,
  STYLE_ISOLATION_APPLY_SHARED,
  STYLE_ISOLATION_SHARED,
} from './miniPlugin'
import { getSharedRuntimeGlobalObject, SHARED_ASYNC_ROOT, SHARED_GLOBAL_ASYNC } from './sharedRuntimeConstants'

import type { RecursiveTemplate, UnRecursiveTemplate } from '@tarojs/shared/dist/template'
import type { AppConfig, Config } from '@tarojs/taro'

type Compilation = any
type Compiler = any
type IOptions = IBaseMiniPluginResolvedOptions
type TaroMiniPlugin = BaseMiniPlugin<any, any>

export const subPackageIndieCustomWrapperRootsKey = '__taroSubPackageIndieCustomWrapperRoots'
export const TARO_COMPONENT_META_BUILD_INFO_KEY = 'taroComponentMeta'

export type SubPackageIndieConfig = NonNullable<AppConfig['subPackageIndie']>[number]
export type NormalizedSubPackageIndieConfig = {
  mainPackageRoot: string
  subPackageRoots: string[]
  disableRecursiveComponentRoots: Set<string>
  /** sourceRoot -> asyncRoot */
  asyncSubPackageRootMap: Map<string, string>
}
export type AsyncSubPackageRuntimeRoot = {
  sourceRoot: string
  asyncRoot: string
}
export type SubPackageIndieMatch = {
  config: NormalizedSubPackageIndieConfig
  root: string
  isMainPackageRoot: boolean
}

const PLUGIN_NAME = 'TaroSubPackageIndiePlugin'

export default class SubPackageIndiePlugin {
  miniPlugin: TaroMiniPlugin
  options: IOptions
  moduleRequestMap = new Map<string, Map<string, string>>()
  subPackageIndieConfigsCache: NormalizedSubPackageIndieConfig[] | null = null
  allIndieRootsCache: string[] | null = null
  allMainPackageRootsCache: string[] | null = null
  subPackageIndieMatchCache = new Map<string, SubPackageIndieMatch | null>()
  entriesByRootCache: Map<string, any[]> | null = null
  componentByNameCache: Map<string, any> | null = null
  rootConfigContentCache = new Map<string, any>()
  forceCustomWrapperByRootCache = new Map<string, boolean>()
  scopedComponentConfigByCompilation = new WeakMap<Compilation, Map<string, any>>()
  rootUsingCustomWrapperByCompilation = new WeakMap<Compilation, Map<string, boolean>>()

  constructor (miniPlugin: TaroMiniPlugin) {
    this.miniPlugin = miniPlugin
    this.options = miniPlugin.options
  }

  invalidateRunCache () {
    this.subPackageIndieConfigsCache = null
    this.allIndieRootsCache = null
    this.allMainPackageRootsCache = null
    this.subPackageIndieMatchCache.clear()
    this.entriesByRootCache = null
    this.componentByNameCache = null
    this.rootConfigContentCache.clear()
    this.forceCustomWrapperByRootCache.clear()
  }

  apply () {
    this.miniPlugin.hooks.modifyEntries.tap(PLUGIN_NAME, entries => {
      const shouldSkipRootEntries = this.hasSubPackageIndieMainPackageRoot() && this.options.newBlended
      if (!shouldSkipRootEntries) return entries

      return {
        ...entries,
        skipRootComp: true,
        skipRootWrapper: true,
      }
    })

    this.miniPlugin.hooks.afterResolveModule.tap(PLUGIN_NAME, (resolveData: any) => {
      if (!this.options.newBlended) return

      const issuer: string | undefined = resolveData.contextInfo?.issuer
      const request: string | undefined = resolveData.request
      const resource: string | undefined = resolveData.createData?.resource || resolveData.resource

      if (issuer && request && resource) {
        this.setResolvedRequestResource(issuer, request, resource)
      }

      if (resolveData.request !== taroJsComponents) return
      if (!issuer || !isPathInsideOf(this.options.sourceDir, issuer)) return

      const componentName = this.miniPlugin.getComponentName(issuer)
      const root = this.isInSubPackageIndieRoot(componentName)
      if (!root) return

      // [rspack-compat] Rspack 的 resolveData 上可能没有 dependencies
      resolveData.dependencies?.forEach((dependency: any) => {
        if (dependency.ids?.length > 0) {
          dependency.ids.forEach((id: string) => {
            const dashedName = this.toDashedComponentName(id)
            if (!this.miniPlugin.getComponentConfig().scopedIncludes.has(root)) {
              this.miniPlugin.getComponentConfig().scopedIncludes.set(root, new Set())
            }
            this.miniPlugin.getComponentConfig().scopedIncludes.get(root)!.add(dashedName)
          })
        }
      })
    })

    this.miniPlugin.hooks.modifyChunkRequire.tap(PLUGIN_NAME, (result, chunkId, miniType) => {
      if (!this.options.newBlended) return result

      if (this.miniPlugin.nativeComponents.has(chunkId) || miniType === META_TYPE.STATIC) {
        const isSubPackageIndie = this.isInSubPackageIndieRoot(chunkId)
        if (isSubPackageIndie) {
          return {
            source: result.source,
            handled: true,
          }
        }
      } else if (miniType === META_TYPE.PAGE) {
        const subPackageIndieRoot = this.isInSubPackageIndieRoot(chunkId)
        if (subPackageIndieRoot) {
          return {
            source: addRequireToSourceWith(this.miniPlugin.getSources().ConcatSource, chunkId, result.source, [{ name: `${subPackageIndieRoot}/app` }]),
            handled: true,
          }
        }
      }

      return result
    })

    this.miniPlugin.hooks.modifySkipRootTemplates.tap(PLUGIN_NAME, skip => {
      return skip || (this.hasSubPackageIndieMainPackageRoot() && this.options.newBlended)
    })

    this.miniPlugin.hooks.generateExtraFiles.tap(PLUGIN_NAME, (customWrapperRoots, compilation, compiler) => {
      if (!this.options.newBlended) return customWrapperRoots
      if (!this.getSubPackageIndieConfigs().length) return customWrapperRoots

      const roots = this.generateSubPackageIndieFiles(compilation, compiler, this.options.template, 'base')
      ;(compilation as any)[subPackageIndieCustomWrapperRootsKey] = roots

      return roots
    })

    this.miniPlugin.hooks.modifyComponentConfig.tap(PLUGIN_NAME, ({ config, component }, customWrapperRoots) => {
      const indieMatch = this.getSubPackageIndieMatch(component.name)
      if (!indieMatch || component.isNative) return

      const importBaseCompPath = this.getRootRelativePath(component.path, indieMatch.root, this.miniPlugin.getTargetFilePath(baseCompName, ''))
      const importCustomWrapperPath = this.getRootRelativePath(component.path, indieMatch.root, this.miniPlugin.getTargetFilePath(customWrapperName, ''))

      config.content.usingComponents = {
        ...config.content.usingComponents,
      }

      const isRootUsingCustomWrapper = customWrapperRoots.has(indieMatch.root)
      const isRootRecursiveDisabled = this.isRecursiveComponentDisabledForRoot(indieMatch.root)

      if (isRootUsingCustomWrapper && !isRootRecursiveDisabled && !config.content.usingComponents[customWrapperName]) {
        config.content.usingComponents[customWrapperName] = importCustomWrapperPath
      }
      if (!this.options.template.isSupportRecursive && !isRootRecursiveDisabled && !config.content.usingComponents[baseCompName]) {
        config.content.usingComponents[baseCompName] = importBaseCompPath
      }
    })

    this.miniPlugin.hooks.modifyPageConfig.tap(PLUGIN_NAME, (context, page, customWrapperRoots) => {
      const subPackageIndieRoot = this.isInSubPackageIndieRoot(page.name)
      if (!subPackageIndieRoot) return context

      const isPageRecursiveDisabled = this.isRecursiveComponentDisabledForRoot(subPackageIndieRoot)
      const shouldUseCustomWrapper = customWrapperRoots.has(subPackageIndieRoot) && !isPageRecursiveDisabled

      return {
        ...context,
        importBaseTemplatePath: this.getRootRelativePath(page.path, subPackageIndieRoot, this.miniPlugin.getTemplatePath('base')),
        importBaseCompPath: this.getRootRelativePath(page.path, subPackageIndieRoot, this.miniPlugin.getTargetFilePath(baseCompName, '')),
        importCustomWrapperPath: this.getRootRelativePath(page.path, subPackageIndieRoot, this.miniPlugin.getTargetFilePath(customWrapperName, '')),
        shouldUseCustomWrapper,
        isPageRecursiveDisabled,
      }
    })

    this.miniPlugin.hooks.afterGenerateFiles.tap(PLUGIN_NAME, (compilation, compiler) => {
      if (this.hasSubPackageIndieMainPackageRoot() && this.options.newBlended) {
        this.generateMainPackageRuntimeFiles(compilation, compiler)
      }
      if (this.getSubPackageIndieConfigs().length) {
        this.cleanSubPackageIndieAppConfig(compilation, compiler)
      }
    })

    this.miniPlugin.hooks.optimizeAssets.tap(PLUGIN_NAME, compilation => {
      if (!this.options.newBlended) return

      const hasSubPackageIndieCustomWrapperRoots = (compilation as any)[subPackageIndieCustomWrapperRootsKey] instanceof Set
      const subPackageIndieCustomWrapperRoots: Set<string> = hasSubPackageIndieCustomWrapperRoots
        ? (compilation as any)[subPackageIndieCustomWrapperRootsKey]
        : new Set<string>()

      this.getAllIndieRoots().forEach(root => {
        if (this.isRecursiveComponentDisabledForRoot(root)) {
          delete compilation.assets[`${root}/${baseCompName}.js`]
          delete compilation.assets[`${root}/${baseCompName}${this.options.fileType.config}`]
          delete compilation.assets[`${root}/${baseCompName}${this.options.fileType.templ}`]
          delete compilation.assets[`${root}/${customWrapperName}.js`]
          delete compilation.assets[`${root}/${customWrapperName}${this.options.fileType.config}`]
          delete compilation.assets[`${root}/${customWrapperName}${this.options.fileType.templ}`]
          return
        }

        const isRootUsingCustomWrapper = hasSubPackageIndieCustomWrapperRoots
          ? subPackageIndieCustomWrapperRoots.has(root)
          : this.isSubPackageIndieRootUsingCustomWrapper(
            compilation,
            root,
            this.getScopedSubPackageIndieComponentConfig(compilation, root).thirdPartyComponents
          )
        if (isRootUsingCustomWrapper) return
        delete compilation.assets[`${root}/${customWrapperName}.js`]
        delete compilation.assets[`${root}/${customWrapperName}${this.options.fileType.config}`]
        delete compilation.assets[`${root}/${customWrapperName}${this.options.fileType.templ}`]
      })

      if (this.hasSubPackageIndieMainPackageRoot()) {
        const styleExt = this.options.fileType.style
        const runtimeChunks = ['app', ...this.options.commonChunks]

        runtimeChunks.forEach(chunkName => {
          delete compilation.assets[`${chunkName}.js`]
          delete compilation.assets[`${chunkName}${styleExt}`]
        })

        delete compilation.assets[`app-origin${styleExt}`]
        delete compilation.assets[`${baseCompName}.js`]
        delete compilation.assets[`${customWrapperName}.js`]
        delete compilation.assets[`common-templates${this.options.fileType.templ}`]
      }
    })

    this.miniPlugin.hooks.modifyConfig.tap(PLUGIN_NAME, (config, componentName) => {
      const subPackageIndieRoot = this.isInSubPackageIndieRoot(componentName)
      if (subPackageIndieRoot && this.miniPlugin.nativeComponents.has(componentName)) {
        const styleIsolation = this.options.template.isSupportRecursive
          ? STYLE_ISOLATION_APPLY_SHARED
          : STYLE_ISOLATION_SHARED
        ;(config as any).styleIsolation = (config as any).styleIsolation || styleIsolation
        ;(config as any).isNewBlended = true
      }
      return config
    })

    this.miniPlugin.hooks.modifyShouldProcessStyles.tap(PLUGIN_NAME, shouldProcess => {
      const hasMainPackageRoot = this.hasSubPackageIndieMainPackageRoot() && this.options.newBlended
      return shouldProcess || hasMainPackageRoot
    })

    this.miniPlugin.hooks.modifyStyleImport.tap(PLUGIN_NAME, (context, page) => {
      if (!this.options.newBlended) return context

      const indieMatch = this.getSubPackageIndieMatch(page.name)
      if (!indieMatch) return context

      if (this.miniPlugin.nativeComponents.has(page.name)) {
        if (indieMatch.isMainPackageRoot) {
          return {
            ...context,
            importStatement: this.buildMainRootAppStyleImport(page.name, indieMatch.root),
            shouldSkip: false,
            isMainPackageRoot: true,
          }
        }

        return {
          ...context,
          importStatement: '',
          shouldSkip: true,
          isMainPackageRoot: false,
        }
      }

      if (indieMatch.isMainPackageRoot) {
        return {
          ...context,
          importStatement: this.buildMainRootAppStyleImport(page.name, indieMatch.root),
          shouldSkip: false,
          isMainPackageRoot: true,
        }
      }

      return context
    })
  }

  /**
   * mainPackageRoot 页面/组件 wxss 里 @import app 样式的语句。
   * app 样式随 runtime chunks 落在归一化后的 mainPackageRoot，需按页面产物目录重算相对路径。
   */
  buildMainRootAppStyleImport (pageName: string, root: string): string {
    const styleExt = this.options.fileType.style
    const rel = path.posix.relative(path.posix.dirname(`${pageName}${styleExt}`), `${root}/app${styleExt}`)
    return `@import ${JSON.stringify(urlToRequest(rel))};\n`
  }

  /**
   * 生成注入 app.js 的递归组件注册函数。共享运行时下 @tarojs/runtime 被 external，
   * 需在遍历 webpack 模块前先从共享全局读取 createRecursiveComponentConfig。
   */
  buildRecursiveComponentRegistrarExpr (): string {
    const sharedRuntime = !!this.options.combination.config.sharedRuntime
    let sharedLookup = ''
    if (sharedRuntime) {
      const globalObject = getSharedRuntimeGlobalObject(this.options.combination.config)
      const globalKey = SHARED_GLOBAL_ASYNC
      const g = `${globalObject}[${JSON.stringify(globalKey)}]`
      sharedLookup =
        `var g=typeof ${globalObject}!=="undefined"?${g}:undefined;` +
        `if(g&&g["@tarojs/runtime"]&&typeof g["@tarojs/runtime"].createRecursiveComponentConfig==="function"){createRecursiveComponentConfig=g["@tarojs/runtime"].createRecursiveComponentConfig;}`
    }
    return `(typeof globalThis.__taroRegisterRecursiveComponent==="function"||(globalThis.__taroRegisterRecursiveComponent=function(componentName,forceCustomWrapper){let createRecursiveComponentConfig;${sharedLookup}if(typeof createRecursiveComponentConfig!=="function"){const cache=__webpack_require__.c||{};for(const key in cache){const exports=cache[key]&&cache[key].exports;if(exports&&typeof exports.createRecursiveComponentConfig==="function"){createRecursiveComponentConfig=exports.createRecursiveComponentConfig;break;}}}if(typeof createRecursiveComponentConfig!=="function"){const modules=__webpack_require__.m||{};for(const moduleId in modules){const moduleFactory=modules[moduleId];if(!moduleFactory||typeof moduleFactory!=="function")continue;const source=String(moduleFactory);if(source.indexOf("createRecursiveComponentConfig")===-1)continue;const exports=__webpack_require__(moduleId);if(exports&&typeof exports.createRecursiveComponentConfig==="function"){createRecursiveComponentConfig=exports.createRecursiveComponentConfig;break;}}}if(typeof createRecursiveComponentConfig!=="function"){throw new Error("Cannot find createRecursiveComponentConfig in webpack modules");}Component(createRecursiveComponentConfig(componentName,forceCustomWrapper));}))`
  }

  getRootRelativePath (fromPath: string, root: string, targetPath: string) {
    return getRelativeOutputPath(this.miniPlugin.getComponentName(fromPath), path.posix.join(root, targetPath))
  }

  normalizeIndieRoot (root: string): string {
    if (root.endsWith('/index')) {
      return path.dirname(root)
    }
    return root
  }

  parseIndieRootConfig (rootConfig: string | { path: string | RegExp | Array<string | RegExp>, disableRecursiveComponent?: boolean, asyncSubPackage?: { asyncRoot: string | string[], maxSize?: number } }): { path: string, originalPath: string, disableRecursiveComponent: boolean, asyncRoot?: string } {
    if (typeof rootConfig === 'string') {
      return { path: this.normalizeIndieRoot(rootConfig), originalPath: rootConfig, disableRecursiveComponent: false }
    }
    if (typeof rootConfig.path !== 'string') {
      throw new Error('[taro asyncSubPackage] 配置了 mainPackageRoot 时，path 只支持字符串')
    }
    if (Array.isArray(rootConfig.asyncSubPackage?.asyncRoot)) {
      throw new Error('[taro asyncSubPackage] 配置了 mainPackageRoot 时，asyncRoot 只支持字符串')
    }
    return {
      path: this.normalizeIndieRoot(rootConfig.path),
      originalPath: rootConfig.path,
      disableRecursiveComponent: !!rootConfig.disableRecursiveComponent,
      asyncRoot: rootConfig.asyncSubPackage?.asyncRoot,
    }
  }

  getSubPackageIndieConfigs (): NormalizedSubPackageIndieConfig[] {
    if (this.subPackageIndieConfigsCache) return this.subPackageIndieConfigsCache

    const appConfig = this.miniPlugin.appConfig
    const subPackageIndie = appConfig?.subPackageIndie
    if (!Array.isArray(subPackageIndie)) {
      this.subPackageIndieConfigsCache = []
      return this.subPackageIndieConfigsCache
    }

    const appPages = new Set(appConfig?.pages || [])

    this.subPackageIndieConfigsCache = subPackageIndie.map(({ mainPackageRoot, subPackageRoots = [] }: SubPackageIndieConfig) => {
      if (mainPackageRoot == null) {
        throw new Error('[taro asyncSubPackage] 配置项缺少 mainPackageRoot，请为每个 subPackageIndie 项配置主入口 root；文件级异步归属请改用顶层 asyncSubPackages。')
      }

      const mainParsed = this.parseIndieRootConfig(mainPackageRoot)
      if (!appPages.has(mainParsed.originalPath) && this.options.logger?.quiet === false) {
        printLog(processTypeEnum.WARNING, 'subPackageIndie', `mainPackageRoot.path "${mainParsed.originalPath}" 未配置在 app.config 的 pages 中，请补充 pages: [..., "${mainParsed.originalPath}"]，否则主包入口页面文件不会生成。`)
      }

      const subParsedList = subPackageRoots.map(root => this.parseIndieRootConfig(root))
      const disableRecursiveComponentRoots = new Set<string>()
      const asyncSubPackageRootMap = new Map<string, string>()

      if (mainParsed.disableRecursiveComponent) {
        disableRecursiveComponentRoots.add(mainParsed.path)
      }
      if (mainParsed.asyncRoot) {
        if (this.options.combination?.config?.sharedRuntime && mainParsed.asyncRoot === SHARED_ASYNC_ROOT) {
          throw new Error(`[taro asyncSubPackage] asyncRoot "${mainParsed.asyncRoot}" 与框架保留目录冲突，请换一个目录名`)
        }
        asyncSubPackageRootMap.set(mainParsed.path, mainParsed.asyncRoot)
      }

      subParsedList.forEach(sub => {
        if (sub.disableRecursiveComponent) {
          disableRecursiveComponentRoots.add(sub.path)
        }
        if (sub.asyncRoot) {
          if (this.options.combination?.config?.sharedRuntime && sub.asyncRoot === SHARED_ASYNC_ROOT) {
            throw new Error(`[taro asyncSubPackage] asyncRoot "${sub.asyncRoot}" 与框架保留目录冲突，请换一个目录名`)
          }
          asyncSubPackageRootMap.set(sub.path, sub.asyncRoot)
        }
      })

      return {
        mainPackageRoot: mainParsed.path,
        subPackageRoots: Array.from(new Set(subParsedList.map(sub => sub.path))),
        disableRecursiveComponentRoots,
        asyncSubPackageRootMap,
      }
    })

    return this.subPackageIndieConfigsCache
  }

  getAllIndieRoots (): string[] {
    if (!this.allIndieRootsCache) {
      this.allIndieRootsCache = Array.from(new Set(
        this.getSubPackageIndieConfigs().flatMap(({ mainPackageRoot, subPackageRoots }) => [
          mainPackageRoot,
          ...subPackageRoots,
        ])
      ))
    }

    return this.allIndieRootsCache
  }

  /**
   * 获取所有配置了 asyncSubPackage 的 root -> asyncRoot 映射
   * key: source root 路径, value: asyncRoot 路径
   */
  getAsyncSubPackageRootMap (): Map<string, string> {
    const result = new Map<string, string>()
    for (const config of this.getSubPackageIndieConfigs()) {
      for (const [sourceRoot, asyncRoot] of config.asyncSubPackageRootMap) {
        result.set(sourceRoot, asyncRoot)
      }
    }
    return result
  }

  /**
   * 获取 asyncSubPackage 运行时路径解析锚点。
   * blended 场景下动态组件实际渲染在 mainPackageRoot 页面上下文中，
   * require.async 也应始终基于当前 mainRoot route 计算到 asyncRoot/index 的相对路径。
   * sourceRoot -> asyncRoot 映射仍用于 chunk/style/template 归属；运行时只需要 mainPackageRoot -> asyncRoot。
   */
  getAsyncSubPackageRuntimeRoots (): AsyncSubPackageRuntimeRoot[] {
    const result: AsyncSubPackageRuntimeRoot[] = []
    const seen = new Set<string>()
    const push = (sourceRoot: string, asyncRoot: string) => {
      const key = `${sourceRoot}\0${asyncRoot}`
      if (seen.has(key)) return
      seen.add(key)
      result.push({ sourceRoot, asyncRoot })
    }

    for (const config of this.getSubPackageIndieConfigs()) {
      const asyncRoots = new Set(config.asyncSubPackageRootMap.values())
      for (const asyncRoot of asyncRoots) {
        push(config.mainPackageRoot, asyncRoot)
      }
    }

    return result
  }

  getAllMainPackageRoots (): string[] {
    if (!this.allMainPackageRootsCache) {
      this.allMainPackageRootsCache = Array.from(new Set(
        this.getSubPackageIndieConfigs()
          .map(item => item.mainPackageRoot)
          .filter((root): root is string => !!root)
      ))
    }

    return this.allMainPackageRootsCache
  }

  hasSubPackageIndieMainPackageRoot (): boolean {
    return this.getAllMainPackageRoots().length > 0
  }

  isRecursiveComponentDisabledForRoot (root: string): boolean {
    return this.getSubPackageIndieConfigs().some(config => config.disableRecursiveComponentRoots.has(root))
  }

  getSubPackageIndieMatch (pageName: string): SubPackageIndieMatch | null {
    if (!this.options.newBlended) return null
    if (this.subPackageIndieMatchCache.has(pageName)) {
      return this.subPackageIndieMatchCache.get(pageName) || null
    }

    const configs = this.getSubPackageIndieConfigs()

    for (const config of configs) {
      if (!config.mainPackageRoot) continue

      if (pageName.startsWith(config.mainPackageRoot + '/') || pageName === config.mainPackageRoot) {
        const match = {
          config,
          root: config.mainPackageRoot,
          isMainPackageRoot: true,
        }
        this.subPackageIndieMatchCache.set(pageName, match)
        return match
      }

      for (const root of config.subPackageRoots) {
        if (pageName.startsWith(root + '/') || pageName === root) {
          const match = {
            config,
            root,
            isMainPackageRoot: false,
          }
          this.subPackageIndieMatchCache.set(pageName, match)
          return match
        }
      }
    }

    this.subPackageIndieMatchCache.set(pageName, null)
    return null
  }

  isInSubPackageIndieRoot (pageName: string): string | null {
    return this.getSubPackageIndieMatch(pageName)?.root || null
  }

  getModuleSourceContent (module: any): string {
    try {
      const source = module?.originalSource?.()
      if (!source || typeof source.source !== 'function') return ''
      return String(source.source() || '')
    } catch (_err) {
      return ''
    }
  }

  getModuleResource (module: any): string | undefined {
    const resource = module?.resource || module?.rootModule?.resource
    return typeof resource === 'string' ? resource : undefined
  }

  getModuleComponentMeta (module: any) {
    return module?.buildInfo?.[TARO_COMPONENT_META_BUILD_INFO_KEY] || module
  }

  collectResolvedRequestsFromModules (compilation: Compilation, modules?: Iterable<any>) {
    if (!this.options.newBlended) return

    const moduleGraph = compilation?.moduleGraph
    if (!moduleGraph || typeof moduleGraph.getOutgoingConnections !== 'function') return

    const targetModules = modules || compilation?.modules
    if (!targetModules) return

    for (const module of targetModules as Iterable<any>) {
      const issuer = this.getModuleResource(module)
      if (!issuer) continue

      const connections = moduleGraph.getOutgoingConnections(module)
      if (!connections) continue

      for (const connection of connections) {
        const request = connection?.dependency?.request
        const resource = this.getModuleResource(connection?.module)
        if (typeof request === 'string' && request && resource) {
          this.setResolvedRequestResource(issuer, request, resource)
        }
      }
    }
  }

  collectFlattenedModules (module: any, collected: Set<any>, visited = new Set<any>()) {
    if (!module || visited.has(module)) return

    visited.add(module)
    collected.add(module)

    const nestedModuleCollections = [module.rootModule, module.modules, module._modules]

    nestedModuleCollections.forEach(item => {
      if (!item) return

      if (item && typeof item[Symbol.iterator] === 'function') {
        for (const nested of item) {
          this.collectFlattenedModules(nested, collected, visited)
        }
      } else {
        this.collectFlattenedModules(item, collected, visited)
      }
    })
  }

  getCompilationModuleResourceMap (compilation: Compilation) {
    const moduleMap = new Map<string, any>()

    for (const module of compilation.modules as Iterable<any>) {
      const flattenedModules = new Set<any>()
      this.collectFlattenedModules(module, flattenedModules)

      flattenedModules.forEach(flattenedModule => {
        const resource = this.getModuleResource(flattenedModule)
        if (resource) {
          moduleMap.set(resource, flattenedModule)
        }
      })
    }

    return moduleMap
  }

  getChunksBySubPackageIndieRoot (compilation: Compilation, root: string) {
    const chunks = new Set<any>()

    this.getSubPackageIndieEntriesByRoot(root).forEach(({ name }) => {
      const entryChunk = (Array.from(compilation.chunks) as any[]).find(chunk => chunk.name === name)
      if (!entryChunk) return

      chunks.add(entryChunk)
      entryChunk.groupsIterable.forEach(group => {
        group.chunks.forEach(chunk => chunks.add(chunk))
      })
    })

    return chunks
  }

  getSubPackageIndieModules (compilation: Compilation, root: string) {
    const modules = new Set<any>()

    this.getChunksBySubPackageIndieRoot(compilation, root).forEach(chunk => {
      for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk)) {
        this.collectFlattenedModules(module, modules)
      }
    })

    return modules
  }

  normalizeModuleRequestMapKey (resource: string | undefined) {
    if (!resource || typeof resource !== 'string') return null

    const resourceWithoutLoader = resource.split('!').pop()
    if (!resourceWithoutLoader) return null

    const resourcePath = resourceWithoutLoader.split('?')[0]
    if (!resourcePath) return null

    return path.normalize(resourcePath)
  }

  getModuleRequestMapKeys (resource: string | undefined) {
    const keys = new Set<string>()

    if (resource && typeof resource === 'string') {
      keys.add(resource)
    }

    const normalizedResource = this.normalizeModuleRequestMapKey(resource)
    if (normalizedResource) {
      keys.add(normalizedResource)
    }

    return Array.from(keys)
  }

  setResolvedRequestResource (issuer: string, request: string, resource: string) {
    this.getModuleRequestMapKeys(issuer).forEach(key => {
      if (!this.moduleRequestMap.has(key)) {
        this.moduleRequestMap.set(key, new Map())
      }

      this.moduleRequestMap.get(key)!.set(request, resource)
    })
  }

  getResolvedRequestResource (issuerResource: string | undefined, request: string) {
    for (const key of this.getModuleRequestMapKeys(issuerResource)) {
      const resolvedResource = this.moduleRequestMap.get(key)?.get(request)
      if (resolvedResource) return resolvedResource
    }
  }

  getResolvedModuleByResource (moduleResourceMap: Map<string, any>, resource: string) {
    const exactModule = moduleResourceMap.get(resource)
    if (exactModule) return exactModule

    const normalizedResource = this.normalizeModuleRequestMapKey(resource)
    if (!normalizedResource) return null

    const normalizedModule = moduleResourceMap.get(normalizedResource)
    if (normalizedModule) return normalizedModule

    for (const [moduleResource, module] of moduleResourceMap.entries()) {
      if (this.normalizeModuleRequestMapKey(moduleResource) === normalizedResource) {
        return module
      }
    }

    return null
  }

  resolveRequestedModule (
    moduleResourceMap: Map<string, any>,
    issuerModule: any,
    request: string
  ) {
    const issuerResource = this.getModuleResource(issuerModule)
    const resolvedResource = this.getResolvedRequestResource(issuerResource, request)

    if (resolvedResource) {
      const resolvedModule = this.getResolvedModuleByResource(moduleResourceMap, resolvedResource)
      if (resolvedModule) return resolvedModule
    }

    if (issuerResource && /^[.\\/]/.test(request)) {
      const requestPath = path.resolve(path.dirname(issuerResource), request)
      const resolvedPath = resolveMainFilePath(requestPath)
      const requestModule = this.getResolvedModuleByResource(moduleResourceMap, resolvedPath)
      if (requestModule) return requestModule
    }

    for (const module of moduleResourceMap.values()) {
      if (!module) continue

      if (module.rawRequest === request || module.userRequest === request || module.request === request) {
        return module
      }
    }

    return null
  }

  resolveImportBindingToTaroComponentName (
    moduleResourceMap: Map<string, any>,
    issuerModule: any,
    binding: any,
    propertyName?: string,
    visited = new Set<string>()
  ): string | null {
    if (!binding?.source) return null

    if (binding.kind === 'namespace') {
      if (!propertyName) return null

      if (binding.source === taroJsComponents) {
        return propertyName
      }

      const targetModule = this.resolveRequestedModule(moduleResourceMap, issuerModule, binding.source)
      if (!targetModule) {
        if (!/^[.\\/]/.test(binding.source)) {
          return propertyName
        }
        return null
      }

      return this.resolveModuleExportToTaroComponentName(moduleResourceMap, targetModule, propertyName, visited)
    }

    const importedName = binding.imported || propertyName
    if (!importedName || importedName === 'default') return null

    if (binding.source === taroJsComponents) {
      return importedName
    }

    const targetModule = this.resolveRequestedModule(moduleResourceMap, issuerModule, binding.source)
    if (!targetModule) {
      if (!/^[.\\/]/.test(binding.source)) {
        return importedName
      }
      return null
    }

    return this.resolveModuleExportToTaroComponentName(moduleResourceMap, targetModule, importedName, visited)
  }

  resolveModuleExportToTaroComponentName (
    moduleResourceMap: Map<string, any>,
    module: any,
    exportName: string,
    visited = new Set<string>()
  ): string | null {
    const moduleResource = this.getModuleResource(module)
    if (!moduleResource) return null

    const visitKey = `${moduleResource}::${exportName}`
    if (visited.has(visitKey)) return null
    visited.add(visitKey)

    const meta = this.getModuleComponentMeta(module)
    const exportBinding = meta?.exportBindings?.[exportName]
    if (exportBinding) {
      if (exportBinding.kind === 'reexport' && exportBinding.source) {
        if (exportBinding.source === taroJsComponents) {
          return exportBinding.imported || exportName
        }

        const targetModule = this.resolveRequestedModule(moduleResourceMap, module, exportBinding.source)
        if (targetModule) {
          const resolvedName = this.resolveModuleExportToTaroComponentName(
            moduleResourceMap,
            targetModule,
            exportBinding.imported || exportName,
            visited
          )

          if (resolvedName) return resolvedName
        }
      }

      if (exportBinding.kind === 'local' && exportBinding.local) {
        const importedBinding = meta?.importedBindings?.[exportBinding.local]
        if (importedBinding) {
          const resolvedName = this.resolveImportBindingToTaroComponentName(
            moduleResourceMap,
            module,
            importedBinding,
            undefined,
            visited
          )

          if (resolvedName) return resolvedName
        }
      }
    }

    for (const source of meta?.exportAllSources || []) {
      if (source === taroJsComponents) {
        return exportName
      }

      const targetModule = this.resolveRequestedModule(moduleResourceMap, module, source)
      if (!targetModule) continue

      const resolvedName = this.resolveModuleExportToTaroComponentName(moduleResourceMap, targetModule, exportName, visited)
      if (resolvedName) return resolvedName
    }

    return null
  }

  resolveUsedComponentRefToTaroComponentName (moduleResourceMap: Map<string, any>, module: any, componentRef: any) {
    if (!componentRef) return null
    const meta = this.getModuleComponentMeta(module)

    if (componentRef.kind === 'identifier') {
      const binding = meta?.importedBindings?.[componentRef.name]
      if (!binding) {
        return componentRef.name
      }

      const resolvedName = this.resolveImportBindingToTaroComponentName(moduleResourceMap, module, binding)
      return resolvedName || componentRef.name
    }

    if (componentRef.kind === 'member') {
      const binding = meta?.importedBindings?.[componentRef.object]
      if (!binding) {
        return componentRef.property || null
      }

      const resolvedName = this.resolveImportBindingToTaroComponentName(moduleResourceMap, module, binding, componentRef.property)
      return resolvedName || componentRef.property || null
    }

    return null
  }

  shouldSkipSubPackageIndieModule (module: any, root: string) {
    const resource = this.getModuleResource(module)
    if (typeof resource !== 'string' || !isPathInsideOf(this.options.sourceDir, resource)) {
      return false
    }

    const componentName = this.miniPlugin.getComponentName(resource)
    const targetRoot = this.isInSubPackageIndieRoot(componentName)

    return !!targetRoot && targetRoot !== root
  }

  collectModuleResolvedComponentIncludes (compilation: Compilation, root: string) {
    const includes = new Set<string>()
    const moduleResourceMap = this.getCompilationModuleResourceMap(compilation)

    for (const module of this.getSubPackageIndieModules(compilation, root)) {
      if (this.shouldSkipSubPackageIndieModule(module, root)) continue

      const meta = this.getModuleComponentMeta(module)

      for (const elementName of meta?.elementNameSet || []) {
        if (!this.miniPlugin.getComponentConfig().thirdPartyComponents.has(elementName)) {
          includes.add(elementName)
        }
      }

      for (const binding of Object.values(meta?.importedBindings || {})) {
        const resolvedComponentName = this.resolveImportBindingToTaroComponentName(
          moduleResourceMap,
          module,
          binding
        )

        if (!resolvedComponentName) continue

        const dashedName = this.toDashedComponentName(resolvedComponentName)
        if (!this.miniPlugin.getComponentConfig().thirdPartyComponents.has(dashedName)) {
          includes.add(dashedName)
        }
      }

      for (const componentRef of meta?.usedComponentRefs || []) {
        const resolvedComponentName = this.resolveUsedComponentRefToTaroComponentName(moduleResourceMap, module, componentRef)
        if (!resolvedComponentName) continue

        const dashedName = this.toDashedComponentName(resolvedComponentName)
        if (!this.miniPlugin.getComponentConfig().thirdPartyComponents.has(dashedName)) {
          includes.add(dashedName)
        }
      }
    }

    return includes
  }

  expandScopedIncludes (includes: Set<string>) {
    const scopedIncludes = new Set(includes)

    if (scopedIncludes.has('view')) {
      scopedIncludes.add('catch-view')
      scopedIncludes.add('static-view')
      scopedIncludes.add('pure-view')
      scopedIncludes.add('click-view')
    }
    if (scopedIncludes.has('image')) {
      scopedIncludes.add('static-image')
    }
    if (scopedIncludes.has('text')) {
      scopedIncludes.add('static-text')
    }

    return scopedIncludes
  }

  toDashedComponentName (componentName: string) {
    return componentName.replace(/[A-Z]/g, (match, offset) => `${offset === 0 ? '' : '-'}${match.toLowerCase()}`)
  }

  collectScopedInnerComponents (compilation: Compilation, root: string) {
    const includes = new Set<string>()

    const scopedIncludes = this.miniPlugin.getComponentConfig().scopedIncludes.get(root)
    if (scopedIncludes && scopedIncludes.size > 0) {
      scopedIncludes.forEach(name => includes.add(name))
    }

    this.collectModuleResolvedComponentIncludes(compilation, root).forEach(name => includes.add(name))

    const finalIncludes = includes.size > 0
      ? includes
      : new Set<string>(this.miniPlugin.getComponentConfig().includes as Iterable<string>)

    return this.expandScopedIncludes(finalIncludes)
  }

  isSubPackageIndieRootUsingCustomWrapperByModules (compilation: Compilation, root: string) {
    const moduleResourceMap = this.getCompilationModuleResourceMap(compilation)

    for (const module of this.getSubPackageIndieModules(compilation, root)) {
      if (this.shouldSkipSubPackageIndieModule(module, root)) continue

      const meta = this.getModuleComponentMeta(module)

      for (const componentRef of meta?.usedComponentRefs || []) {
        const resolvedComponentName = this.resolveUsedComponentRefToTaroComponentName(moduleResourceMap, module, componentRef)
        if (resolvedComponentName === 'CustomWrapper') {
          return true
        }
      }
    }

    return false
  }

  isSubPackageIndieRootUsingCustomWrapper (
    compilation: Compilation,
    root: string,
    scopedThirdPartyComponents?: Map<string, Set<string>>
  ) {
    if (scopedThirdPartyComponents?.has(customWrapperName)) {
      return true
    }

    let cache = this.rootUsingCustomWrapperByCompilation.get(compilation)
    if (!cache) {
      cache = new Map<string, boolean>()
      this.rootUsingCustomWrapperByCompilation.set(compilation, cache)
    }
    if (cache.has(root)) {
      return cache.get(root) || false
    }

    const usingCustomWrapper = this.isSubPackageIndieRootUsingCustomWrapperByModules(compilation, root)
    cache.set(root, usingCustomWrapper)
    return usingCustomWrapper
  }

  resolveUsingComponentTarget (filePath: string, componentPath: string) {
    if (componentPath.startsWith('plugin://')) return null

    let sourcePath = componentPath

    if (path.isAbsolute(componentPath)) {
      sourcePath = fs.existsSync(componentPath)
        ? componentPath
        : path.resolve(this.options.sourceDir, `.${componentPath}`)
    } else {
      const isRelativePath = /^[.\\/]/
      if (!isRelativePath.test(componentPath)) return null
      sourcePath = path.resolve(path.dirname(filePath), componentPath)
    }

    const targetPath = resolveMainFilePath(sourcePath)
    const targetName = this.miniPlugin.getComponentName(targetPath)

    return {
      path: targetPath,
      name: targetName,
      root: this.isInSubPackageIndieRoot(targetName),
    }
  }

  cloneThirdPartyComponent (
    thirdPartyComponents: Map<string, Set<string>>,
    componentName: string
  ) {
    const attrs = this.miniPlugin.getComponentConfig().thirdPartyComponents.get(componentName)
    if (!attrs || thirdPartyComponents.has(componentName)) return

    thirdPartyComponents.set(componentName, new Set(attrs))
  }

  getSubPackageIndieEntriesByRoot (root: string) {
    if (!this.entriesByRootCache) {
      const entriesByRoot = new Map<string, Map<string, any>>()

      ;[...this.miniPlugin.pages, ...this.miniPlugin.components].forEach(item => {
        const indieRoot = this.isInSubPackageIndieRoot(item.name)
        if (!indieRoot) return

        if (!entriesByRoot.has(indieRoot)) {
          entriesByRoot.set(indieRoot, new Map<string, any>())
        }
        entriesByRoot.get(indieRoot)!.set(item.name, item)
      })

      this.entriesByRootCache = new Map<string, any[]>()
      entriesByRoot.forEach((entries, indieRoot) => {
        this.entriesByRootCache!.set(indieRoot, Array.from(entries.values()))
      })
    }

    return this.entriesByRootCache.get(root) || []
  }

  getSubPackageIndieRootEntry (root: string) {
    const entries = this.getSubPackageIndieEntriesByRoot(root)
    return entries.find(entry => entry.name === `${root}/index`) || entries.find(entry => entry.name === root) || entries[0]
  }

  getSubPackageIndieRootConfigContent (root: string) {
    if (this.rootConfigContentCache.has(root)) {
      return this.rootConfigContentCache.get(root)
    }

    const entry = this.getSubPackageIndieRootEntry(root)
    const content = entry
      ? this.miniPlugin.filesConfig[this.miniPlugin.getConfigFilePath(entry.name)]?.content
      : undefined

    this.rootConfigContentCache.set(root, content)
    return content
  }

  getSubPackageIndieRootUsingComponents (root: string) {
    const content = this.getSubPackageIndieRootConfigContent(root)
    return {
      ...content?.usingComponents,
    }
  }

  getSubPackageIndieRootComponentPlaceholder (root: string) {
    const content = this.getSubPackageIndieRootConfigContent(root)
    const componentPlaceholder = content?.componentPlaceholder
    if (!componentPlaceholder || Object.keys(componentPlaceholder).length === 0) return undefined

    return {
      ...componentPlaceholder,
    }
  }

  isForceCustomWrapperEnabledForRoot (root: string): boolean {
    if (this.options.template.isSupportRecursive) return false
    if (this.forceCustomWrapperByRootCache.has(root)) {
      return this.forceCustomWrapperByRootCache.get(root) || false
    }

    const entries = this.getSubPackageIndieEntriesByRoot(root)
    for (const entry of entries) {
      if (entry?.isNative) continue

      const content = this.miniPlugin.filesConfig[this.miniPlugin.getConfigFilePath(entry.name)]?.content as { forceCustomWrapper?: boolean } | undefined
      if (content?.forceCustomWrapper) {
        this.forceCustomWrapperByRootCache.set(root, true)
        return true
      }
    }

    this.forceCustomWrapperByRootCache.set(root, false)
    return false
  }

  getComponentByName (componentName: string) {
    if (!this.componentByNameCache) {
      this.componentByNameCache = new Map<string, any>()
      ;[...this.miniPlugin.pages, ...this.miniPlugin.components].forEach(item => {
        this.componentByNameCache!.set(item.name, item)
      })
    }

    return this.componentByNameCache.get(componentName)
  }

  getScopedSubPackageIndieComponentConfig (compilation: Compilation, root: string) {
    let cache = this.scopedComponentConfigByCompilation.get(compilation)
    if (!cache) {
      cache = new Map<string, any>()
      this.scopedComponentConfigByCompilation.set(compilation, cache)
    }
    if (cache.has(root)) {
      return cache.get(root)
    }

    const thirdPartyComponents = new Map<string, Set<string>>()
    const queue = [...this.getSubPackageIndieEntriesByRoot(root)]
    const visited = new Set<string>()

    while (queue.length) {
      const current = queue.shift()
      if (!current || visited.has(current.name)) continue

      visited.add(current.name)

      const fileConfig = this.miniPlugin.filesConfig[this.miniPlugin.getConfigFilePath(current.name)]?.content
      const usingComponents = fileConfig?.usingComponents
      if (!usingComponents) continue

      for (const [componentName, componentValue] of Object.entries(usingComponents)) {
        if (componentName === customWrapperName) {
          this.cloneThirdPartyComponent(thirdPartyComponents, componentName)
          continue
        }

        if (!this.miniPlugin.getComponentConfig().thirdPartyComponents.has(componentName)) continue

        const componentPath = componentValue instanceof Array ? componentValue[0] : componentValue
        const target = this.resolveUsingComponentTarget(current.path!, componentPath)

        this.cloneThirdPartyComponent(thirdPartyComponents, componentName)

        if (!target) continue

        const targetComponent = this.getComponentByName(target.name)
        if (targetComponent && (!target.root || target.root === root) && !visited.has(targetComponent.name)) {
          queue.push(targetComponent)
        }
      }
    }

    const scopedComponentConfig = {
      includes: this.collectScopedInnerComponents(compilation, root),
      exclude: new Set(this.miniPlugin.getComponentConfig().exclude),
      thirdPartyComponents,
      includeAll: false,
      skipRecursiveComponent: false,
    }
    cache.set(root, scopedComponentConfig)
    return scopedComponentConfig
  }

  generateSubPackageIndieScriptFile (compilation: Compilation, compiler: Compiler, filePath: string, content: string) {
    const { RawSource } = compiler.webpack.sources
    compilation.assets[this.miniPlugin.getTargetFilePath(filePath, '.js')] = new RawSource(content)
  }

  createRecursiveComponentWrapperSource (componentName?: string, forceCustomWrapper = false) {
    const args: string[] = []
    if (componentName) {
      args.push(JSON.stringify(componentName))
    } else if (forceCustomWrapper) {
      args.push('undefined')
    }
    if (forceCustomWrapper) {
      args.push('true')
    }
    return `const registerRecursiveComponent = globalThis.__taroRegisterRecursiveComponent

if (typeof registerRecursiveComponent !== 'function') {
  throw new Error('globalThis.__taroRegisterRecursiveComponent is not a function')
}

registerRecursiveComponent(${args.join(', ')})
`
  }

  generateSubPackageIndieFiles (
    compilation: Compilation,
    compiler: Compiler,
    template: RecursiveTemplate | UnRecursiveTemplate,
    baseTemplateName: string
  ): Set<string> {
    const customWrapperRoots = new Set<string>()
    if (!this.getSubPackageIndieConfigs().length) return customWrapperRoots

    const allIndieRoots = this.getAllIndieRoots()

    allIndieRoots.forEach(root => {
      const scopedComponentConfig = this.getScopedSubPackageIndieComponentConfig(compilation, root)

      const isRecursiveDisabled = this.isRecursiveComponentDisabledForRoot(root)
      if (isRecursiveDisabled) {
        scopedComponentConfig.skipRecursiveComponent = true
      }

      const forceCustomWrapperForRoot = isRecursiveDisabled
        ? false
        : this.isForceCustomWrapperEnabledForRoot(root)

      const isRootUsingCustomWrapper = isRecursiveDisabled
        ? false
        : this.isSubPackageIndieRootUsingCustomWrapper(
          compilation,
          root,
          scopedComponentConfig.thirdPartyComponents,
        )
      if (isRootUsingCustomWrapper) {
        customWrapperRoots.add(root)
        if (!scopedComponentConfig.thirdPartyComponents.has(customWrapperName)) {
          const attrs = this.miniPlugin.getComponentConfig().thirdPartyComponents.get(customWrapperName)
          scopedComponentConfig.thirdPartyComponents.set(customWrapperName, new Set(attrs || []))
        }
      }

      this.miniPlugin.generateTemplateFile(
        compilation,
        compiler,
        `${root}/${baseTemplateName}`,
        template.buildTemplate,
        scopedComponentConfig
      )

      this.miniPlugin.generateXSFile(compilation, compiler, `${root}/utils`)

      if (!template.isSupportRecursive && !isRecursiveDisabled) {
        this.generateSubPackageIndieScriptFile(
          compilation,
          compiler,
          `${root}/${baseCompName}`,
          this.createRecursiveComponentWrapperSource(undefined, forceCustomWrapperForRoot)
        )
        this.miniPlugin.generateTemplateFile(
          compilation,
          compiler,
          `${root}/${baseCompName}`,
          template.buildBaseComponentTemplate,
          this.options.fileType.templ
        )

        const compConfig: Record<string, any> = {
          component: true,
          styleIsolation: STYLE_ISOLATION_APPLY_SHARED,
          usingComponents: {
            [baseCompName]: `./${baseCompName}`,
          },
        }
        if (isRootUsingCustomWrapper) {
          compConfig.usingComponents[customWrapperName] = `./${customWrapperName}`
        }
        this.miniPlugin.generateConfigFile(compilation, compiler, `${root}/${baseCompName}`, compConfig as Config & { component?: boolean })
      }

      if (isRootUsingCustomWrapper) {
        this.generateSubPackageIndieScriptFile(
          compilation,
          compiler,
          `${root}/${customWrapperName}`,
          this.createRecursiveComponentWrapperSource(customWrapperName, forceCustomWrapperForRoot)
        )
        this.miniPlugin.generateTemplateFile(
          compilation,
          compiler,
          `${root}/${customWrapperName}`,
          template.buildCustomComponentTemplate,
          this.options.fileType.templ
        )

        const customWrapperConfig: Record<string, any> = {
          component: true,
          styleIsolation: STYLE_ISOLATION_APPLY_SHARED,
          usingComponents: {
            ...this.getSubPackageIndieRootUsingComponents(root),
            [baseCompName]: `./${baseCompName}`,
            [customWrapperName]: `./${customWrapperName}`,
          },
        }
        const componentPlaceholder = this.getSubPackageIndieRootComponentPlaceholder(root)
        if (componentPlaceholder) {
          customWrapperConfig.componentPlaceholder = componentPlaceholder
        }
        this.miniPlugin.generateConfigFile(compilation, compiler, `${root}/${customWrapperName}`, customWrapperConfig as Config & { component?: boolean })
      }
    })

    return customWrapperRoots
  }

  cleanSubPackageIndieAppConfig (compilation: Compilation, compiler: Compiler) {
    const { RawSource } = compiler.webpack.sources
    const appCfgPath = this.miniPlugin.getConfigFilePath(this.miniPlugin.appEntry)
    const appCfgName = path.basename(appCfgPath).replace(path.extname(appCfgPath), '')
    const fc = this.miniPlugin.filesConfig?.[appCfgName]
    if (!fc?.content) return

    delete fc.content.subPackageIndie
    delete fc.content.asyncSubPackages
    compilation.assets[this.miniPlugin.getConfigPath(appCfgName)] = new RawSource(JSON.stringify(fc.content, null, 2))
  }

  generateMainPackageRuntimeFiles (compilation: Compilation, compiler: Compiler) {
    const { commonChunks, fileType } = this.options
    const mainPackageRoots = this.getAllMainPackageRoots()
    if (!mainPackageRoots.length) return

    const styleExt = fileType.style
    const templateExt = fileType.templ
    const runtimeChunks = ['app', ...commonChunks]
    const commonTemplates = `common-templates${templateExt}`
    const appJsContent = compilation.assets['app.js']
    let patchedAppJsContent = appJsContent

    if (appJsContent) {
      const { RawSource } = compiler.webpack.sources
      const originalSource = String((appJsContent as any).source?.() || String(appJsContent))
      const registrarExpr = this.buildRecursiveComponentRegistrarExpr()
      let patchedSource = originalSource

      if (/,\s*exports\.taroApp\s*=/.test(patchedSource)) {
        patchedSource = patchedSource.replace(/,\s*exports\.taroApp\s*=/, `,${registrarExpr},exports.taroApp=`)
      } else {
        patchedSource = patchedSource.replace(/exports\.taroApp\s*=/, `;${registrarExpr};exports.taroApp=`)
      }

      patchedAppJsContent = new RawSource(patchedSource)
    }

    mainPackageRoots.forEach(mainPackageRoot => {
      runtimeChunks.forEach(chunkName => {
        const jsFile = `${chunkName}.js`
        if (compilation.assets[jsFile]) {
          const jsContent = chunkName === 'app'
            ? patchedAppJsContent
            : compilation.assets[jsFile]

          compilation.assets[`${mainPackageRoot}/${jsFile}`] = jsContent
        }

        const cssFile = `${chunkName}${styleExt}`
        if (compilation.assets[cssFile]) {
          compilation.assets[`${mainPackageRoot}/${cssFile}`] = compilation.assets[cssFile]
        }
      })

      const appOriginCss = `app-origin${styleExt}`
      if (compilation.assets[appOriginCss]) {
        compilation.assets[`${mainPackageRoot}/${appOriginCss}`] = compilation.assets[appOriginCss]
      }

      if (compilation.assets[commonTemplates]) {
        compilation.assets[`${mainPackageRoot}/${commonTemplates}`] = compilation.assets[commonTemplates]
      }
    })
  }
}
