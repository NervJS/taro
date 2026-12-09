import { taroJsComponents } from '@tarojs/helper'
import {
  BaseLoadChunksPlugin,
  transformEntryChunkSource
} from '@tarojs/runner-utils/bundler/loadChunks'
import { toDashed } from '@tarojs/shared'

import { componentConfig } from '../utils/component'
import { chunkHasJs, getChunkEntryModule, getChunkIdOrName } from '../utils/webpack'

import type { Chunk, Compilation, Compiler, sources } from 'webpack'
import type TaroNormalModule from './TaroNormalModule'

const PLUGIN_NAME = 'TaroLoadChunksPlugin'

export default class TaroLoadChunksPlugin extends BaseLoadChunksPlugin {
  isCompDepsFound: boolean

  apply (compiler: Compiler) {
    const addChunkPagesList = new Map<string, string[]>()
    const { ConcatSource } = compiler.webpack.sources
    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation: Compilation) => {
      let commonChunks: Chunk[] = []
      let fileChunks = new Map<string, { name: string }[]>()

      compilation.hooks.afterOptimizeChunks.tap(PLUGIN_NAME, (chunks: Chunk[]) => {
        const chunksArray = Array.from(chunks)
        /**
         * 收集 common chunks 中使用到 @tarojs/components 中的组件
         */
        commonChunks = chunksArray.filter(chunk => this.commonChunks.includes(chunk.name!) && chunkHasJs(chunk, compilation.chunkGraph)).reverse()

        this.isCompDepsFound = false
        for (const chunk of commonChunks) {
          this.collectComponents(compiler, compilation, chunk)
        }
        if (!this.isCompDepsFound) {
          // common chunks 找不到再去别的 chunk 中找
          chunksArray
            .filter(chunk => !this.commonChunks.includes(chunk.name!))
            .some(chunk => {
              this.collectComponents(compiler, compilation, chunk)
              return this.isCompDepsFound
            })
        }

        /**
         * 收集开发者在 addChunkPages 中配置的页面及其需要引用的公共文件
         */
        fileChunks = this.collectAddChunkPagesDeps(
          chunksArray,
          getChunkIdOrName,
          addChunkPagesList
        )
      })

      /**
       * 在每个 chunk 文本刚生成后，按判断条件在文本头部插入 module.exports / require 语句
       */
      compiler.webpack.javascript.JavascriptModulesPlugin.getCompilationHooks(compilation).render.tap(PLUGIN_NAME, (modules: sources.ConcatSource, { chunk }) => {
        const chunkEntryModule = getChunkEntryModule(compilation, chunk) as any
        if (!chunkEntryModule) { return modules }

        const entryModule: TaroNormalModule = chunkEntryModule.rootModule ?? chunkEntryModule
        return transformEntryChunkSource({
          chunkName: getChunkIdOrName(chunk),
          miniType: entryModule.miniType,
          isNativePage: entryModule.isNativePage,
          source: modules,
          commonChunks,
          fileChunks,
          isBuildPlugin: this.isBuildPlugin,
          needAddCommon: this.needAddCommon,
          isIndependentPackages: this.isIndependentPackages,
          appConfig: this.appConfig,
          ConcatSource
        })
      })
    })
  }

  /**
   * 判断模块是否为 @tarojs/components 的运行时形态。
   *
   * 背景：业务源码 `import { Button } from '@tarojs/components'` 被主构建的
   * resolve.alias（`${taroJsComponents}$` → taroComponentsPath，如 weapp 平台的
   * `@tarojs/plugin-platform-weapp/dist/components-react`，其内部再
   * `export * from '@tarojs/components/mini'`）改写——落到 chunk 里的模块
   * rawRequest 是 `@tarojs/components/mini`（或平台的转发路径），而非裸包名。
   * 此前用 `rawRequest === taroJsComponents` 精确匹配永远失配 → usedExports
   * 分析结果（页面真正用到的组件清单）从未合入 componentConfig.includes →
   * base.wxml 模板缺组件（如 button 无 tmpl_*_14，页面 Button 静默不渲染）。
   *
   * 兼容三种形态：裸包名（taroJsComponents）、平台子入口（`@tarojs/components/mini`
   * 等 `/` 子路径）、平台包转发入口（`@tarojs/plugin-platform-xxx/dist/components-react`，
   * 经 taroComponentsPath alias 落进来）。排除 `@tarojs/components-xxx` 这类
   * 独立包名（startsWith 前缀陷阱）。
   */
  isTaroComponentsModule (rawRequest: string | undefined): boolean {
    if (!rawRequest) return false
    if (rawRequest === taroJsComponents || rawRequest.startsWith(`${taroJsComponents}/`)) return true
    // 平台转发入口：@tarojs/plugin-platform-*/dist/components-react（weapp）等由
    // MiniCombination.getAlias 的 taroComponentsPath 指定，形式固定为 plugin-platform 包。
    return /^@tarojs\/plugin-platform-[a-z-]+\/dist\/components(-react)?$/.test(rawRequest)
  }

  collectComponents (compiler: Compiler, compilation: Compilation, chunk: Chunk) {
    const chunkGraph = compilation.chunkGraph
    const moduleGraph = compilation.moduleGraph
    const modulesIterable: Iterable<TaroNormalModule> = chunkGraph.getOrderedChunkModulesIterable(chunk, compiler.webpack.util.comparators.compareModulesByIdentifier) as any
    for (const module of modulesIterable) {
      if (this.isTaroComponentsModule(module.rawRequest)) {
        this.isCompDepsFound = true
        const includes = componentConfig.includes
        const moduleUsedExports = moduleGraph.getUsedExports(module, chunk.runtime)
        if (moduleUsedExports === null || typeof moduleUsedExports === 'boolean') {
          componentConfig.includeAll = true
        } else {
          for (const item of moduleUsedExports) {
            includes.add(toDashed(item))
          }
        }
        break
      }
    }
  }
}
