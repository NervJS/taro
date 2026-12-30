import path from 'node:path'

import {
  fs,
  isAliasPath,
  readConfig,
  recursiveMerge,
  replaceAliasPath,
  resolveMainFilePath
} from '@tarojs/helper'
import { isArray, isFunction } from '@tarojs/shared'

import defaultConfig from '../../defaultConfig/defaultConfig.mini'
import { miniTemplateLoader, QUERY_IS_NATIVE_COMP } from '../../mini/native-support'
import { getComponentName } from '../../utils'
import { componentConfig } from '../../utils/component'
import { CompilerContext } from './base'

import type { PageConfig } from '@tarojs/taro'
import type {
  ViteAppMeta,
  ViteFileType,
  ViteMiniBuildConfig,
  ViteMiniCompilerContext,
  ViteNativeCompMeta,
  VitePageMeta
} from '@tarojs/taro/types/compile/viteCompilerContext'
import type { PluginContext } from 'rollup'

export class TaroCompilerContext extends CompilerContext<ViteMiniBuildConfig> implements ViteMiniCompilerContext {
  fileType: ViteFileType
  commonChunks: string[]
  nativeComponents = new Map<string, ViteNativeCompMeta>()

  constructor (appPath: string, taroConfig: ViteMiniBuildConfig) {
    super(appPath, taroConfig)

    this.fileType = this.taroConfig.fileType
    this.commonChunks = this.getCommonChunks()
    this.app = this.getApp()
    this.collectNativeComponents(this.app)
    this.pages = this.getPages()
    this.collectCustomTabBar()
  }

  processConfig () {
    this.taroConfig = recursiveMerge({}, defaultConfig, this.rawTaroConfig)
  }

  getCommonChunks () {
    const { commonChunks } = this.taroConfig
    const defaultCommonChunks = ['runtime', 'vendors', 'taro', 'common']
    let customCommonChunks: string[] = defaultCommonChunks
    if (isFunction(commonChunks)) {
      customCommonChunks = (commonChunks as ((commonChunks: string[]) => string[]))(defaultCommonChunks.concat()) || defaultCommonChunks
    } else if (isArray(commonChunks) && commonChunks!.length) {
      customCommonChunks = commonChunks as string []
    }
    return customCommonChunks
  }

  compilePage = (pageName: string): VitePageMeta => {
    const { sourceDir, frameworkExts } = this

    const scriptPath = resolveMainFilePath(path.join(sourceDir, pageName), frameworkExts)
    const templatePath = this.getTemplatePath(scriptPath)
    const isNative = this.isNativePageORComponent(templatePath)
    const configPath = isNative
      ? this.getConfigPath(scriptPath)
      : this.getConfigFilePath(scriptPath)
    const config: PageConfig = readConfig(configPath, this.taroConfig) || {}

    const pageMeta = {
      name: pageName,
      scriptPath,
      configPath,
      config,
      isNative,
      templatePath: isNative ? templatePath : undefined,
      cssPath: isNative ? this.getStylePath(scriptPath) : undefined,
    }

    this.filesConfig[this.getConfigFilePath(pageMeta.name)] = {
      path: configPath,
      content: config
    }
    this.collectNativeComponents(pageMeta)
    this.configFileList.push(pageMeta.configPath)

    return pageMeta
  }

  collectCustomTabBar () {
    if (!this.app.config.tabBar?.custom) return

    const customTabBarName = 'custom-tab-bar/index'
    const scriptPath = resolveMainFilePath(path.join(this.sourceDir, customTabBarName), this.frameworkExts)
    if (!fs.existsSync(scriptPath)) return

    this.pages.push(this.compilePage(customTabBarName))
  }

  resolvePageImportPath (scriptPath: string, importPath: string) {
    const alias = this.taroConfig.alias
    if (isAliasPath(importPath, alias)) {
      importPath = replaceAliasPath(scriptPath, importPath, alias)
    }
    return importPath
  }

