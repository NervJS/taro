import { createHash } from 'node:crypto'
import path from 'node:path'

import {
  applyMiniCombinationProcess,
  getMiniAliasConfig,
  getMiniOptimizationConfig,
  getMiniOutputConfig
} from '@tarojs/runner-utils/bundler/config/MiniCombination'

import { getSharedRuntimeGlobalObject, SHARED_GLOBAL_ASYNC } from '../shared-runtime/constants'
import { ASYNC_REACT_MEMBERS, BUILTIN_SHARED_EXTERNAL_KEYS, computeMissingRuntimes, REG_SHARED_REACT, resolveSharedExternalKey } from '../shared-runtime/externals'
import { componentConfig } from '../utils/component'
import { BuildNativePlugin } from './BuildNativePlugin'
import { Combination } from './Combination'
import { MiniBaseConfig } from './MiniBaseConfig'
import { MiniWebpackModule } from './MiniWebpackModule'
import { MiniWebpackPlugin } from './MiniWebpackPlugin'

import type SubPackageIndiePlugin from '../plugins/SubPackageIndiePlugin'
import type { IFileType, IMiniBuildConfig } from '../utils/types'

export class MiniCombination extends Combination<IMiniBuildConfig> {
  buildNativePlugin: BuildNativePlugin
  fileType: IFileType
  isBuildPlugin = false
  // subPackageIndie(--new-blended)场景下,MiniPlugin.apply 把 SubPackageIndiePlugin 实例反向挂这里,
  // 供主构建结束后的 buildSharedRuntime 读取 mainPackageRoots(把同步核拷进每个 mainPackageRoot 实现自包含)。
  subPackageIndiePlugin?: SubPackageIndiePlugin
  miniPlugin?: any
  optimizeMainPackage: { enable?: boolean | undefined, exclude?: any[] | undefined } = {
    enable: true
  }

  process (config: Partial<IMiniBuildConfig>) {
    applyMiniCombinationProcess({
      combination: this,
      config,
      baseConfig: new MiniBaseConfig(this.appPath, config),
      createBuildNativePlugin: () => BuildNativePlugin.getPlugin(this),
      createMiniPlugin: () => new MiniWebpackPlugin(this),
      createMiniModule: () => new MiniWebpackModule(this),
      componentConfig,
      getOptimization: () => this.getOptimization(Boolean(config.sharedRuntime)),
      mergeChain: (chain, merged) => {
        const {
          sharedRuntime = false,
          sharedRuntimeExtraPackages = [],
          sharedRuntimeSyncExtraPackages = []
        } = config
        const globalObject = getSharedRuntimeGlobalObject(config)
        // 两类 extraPackages 都属于共享 external 清单，执行时机差异只体现在同步核/异步核 entry 归属。
        const allExtraPackages = [...sharedRuntimeExtraPackages, ...sharedRuntimeSyncExtraPackages]
        const asyncExtraKeys = new Set(sharedRuntimeExtraPackages.filter(key =>
          !BUILTIN_SHARED_EXTERNAL_KEYS.has(key) && !sharedRuntimeSyncExtraPackages.includes(key)))
        const missingRuntimes = sharedRuntime
          ? computeMissingRuntimes(config.runtimePath, sharedRuntimeExtraPackages, sharedRuntimeSyncExtraPackages)
          : []
        // 共享运行时（split 模式）：把 Taro/React 运行时 external 到全局，产物里不再含这些包，
        // 由运行时核（同步核 + 异步核）在加载时挂到平台全局对象供业务包读取。
        const sharedExternals: any[] = sharedRuntime
          ? [({ request, dependencyType }, cb) => {
            const externalKey = resolveSharedExternalKey(request, allExtraPackages, missingRuntimes)
            if (externalKey) {
              const shared = `${globalObject}.${SHARED_GLOBAL_ASYNC}`
              const useAsyncReference = asyncExtraKeys.has(externalKey) || ASYNC_REACT_MEMBERS.includes(externalKey)
              const expression = useAsyncReference
                ? `${shared}.__getAsyncExternal(${JSON.stringify(externalKey)}, ${dependencyType !== 'commonjs'})`
                : `${shared}[${JSON.stringify(externalKey)}]`
              return cb(null, expression)
            }
            cb()
          }]
          : []
        chain.merge({ ...merged, externals: sharedExternals })
      }
    })
  }

  getEntry (entry: IMiniBuildConfig['entry']) {
    return this.isBuildPlugin ? this.buildNativePlugin.entry : entry
  }

  getOutput ({ publicPath, globalObject, isBuildPlugin, output }) {
    if (this.config.sharedRuntime && !output?.chunkLoadingGlobal) {
      // 同一项目重复构建保持稳定，不同项目默认隔离；显式 output 配置仍由接入方负责唯一性。
      const projectId = createHash('sha256').update(path.resolve(this.appPath)).update('\0').update(path.resolve(this.outputDir)).digest('hex').slice(0, 16)
      output = { ...output, chunkLoadingGlobal: `webpackJsonp_${projectId}` }
    }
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

  getOptimization (sharedRuntime = false) {
    const optimization = getMiniOptimizationConfig()
    if (!sharedRuntime) return optimization

    const cacheGroups: Record<string, any> = optimization.splitChunks.cacheGroups
    const vendorsTest = cacheGroups.vendors.test
    cacheGroups.vendors.test = module => {
      // sharedRuntime 下 react 全家桶已 external，从 vendors 剔出，避免产出空 chunk
      if (REG_SHARED_REACT.test(module.rawRequest || '')) return false
      return vendorsTest(module)
    }
    // sharedRuntime 下 @tarojs/* 已 external，不再产出 taro chunk
    delete cacheGroups.taro
    return optimization
  }
}
