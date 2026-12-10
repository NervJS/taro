import path from 'node:path'

import { normalizePath } from '@tarojs/helper'
import { getDefaultMiniTerserOptions } from '@tarojs/runner-utils'
import { BaseBuildNativePluginConfig } from '@tarojs/runner-utils/bundler/config/BuildNativePlugin'
import { type IRule } from '@tarojs/runner-utils/bundler/config/BundlerModule'
import { getMiniBaseConfigMerge } from '@tarojs/runner-utils/bundler/config/MiniBaseConfig'
import {
  applyMiniCombinationProcess,
  getMiniAliasConfig,
  getMiniOptimizationConfig,
  getMiniOutputConfig
} from '@tarojs/runner-utils/bundler/config/MiniCombination'
import { BaseMiniModule } from '@tarojs/runner-utils/bundler/config/MiniModule'
import { BaseMiniPluginConfig } from '@tarojs/runner-utils/bundler/config/MiniPluginConfig'
import { StaticMiniSplitChunksPlugin } from '@tarojs/runner-utils/bundler/splitChunks'

import { fillMissingRuntimeAlias } from '../compat/runtimeAlias'
import MiniPlugin, { BuildNativePlugin } from '../plugins/MiniPlugin'
import { componentConfig } from '../utils/context'
import { BaseConfig, Combination, mergeRspackChain, RspackModule, RspackPlugin } from './base'

import type { EntryObject } from '@rspack/core'
import type { IFileType, IMiniBuildConfig } from '../utils/rspack'

export class MiniBaseConfig extends BaseConfig {
  defaultTerserOptions = getDefaultMiniTerserOptions()

  constructor (appPath: string, config: Partial<IMiniBuildConfig>) {
    super(appPath, config)
    const baseConfigMerge = getMiniBaseConfigMerge(appPath, require.resolve('regenerator-runtime'))
    fillMissingRuntimeAlias(baseConfigMerge.resolve)
    this.chain.merge(baseConfigMerge)
    this.setMinimizer(config, this.defaultTerserOptions)
  }
}

export class MiniRspackPlugin extends BaseMiniPluginConfig<MiniCombination> {
  splitChunksInstance?: StaticMiniSplitChunksPlugin

  protected getPluginHelper () {
    return RspackPlugin
  }

  getMiniSplitChunksPlugin () {
    const { fileType, optimizeMainPackage } = this.combination
    if (!optimizeMainPackage?.enable) return

    this.splitChunksInstance = new StaticMiniSplitChunksPlugin({
      ...optimizeMainPackage,
      fileType,
      combination: this.combination
    })
    const instance = this.splitChunksInstance
    return RspackPlugin.getPlugin(
      class BoundMiniSplitChunksPlugin {
        apply (compiler: any) {
          instance.apply(compiler)
        }
      },
      []
    )
  }

  protected getMiniPluginClass (isBuildNativeComp: boolean) {
    return isBuildNativeComp ? BuildNativePlugin : MiniPlugin
  }
}

export class MiniRspackModule extends BaseMiniModule<MiniCombination> {
  protected getModuleClass () {
    return RspackModule
  }

  protected getBaseScriptRule (): IRule {
    return RspackModule.getScriptRule(this.combination.config.onParseCreateElement, this.combination.appPath)
  }

  protected getExtraRules (): Record<string, IRule> {
    if (!this.combination.isBuildNativeComp) return {}
    const rawRuntimePath = this.combination.config.runtimePath
    const runtimePath = Array.isArray(rawRuntimePath)
      ? rawRuntimePath.map(p => (typeof p === 'string' ? normalizePath(p) : p))
      : (typeof rawRuntimePath === 'string' ? normalizePath(rawRuntimePath) : rawRuntimePath)
    return {
      taroRuntime: {
        test: /@tarojs[\\/]runtime/,
        enforce: 'post',
        use: [RspackModule.getLoader('@tarojs/taro-loader/lib/taro-runtime', {
          runtimePath
        })]
      }
    }
  }
}

export class MiniCombination extends Combination<IMiniBuildConfig> {
  buildNativePlugin: BaseBuildNativePluginConfig<MiniCombination, EntryObject>
  fileType: IFileType
  isBuildPlugin = false
  optimizeMainPackage: { enable?: boolean, exclude?: any[] } = {
    enable: true
  }

  process (config: Partial<IMiniBuildConfig>) {
    applyMiniCombinationProcess({
      combination: this,
      config,
      baseConfig: new MiniBaseConfig(this.appPath, config),
      createBuildNativePlugin: () => new BaseBuildNativePluginConfig<MiniCombination, EntryObject>(this),
      createMiniPlugin: () => new MiniRspackPlugin(this),
      createMiniModule: () => new MiniRspackModule(this),
      componentConfig,
      mergeChain: mergeRspackChain
    })
  }

  getEntry (entry: IMiniBuildConfig['entry']) {
    return this.isBuildPlugin ? this.buildNativePlugin.entry : entry
  }

  getOutput ({ publicPath, globalObject, isBuildPlugin, output }) {
    return getMiniOutputConfig({
      outputDir: this.outputDir,
      publicPath,
      globalObject,
      isBuildPlugin,
      output
    })
  }

  getAlias () {
    return getMiniAliasConfig(this.config)
  }

  getOptimization (miniPlugin: MiniRspackPlugin) {
    return getMiniOptimizationConfig({
      // Rspack 下 optimizeMainPackage 通过 splitChunks.cacheGroups 实现，而非 webpack5 的独立插件
      extraCacheGroups: miniPlugin.splitChunksInstance?.getCacheGroups() || {},
      // 模板文件随 rspack-runner 发布在 node_modules 内，不能被归入 vendors / taro 公共包
      excludeDirs: [path.resolve(__dirname, '..', 'template')]
    })
  }
}
