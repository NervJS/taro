import { taroJsComponents } from '@tarojs/helper'
import {
  type IBaseLoadChunksPluginOptions,
  BaseLoadChunksPlugin,
  transformEntryChunkSource
} from '@tarojs/runner-utils/bundler/loadChunks'
import { toDashed } from '@tarojs/shared'

import { chunkHasJs, getChunkIdOrName } from '../utils/chunks'
import { componentConfig } from '../utils/context'

import type { Chunk, Compilation, Compiler } from '@rspack/core'
import type { META_TYPE } from '@tarojs/helper'
import type { IComponentConfig } from '@tarojs/taro/types/compile/hooks'

const PLUGIN_NAME = 'TaroLoadChunksPlugin'

export interface ITaroLoadChunksEntryMeta {
  name: string
  miniType: META_TYPE
  isNativePage?: boolean
}

export interface ITaroLoadChunksPluginOptions extends IBaseLoadChunksPluginOptions {
  entryMetaMap: Map<string, ITaroLoadChunksEntryMeta>
}

export default class TaroLoadChunksPlugin extends BaseLoadChunksPlugin {
  entryMetaMap: Map<string, ITaroLoadChunksEntryMeta>
  isCompDepsFound = false

  constructor (options: ITaroLoadChunksPluginOptions) {
    super(options)
    this.entryMetaMap = options.entryMetaMap
  }

