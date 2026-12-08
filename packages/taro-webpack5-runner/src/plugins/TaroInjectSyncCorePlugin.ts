import { META_TYPE } from '@tarojs/helper'

import { addRequireToSource, getChunkEntryModule, getChunkIdOrName } from '../utils/webpack'

import type { Compiler, sources } from 'webpack'
import type TaroNormalModule from './TaroNormalModule'

const PLUGIN_NAME = 'TaroInjectSyncCorePlugin'

interface IOptions {
  /** 同步核产物在 outputDir 根的文件名（不含 .js），如 'taro-shared-sync' */
  syncCoreName: string
  /**
   * 共享运行时 native-components 场景:每个 native-component 是 META_TYPE.PAGE(BuildNativePlugin
   * 删掉了 ENTRY dep,没有 app.js),需要在每个 PAGE chunk 顶部也注入同步核 require。
   * 非 native-comp 场景保持只在 ENTRY 注入(即 app.js),PAGE 不动。
   */
  injectOnPage?: boolean
  /**
   * native-components 或 --new-blended 场景:原生宿主冷启动进入页面/组件时,微信会先执行
   * usingComponents 里的 comp.js / custom-wrapper.js (META_TYPE.STATIC),需在其顶部注入同步核 require,
   * 确保 @tarojs/runtime 在 Component(createRecursiveComponentConfig(...)) 执行前就位。
   */
  injectOnStatic?: boolean
  /**
   * 自定义页面同步核目标路径解析（返回 null 时跳过注入；用于 newBlended 区分常规页面与组件入口）。
   */
  resolvePageSyncCore?: (chunkId: string) => string | null
}

/**
 * 共享运行时（split 模式）：在 app 入口（app.js）文本头部同步注入 require('<syncCore>')，
 * 使同步核先于任何 createReactApp / 页面注册执行（填共享全局 + 装占位 shim + 触发异步核加载）。
 * 仿 TaroLoadChunksPlugin 的 render 钩子 + addRequireToSource（用伪 chunk {name}）。
 *
 * 扩展:injectOnPage=true 时(native-components 场景),PAGE chunk 顶部也注入同步核 require,
 * 因每个 native-component 产物顶层同步调用 createNativeComponentConfig,需同步核先就位。
 * injectOnStatic=true 时(native-components / --new-blended 场景),STATIC chunk(comp/custom-wrapper)
 * 顶部也注入同步核 require,防止宿主冷启动先加载 usingComponents 时读取 @tarojs/runtime 报错。
 */
export default class TaroInjectSyncCorePlugin {
  syncCoreName: string
  injectOnPage: boolean
  injectOnStatic: boolean
  resolvePageSyncCore?: (chunkId: string) => string | null

  constructor (options: IOptions) {
    this.syncCoreName = options.syncCoreName
    this.injectOnPage = !!options.injectOnPage
    this.injectOnStatic = !!options.injectOnStatic
    this.resolvePageSyncCore = options.resolvePageSyncCore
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
          if (entryModule.miniType === META_TYPE.ENTRY) {
            return addRequireToSource(chunkId, modules, [{ name: this.syncCoreName }])
          }
          if (entryModule.miniType === META_TYPE.STATIC && this.injectOnStatic) {
            return addRequireToSource(chunkId, modules, [{ name: this.syncCoreName }])
          }
          if (entryModule.miniType === META_TYPE.PAGE) {
            const pageTarget = this.resolvePageSyncCore
              ? this.resolvePageSyncCore(chunkId)
              : (this.injectOnPage ? this.syncCoreName : null)
            if (pageTarget) {
              return addRequireToSource(chunkId, modules, [{ name: pageTarget }])
            }
          }
          return modules
        }
      )
    })
  }
}
