import { addRequireToSourceWith } from '@tarojs/runner-utils/bundler/loadChunks'
import {
  collectBuildNativePages,
  injectNativeComponentCommonStyles
} from '@tarojs/runner-utils/bundler/miniPlugin'

import { getChunkEntryModule, getChunkIdOrName } from '../utils/webpack'
import MiniPlugin, { chunkHasScriptModules } from './MiniPlugin'

import type { Config } from '@tarojs/taro'
import type { Compilation, Compiler } from 'webpack'

const PLUGIN_NAME = 'BuildNativePlugin'

export default class BuildNativePlugin extends MiniPlugin {
  pageLoaderName = '@tarojs/taro-loader/lib/native-component'

  apply (compiler: Compiler) {
    super.apply(compiler)
    // newBlended 模式下 BaseMiniPlugin.apply 已调用 this.addLoadChunksPlugin(compiler)，避免重复注入 chunk require。
    if (!this.options.newBlended) {
      this.addLoadChunksPlugin(compiler)
    }
  }

  async run (compiler: Compiler) {
    this.appConfig = await this.getAppConfig()
    this.getPages()
    this.getPagesConfig()
    this.getConfigFiles(compiler)
    this.addEntries()
    this.addLoader(compiler)
  }

  getPages () {
    collectBuildNativePages(this)
  }

  // entry 删除 app.js
  addEntries () {
    super.addEntries()
    const deps = this.dependencies
    for (const [key, dep] of deps.entries()) {
      if (dep.miniType === 'ENTRY') {
        deps.delete(key)
        break
      }
    }
  }

  addLoadChunksPlugin (compiler: Compiler) {
    const fileChunks = new Map<string, { name: string }[]>()
    // 共享运行时下 taro chunk 已被 externals 关闭(见 MiniCombination getOptimization),
    // 不再产出 taro.js;若仍在每 native-component chunk 顶部 require('../../taro'),运行时会崩。
    // 过滤掉 taro chunk 的 require 引用即可(runtime/vendors/common 仍保留)。
    const sharedRuntime = !!this.options.combination.config.sharedRuntime

    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, compilation => {
      compilation.hooks.afterOptimizeChunks.tap(PLUGIN_NAME, chunks => {
        for (const chunk of chunks) {
          const id = getChunkIdOrName(chunk)
          if (this.options.commonChunks.includes(id)) return

          const deps: { name: string }[] = []

          for (const group of chunk.groupsIterable) {
            group.chunks.forEach(chunk => {
              const currentChunkId = getChunkIdOrName(chunk)
              if (id === currentChunkId) return
              // 共享运行时下不 require 已被 externals 关闭的 taro chunk
              if (sharedRuntime && currentChunkId === 'taro') return
              // 纯样式 chunk 不会产出 JS 文件，避免注入无效 require
              if (!chunkHasScriptModules(chunk)) return
              deps.push({
                name: currentChunkId
              })
            })
          }

          fileChunks.set(id, deps)
        }
      })
      compiler.webpack.javascript.JavascriptModulesPlugin.getCompilationHooks(compilation).render.tap(PLUGIN_NAME, (modules, { chunk }) => {
        if (!getChunkEntryModule(compilation, chunk)) return modules

        if (fileChunks.size) {
          let source
          const id = getChunkIdOrName(chunk)
          fileChunks.forEach((v, k) => {
            if (k === id) {
              source = addRequireToSourceWith(this.getSources(compiler).ConcatSource, id, modules, v)
            }
          })
          return source
        }
      })
    })
  }

  // 不生成 app.json
  generateConfigFile (compilation: Compilation, compiler: Compiler, filePath: string, config: Config & { component?: boolean }) {
    if (filePath === this.appEntry) return
    super.generateConfigFile(compilation, compiler, filePath, config)
  }

  // 加载 taro-runtime 前必须先加载端平台插件的 runtime
  addLoader (compiler: Compiler) {
    const rawRuntimePaths = Array.isArray(this.options.runtimePath)
      ? this.options.runtimePath
      : [this.options.runtimePath]
    // pnpm 严格依赖下 @tarojs/runtime 所在目录无法直接 resolve 宿主项目安装的端平台插件，
    // 需先从项目根目录（this.context）解析出绝对路径再交给 taro-runtime loader 注入。
    const resolvedRuntimePath = rawRuntimePaths
      .filter(Boolean)
      .map(item => {
        if (typeof item !== 'string') return item
        try {
          return require.resolve(item, { paths: [this.context] }).replace(/\\/g, '/')
        } catch {
          return item
        }
      })

    compiler.hooks.compilation.tap(PLUGIN_NAME, compilation => {
      compiler.webpack.NormalModule.getCompilationHooks(compilation).loader.tap(PLUGIN_NAME, (_loaderContext, module: any) => {
        if (module.rawRequest === '@tarojs/runtime') {
          module.loaders.unshift({
            loader: '@tarojs/taro-loader/lib/taro-runtime',
            options: {
              runtimePath: resolvedRuntimePath
            }
          })
        }
      })
    })
  }

  /**
   * 各组件的样式文件中引入 common chunks 中的公共样式文件
   */
  injectCommonStyles ({ assets }: Compilation, { webpack }: Compiler) {
    injectNativeComponentCommonStyles({
      assets,
      sources: webpack.sources,
      pages: this.pages,
      commonChunks: this.options.commonChunks,
      styleExt: this.options.fileType.style
    })
  }
}