  apply (compiler: Compiler) {
    const addChunkPagesList = new Map<string, string[]>()
    const { ConcatSource } = compiler.webpack.sources

    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation: Compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: `${PLUGIN_NAME}_CollectComponents`,
          stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL - 1
        },
        () => {
          const chunksArray = Array.from(compilation.chunks) as Chunk[]
          const commonChunks = chunksArray
            .filter(chunk => Boolean(chunk.name && this.commonChunks.includes(chunk.name) && chunkHasJs(chunk, compilation)))
            .reverse()

          this.collectComponentsFromChunks(compilation, chunksArray, commonChunks, componentConfig)
        }
      )

      compilation.hooks.processAssets.tap(
        {
          name: PLUGIN_NAME,
          stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONS
        },
        () => {
          const chunksArray = Array.from(compilation.chunks) as Chunk[]
          const activeCommonChunks = this.getActiveCommonChunks(chunksArray, compilation)
          const fileChunks = this.collectAddChunkPagesDeps(
            chunksArray,
            getChunkIdOrName,
            addChunkPagesList
          )

          for (const chunk of chunksArray) {
            const chunkName = getChunkIdOrName(chunk)
            const entryMeta = this.entryMetaMap.get(chunkName)
            if (!entryMeta) continue

            const jsAssetName = `${chunkName}.js`
            const currentAsset = compilation.assets[jsAssetName]
            if (!currentAsset) continue

            const updatedSource = transformEntryChunkSource({
              chunkName,
              miniType: entryMeta.miniType,
              isNativePage: entryMeta.isNativePage,
              source: currentAsset,
              commonChunks: activeCommonChunks,
              fileChunks,
              isBuildPlugin: this.isBuildPlugin,
              needAddCommon: this.needAddCommon,
              isIndependentPackages: this.isIndependentPackages,
              appConfig: this.appConfig,
              ConcatSource
            })

            if (updatedSource !== currentAsset) {
              compilation.assets[jsAssetName] = updatedSource
            }
          }
        }
      )
    })
  }

  private normalizeChunkRuntime (runtime: any) {
    // Rspack 2.3.4 exposes chunk.runtime as a plain JS Set (without webpack's SortableSet.sort)
    // and rejects Set arguments in moduleGraph.getUsedExports, requiring string | string[].
    return typeof runtime !== 'string' &&
      runtime instanceof Set &&
      typeof (runtime as any).sort !== 'function'
      ? Array.from(runtime)
      : runtime
  }

  protected collectComponentsFromChunk (
    compilation: any,
    chunk: any,
    componentConfig: IComponentConfig,
    comparator?: any
  ): boolean {
    const chunkGraph = compilation?.chunkGraph
    const moduleGraph = compilation?.moduleGraph
    if (!chunkGraph || typeof moduleGraph?.getUsedExports !== 'function') return false

    const modulesIterable: Iterable<any> | undefined =
      comparator && typeof chunkGraph.getOrderedChunkModulesIterable === 'function'
        ? chunkGraph.getOrderedChunkModulesIterable(chunk, comparator)
        : chunkGraph.getChunkModulesIterable?.(chunk)
    if (!modulesIterable) return false

    const runtime = this.normalizeChunkRuntime(chunk.runtime)

    const inspectModule = (mod: any): boolean => {
      if (mod?.rawRequest !== taroJsComponents) return false
      this.isCompDepsFound = true
      const includes = componentConfig.includes
      const moduleUsedExports = moduleGraph.getUsedExports(mod, runtime)
      if (moduleUsedExports === null || typeof moduleUsedExports === 'boolean') {
        componentConfig.includeAll = true
      } else {
        for (const item of moduleUsedExports) {
          const dashed = toDashed(item)
          if (!componentConfig.exclude?.has(dashed)) {
            includes.add(dashed)
          }
        }
      }
      return true
    }

    for (const module of modulesIterable) {
      if (inspectModule(module)) return true
      if (module?.modules && typeof module.modules[Symbol.iterator] === 'function') {
        for (const nested of module.modules) {
          if (inspectModule(nested)) return true
        }
      }
    }

    return false
  }

  protected collectComponentsFromCompilationModules (
    compilation: any,
    chunksArray: any[],
    componentConfig: IComponentConfig
  ): boolean {
    const moduleGraph = compilation?.moduleGraph
    const modules = compilation?.modules
    if (!modules || typeof moduleGraph?.getUsedExports !== 'function') return false

    const uniqueRuntimes: any[] = []
    const seenRuntimeKeys = new Set<string>()
    for (const chunk of chunksArray) {
      if (chunk?.runtime === undefined) continue
      const normalized = this.normalizeChunkRuntime(chunk.runtime)
      const key = typeof normalized === 'string'
        ? normalized
        : Array.isArray(normalized)
          ? [...normalized].sort().join('\0')
          : Array.from(normalized as Iterable<string>).sort().join('\0')
      if (!seenRuntimeKeys.has(key)) {
        seenRuntimeKeys.add(key)
        uniqueRuntimes.push(normalized)
      }
    }
    if (uniqueRuntimes.length === 0) {
      uniqueRuntimes.push(undefined)
    }

    const inspectModule = (mod: any): boolean => {
      if (mod?.rawRequest !== taroJsComponents) return false
      this.isCompDepsFound = true
      const includes = componentConfig.includes
      for (const runtime of uniqueRuntimes) {
        const moduleUsedExports = moduleGraph.getUsedExports(mod, runtime)
        if (moduleUsedExports === false) continue
        if (moduleUsedExports === null || moduleUsedExports === true) {
          componentConfig.includeAll = true
        } else {
          for (const item of moduleUsedExports) {
            const dashed = toDashed(item)
            if (!componentConfig.exclude?.has(dashed)) {
              includes.add(dashed)
            }
          }
        }
      }
      return true
    }

    for (const module of modules) {
      if (inspectModule(module)) return true
      if (module?.modules && typeof module.modules[Symbol.iterator] === 'function') {
        for (const nested of module.modules) {
          if (inspectModule(nested)) return true
        }
      }
    }

    return false
  }

  protected collectComponentsFromChunks (
    compilation: any,
    chunksArray: any[],
    commonChunks: any[],
    componentConfig: IComponentConfig,
    comparator?: any
  ) {
    this.isCompDepsFound = false
    for (const chunk of commonChunks) {
      this.collectComponentsFromChunk(compilation, chunk, componentConfig, comparator)
    }
    if (!this.isCompDepsFound) {
      chunksArray
        .filter(chunk => !chunk.name || !this.commonChunks.includes(chunk.name))
        .some(chunk => {
          this.collectComponentsFromChunk(compilation, chunk, componentConfig, comparator)
          return this.isCompDepsFound
        })
    }
    // Under Rspack 2.3.4 production `inlineExports`, pure-constant `@tarojs/components`
    // modules can be inlined and removed from all chunk module lists while remaining
    // present in `compilation.modules` with accurate `moduleGraph.getUsedExports`.
    if (!this.isCompDepsFound) {
      this.collectComponentsFromCompilationModules(compilation, chunksArray, componentConfig)
    }
  }

  protected getActiveCommonChunks (chunksArray: any[], compilation: any): Array<{ name: string }> {
    return this.commonChunks
      .filter(name => {
        const matched = chunksArray.find(c => c.name === name)
        return Boolean(compilation.assets?.[`${name}.js`] || (matched && chunkHasJs(matched, compilation)))
      })
      .reverse()
      .map(name => ({ name }))
  }
}