  collectNativeComponents (meta: ViteAppMeta | VitePageMeta | ViteNativeCompMeta): ViteNativeCompMeta[] {
    const { name, scriptPath, config } = meta
    const { usingComponents } = config

    const list: ViteNativeCompMeta[] = []
    if (!usingComponents) return list

    const registerThirdPartyComponent = (compName: string) => {
      if (!meta.isNative && !componentConfig.thirdPartyComponents.has(compName)) {
        componentConfig.thirdPartyComponents.set(compName, new Set())
      }
    }

    Object.entries(usingComponents).forEach(([compName, value]) => {
      const compPath = value instanceof Array ? value[0] : value
      // 插件组件由小程序平台提供，只需收集模板标签，无需解析本地文件。
      if (compPath.startsWith('plugin://')) {
        usingComponents[compName] = compPath
        registerThirdPartyComponent(compName)
        return
      }

      usingComponents[compName] = this.resolvePageImportPath(scriptPath, compPath)
      const compScriptPath = resolveMainFilePath(path.resolve(path.dirname(scriptPath), compPath))
      if (this.nativeComponents.has(compScriptPath)) return

      const configPath = this.getConfigPath(compScriptPath)
      const templatePath = this.getTemplatePath(compScriptPath)
      const cssPath = this.getStylePath(compScriptPath)

      if (!fs.existsSync(compScriptPath)) {
        return this.logger.warn(`找不到页面 ${name} 依赖的自定义组件：${compScriptPath}`)
      }

      const nativeCompMeta: ViteNativeCompMeta = {
        name: getComponentName(this, compScriptPath),
        exportName: 'default',
        scriptPath: compScriptPath,
        configPath,
        config: readConfig(configPath) || {},
        templatePath,
        cssPath,
        isNative: true
      }

      this.filesConfig[this.getConfigFilePath(nativeCompMeta.name)] = {
        path: configPath,
        content: nativeCompMeta.config
      }
      this.nativeComponents.set(compScriptPath, nativeCompMeta)
      this.configFileList.push(nativeCompMeta.configPath)
      registerThirdPartyComponent(compName)

      list.push(...this.collectNativeComponents(nativeCompMeta), nativeCompMeta)
    })
    return list
  }

  generateNativeComponent (rollupCtx: PluginContext, meta: ViteNativeCompMeta, implicitlyLoadedAfterOneOf: string[] = []) {
    if (meta.isGenerated) return

    rollupCtx.emitFile({
      type: 'chunk',
      id: meta.scriptPath + QUERY_IS_NATIVE_COMP,
      fileName: this.getScriptPath(meta.name),
      implicitlyLoadedAfterOneOf,
    })
    const source = miniTemplateLoader(rollupCtx, meta.templatePath, this.sourceDir)
    rollupCtx.emitFile({
      type: 'asset',
      fileName: this.getTemplatePath(meta.name),
      source
    })
    meta.cssPath && rollupCtx.addWatchFile(meta.cssPath)
    meta.isGenerated = true
  }

  computeForceCustomWrapper (): boolean {
    if (this.taroConfig.template.isSupportRecursive) return false
    for (const page of this.pages) {
      if (page.isNative) continue
      const content = this.filesConfig[this.getConfigFilePath(page.name)]?.content as { forceCustomWrapper?: boolean } | undefined
      if (content?.forceCustomWrapper) return true
    }
    return false
  }

  /** 工具函数 */
  getScriptPath (filePath: string) {
    return this.getTargetFilePath(filePath, this.fileType.script)
  }

  getTemplatePath (filePath: string) {
    return this.getTargetFilePath(filePath, this.fileType.templ)
  }

  getStylePath (filePath: string) {
    return this.getTargetFilePath(filePath, this.fileType.style)
  }

  getConfigPath (filePath: string) {
    return this.getTargetFilePath(filePath, this.fileType.config)
  }
}
