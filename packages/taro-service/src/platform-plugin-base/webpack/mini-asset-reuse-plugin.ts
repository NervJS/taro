import type { Compiler, sources } from 'webpack'

export default class TaroMiniAssetReusePlugin {
  apply (compiler: Compiler) {
    const name = 'TaroMiniAssetReusePlugin'
    const { PROCESS_ASSETS_STAGE_REPORT } = compiler.webpack.Compilation
    let previousAssets = new Map<string, sources.Source>()

    compiler.hooks.thisCompilation.tap(name, compilation => {
      compilation.hooks.processAssets.tap({ name, stage: PROCESS_ASSETS_STAGE_REPORT + 1 }, () => {
        const currentAssets = new Map<string, sources.Source>()

        for (const { name, source } of compilation.getAssets()) {
          const previous = previousAssets.get(name)

          // Reuse source identity so Webpack skips writing byte-identical assets during watch.
          if (previous && previous.buffer().equals(source.buffer())) {
            compilation.updateAsset(name, previous)
            currentAssets.set(name, previous)
          } else {
            currentAssets.set(name, source)
          }
        }

        previousAssets = currentAssets
      })
    })
  }
}
