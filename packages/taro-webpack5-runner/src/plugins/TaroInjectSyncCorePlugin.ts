import { META_TYPE } from '@tarojs/helper'

import { addRequireToSource, getChunkEntryModule, getChunkIdOrName } from '../utils/webpack'

import type { Compiler, sources } from 'webpack'
import type TaroNormalModule from './TaroNormalModule'

const PLUGIN_NAME = 'TaroInjectSyncCorePlugin'

export interface ISyncCoreResolveContext {
  /** chunk id(优先)或 name,同时作为 require 相对路径的基准目录 */
  chunkId: string
  /** 入口模块的产物类型;非入口 chunk 为 undefined */
  miniType?: META_TYPE
}

/**
 * 返回要注入的同步核目标(相对 outputDir 根,不含 .js);返回 null 表示不注入该 chunk。
 * 目标按 chunkId 重算相对路径(与 addRequireToSource 同一契约),因此可返回伪 chunk 路径
 * (如 subPackageIndie 的 `${root}/taro-shared-sync`)实现按包定位。
 */
export type SyncCoreResolver = (context: ISyncCoreResolveContext) => string | null

interface IOptions {
  /** 同步核产物在 outputDir 根的文件名（不含 .js），如 'taro-shared-sync' */
  syncCoreName: string
  /**
   * 决定某个 chunk 是否注入同步核、注入到哪里。缺省只注入 ENTRY(app.js)——同步核的主消费者。
   * 其余注入点按场景声明:
   * - native-components:BuildNativePlugin 删掉了 ENTRY dep(没有 app.js),每个 native-component
   *   是 META_TYPE.PAGE,需在 PAGE chunk 顶部注入;其 comp.js / custom-wrapper.js
   *   (META_TYPE.STATIC)在宿主冷启动先执行 usingComponents 时也要自带同步核。
   * - --new-blended:组件入口(nativeComponents / mainPackageRoot)是 PAGE,静态辅助文件是 STATIC,
   *   同样需要按包注入(见 MiniWebpackPlugin 的 resolver 实现)。
   */
  resolveSyncCore?: SyncCoreResolver
}

/**
 * 共享运行时（split 模式）：在 chunk 文本头部同步注入 require('<syncCore>')，
 * 使同步核先于该 chunk 的顶层逻辑执行（填共享全局 + 装占位 shim + 触发异步核加载）。
 * 仿 TaroLoadChunksPlugin 的 render 钩子 + addRequireToSource（用伪 chunk {name}）。
 *
 * 注入点由 resolveSyncCore 单点决定(ENTRY / PAGE / STATIC),避免多组布尔开关各管一类、
 * 语义重叠(此前 injectOnPage / injectOnStatic 与 resolvePageSyncCore 并存,新增注入点只能再加开关)。
 */
export default class TaroInjectSyncCorePlugin {
  syncCoreName: string
  resolveSyncCore: SyncCoreResolver

  constructor (options: IOptions) {
    this.syncCoreName = options.syncCoreName
    this.resolveSyncCore = options.resolveSyncCore ?? (({ miniType }) => (
      miniType === META_TYPE.ENTRY ? this.syncCoreName : null
    ))
  }

  apply (compiler: Compiler) {
    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
      compiler.webpack.javascript.JavascriptModulesPlugin.getCompilationHooks(compilation).render.tap(
        PLUGIN_NAME,
        (modules: sources.ConcatSource, { chunk }) => {
          const chunkEntryModule = getChunkEntryModule(compilation, chunk) as any
          if (!chunkEntryModule) return modules
          const entryModule: TaroNormalModule = chunkEntryModule.rootModule ?? chunkEntryModule
          const chunkId = getChunkIdOrName(chunk)
          const target = this.resolveSyncCore({
            chunkId,
            miniType: entryModule.miniType,
          })
          if (!target) return modules
          return addRequireToSource(chunkId, modules, [{ name: target }])
        }
      )
    })
  }
}
