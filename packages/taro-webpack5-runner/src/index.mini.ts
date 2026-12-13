import { chalk } from '@tarojs/helper'
import { runMiniBuild } from '@tarojs/runner-utils/bundler/runner'
import Prebundle from '@tarojs/webpack5-prebundle'
import webpack from 'webpack'

import { buildSharedRuntime } from './shared-runtime/build-shared-runtime'
import { warnTopLevelImperativeApi } from './shared-runtime/scan-imperative-api'
import { MiniCombination } from './webpack/MiniCombination'

import type { Configuration, Stats } from 'webpack'
import type { IMiniBuildConfig } from './utils/types'

export default async function build (appPath: string, rawConfig: IMiniBuildConfig): Promise<Stats | void> {
  const combination = new MiniCombination(appPath, rawConfig)
  await combination.make()

  const { enableSourceMap, entry = {}, runtimePath } = combination.config
  const prebundle = new Prebundle({
    appPath,
    sourceRoot: combination.sourceRoot,
    chain: combination.chain,
    enableSourceMap,
    entry,
    isWatch: combination.config.isWatch,
    runtimePath,
    isBuildPlugin: combination.isBuildPlugin,
    alias: combination.config.alias,
    defineConstants: combination.config.defineConstants,
    modifyAppConfig: combination.config.modifyAppConfig
  })
  try {
    await prebundle.run(combination.getPrebundleOptions())
  } catch (error) {
    console.error(error)
    console.warn(chalk.yellow('依赖预编译失败，已经为您跳过预编译步骤，但是编译速度可能会受到影响。'))
  }

  const config = combination.config
  return runMiniBuild<Stats, Configuration>({
    config,
    bundlerConfig: combination.chain.toConfig(),
    createCompiler: cfg => webpack(cfg),
    beforeFinish: async ({ stats }) => {
      if (!config.sharedRuntime) return
      // 编译期扫描业务源码顶层命令式 API 同步调用，告警不阻断
      warnTopLevelImperativeApi(combination.sourceDir)
      // 主构建成功后产出同步核 + 异步子包到 dist
      await buildSharedRuntime(combination, stats.compilation.getAssets().map(asset => asset.name))
    }
  })
}
