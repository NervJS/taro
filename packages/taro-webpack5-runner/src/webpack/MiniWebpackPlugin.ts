import { META_TYPE } from '@tarojs/helper'
import { type PluginArgs } from '@tarojs/runner-utils/bundler/config/BundlerPlugin'
import { BaseMiniPluginConfig } from '@tarojs/runner-utils/bundler/config/MiniPluginConfig'

import BuildNativePlugin from '../plugins/BuildNativePlugin'
import MiniCompileModePlugin from '../plugins/MiniCompileModePlugin'
import MiniPlugin from '../plugins/MiniPlugin'
import MiniSplitChunksPlugin from '../plugins/MiniSplitChunksPlugin'
import TaroInjectSyncCorePlugin, { type ISyncCoreResolveContext } from '../plugins/TaroInjectSyncCorePlugin'
import { SHARED_SYNC_CORE_NAME } from '../shared-runtime/constants'
import WebpackPlugin from './WebpackPlugin'

import type { MiniCombination } from './MiniCombination'

export class MiniWebpackPlugin extends BaseMiniPluginConfig<MiniCombination> {
  protected getPluginHelper () {
    return WebpackPlugin
  }

  getMiniSplitChunksPlugin () {
    const { fileType, optimizeMainPackage } = this.combination
    if (!optimizeMainPackage?.enable) { return }

    return WebpackPlugin.getPlugin(MiniSplitChunksPlugin, [{
      exclude: optimizeMainPackage.exclude,
      fileType,
      combination: this.combination
    }])
  }

  protected getMiniPluginClass (isBuildNativeComp: boolean) {
    return isBuildNativeComp ? BuildNativePlugin : MiniPlugin
  }

  protected getExtraPlugins (): Record<string, { plugin: any, args: PluginArgs }> {
    const plugins = super.getExtraPlugins()
    if (this.combination.config.experimental?.compileMode === true) {
      plugins.taroCompileModePlugin = WebpackPlugin.getPlugin(MiniCompileModePlugin, [{
        combination: this.combination,
      }])
    }

    // 共享运行时（split 模式）：给 app 入口头部注入 require('taro-shared-sync')，
    // 使同步核先于页面注册执行（填共享全局 + 装占位 shim + 触发异步核加载）。
    // native-components 场景:BuildNativePlugin 删了 ENTRY dep,没有 app.js;
    // 每个 native-component 是 META_TYPE.PAGE,需在 PAGE chunk 顶部也注入同步核 require。
    // new-blended(--new-blended)也是本地化组件独立编译,组件顶层同步调 createNativeComponentConfig,
    // 同样需要同步核先就位;此前只按 isBuildNativeComp 判断,漏掉 newBlended 增量,导致组件白屏。
    // 另外 native-components / new-blended 的 comp.js / custom-wrapper.js(META_TYPE.STATIC)会被
    // 宿主在冷启动先于页面 JS 执行 usingComponents,也需自带同步核。
    // 注入点全部由单一 resolveSyncCore 决定,新增场景只补这里的分支,不再增加插件开关。
    if (this.combination.config.sharedRuntime) {
      const { isBuildNativeComp, newBlended } = this.combination
      const isNewBlendedOnly = !!newBlended && !isBuildNativeComp
      plugins.taroInjectSyncCorePlugin = WebpackPlugin.getPlugin(TaroInjectSyncCorePlugin, [{
        syncCoreName: SHARED_SYNC_CORE_NAME,
        resolveSyncCore: ({ chunkId, miniType }: ISyncCoreResolveContext) => {
          if (miniType === META_TYPE.ENTRY) return SHARED_SYNC_CORE_NAME
          // 根级 comp/custom-wrapper 只在 native-comp / --new-blended 产出。subPackageIndie 的
          // mainPackageRoot 下同名文件由 SubPackageIndiePlugin 以 raw asset 生成、不过 webpack
          // render,不在本插件覆盖范围(它们依赖同 root 的 app.js 先注入递归组件 registrar)。
          // 若将来出现由 webpack 渲染、且位于 mainPackageRoot 下的 STATIC chunk,需在此按 root
          // 解析目标(否则会指向已被 copySyncCoreIntoMainPackageRoots 删掉的根级同步核)。
          if (miniType === META_TYPE.STATIC) {
            return (isBuildNativeComp || newBlended) ? SHARED_SYNC_CORE_NAME : null
          }
          if (miniType !== META_TYPE.PAGE) return null
          if (isBuildNativeComp) return SHARED_SYNC_CORE_NAME
          if (!isNewBlendedOnly) return null
          // miniPlugin / subPackageIndiePlugin 由 MiniPlugin.applySubPackageIndiePlugin 在编译期
          // 反向挂到 combination 上——本 resolver 创建于 getExtraPlugins()(webpack config 阶段),
          // 那时两者都还没就绪,必须留到 render 期惰性读取,不能在闭包外解构快照。
          const { miniPlugin, subPackageIndiePlugin } = this.combination
          if (!miniPlugin?.nativeComponents?.has(chunkId)) return null
          // 同步核随 app.js 落进各 mainPackageRoot,组件入口需引同包那份(跨 root require 在微信侧无效)。
          const indieRoot = subPackageIndiePlugin?.isInSubPackageIndieRoot?.(chunkId)
          const mainRoots = subPackageIndiePlugin?.getAllMainPackageRoots?.() || []
          if (indieRoot && mainRoots.includes(indieRoot)) {
            return `${indieRoot}/${SHARED_SYNC_CORE_NAME}`
          }
          return SHARED_SYNC_CORE_NAME
        },
      }])
    }
    return plugins
  }

  getCommonChunks () {
    const commonChunks = super.getCommonChunks()
    // sharedRuntime 下不再产出 taro chunk，从 commonChunks 过滤，否则页面 require 头会引用不存在的 taro.js
    return this.combination.config.sharedRuntime
      ? commonChunks.filter(name => name !== 'taro')
      : commonChunks
  }
}
