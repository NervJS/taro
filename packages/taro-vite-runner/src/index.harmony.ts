import { isString } from '@tarojs/shared'
import { type UserConfig, build } from 'vite'

import harmonyPreset from './harmony'
import { defaultMaxParallelFileOpsPlugin } from './harmony/parallelFileOps'
import { convertCopyOptions } from './utils'
import { TaroCompilerContext } from './utils/compiler/harmony'
import { componentConfig } from './utils/component'

import type { ViteHarmonyBuildConfig } from '@tarojs/taro/types/compile/viteCompilerContext'

export default async function (appPath: string, rawTaroConfig: ViteHarmonyBuildConfig) {
  const viteCompilerContext = new TaroCompilerContext(appPath, rawTaroConfig)
  const { taroConfig } = viteCompilerContext

  const plugins: UserConfig['plugins'] = [
    harmonyPreset(viteCompilerContext)
  ]

  // copy-plugin
  if (taroConfig.copy?.patterns?.length) {
    plugins.push(require('vite-plugin-static-copy').viteStaticCopy({
      targets: convertCopyOptions(taroConfig)
    }))
  }

  // custom vite plugins
  if (!isString(taroConfig.compiler) && taroConfig.compiler?.vitePlugins?.length) {
    plugins.push(...taroConfig.compiler.vitePlugins)
  }

  const commonConfig: UserConfig = {
    plugins,
  }

  taroConfig.modifyViteConfig?.(
    commonConfig,
    {
      componentConfig
    },
    viteCompilerContext
  )

  // Note: 默认并发填充插件必须最后追加（配合 enforce: 'post'），保证其 options hook 在
  // 所有用户插件之后执行，避免默认值覆盖用户插件的显式并发配置
  ;(commonConfig.plugins ??= []).push(defaultMaxParallelFileOpsPlugin(viteCompilerContext))

  await build(commonConfig)
}
