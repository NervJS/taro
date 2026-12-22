import type { Compiler } from 'webpack'

export default class TaroMiniHMRPlugin {
  apply (compiler: Compiler) {
    compiler.hooks.thisCompilation.tap('TaroMiniHMRPlugin', compilation => {
      compilation.hooks.beforeChunkAssets.tap('TaroMiniHMRPlugin', () => {
        compilation.chunks.forEach(chunk => {
          if (chunk.hasRuntime() && chunk.name === 'runtime') {
            const runtimeModules = compilation.chunkGraph.getChunkRuntimeModulesInOrder(chunk)
            for (const module of runtimeModules) {
              if (module.name === 'jsonp chunk loading') {
                // Webpack can share code generation results across rebuilds. Keep the cached source intact.
                const results = compilation.codeGenerationResults!
                const result = results.get(module, chunk.runtime)
                const sources = new Map(result.sources)
                const runtimeSource = new compiler.webpack.sources.ConcatSource(sources.get('runtime')!, `
var miniHMRCallback = function(parentChunkLoadingFunction, data) {
  var chunkIds = data[0];
  var moreModules = data[1];
  if(chunkIds.some(function(id) { return installedChunks[id] === 0 })) {
    chunkIds.forEach(id => {
      delete installedChunks[id]
    })
    Object.keys(moreModules).forEach(id => {
      delete __webpack_module_cache__[id]
    })
  }
  if(parentChunkLoadingFunction) parentChunkLoadingFunction(data);
}
chunkLoadingGlobal.push = miniHMRCallback.bind(null, chunkLoadingGlobal.push.bind(chunkLoadingGlobal));`)
                sources.set('runtime', runtimeSource)
                results.add(module, chunk.runtime, { ...result, sources, hash: undefined })
              }
            }
          }
        })
      })
    })
  }
}
