import { rspack } from '@rspack/core'

import type { IBundlerAdapter } from '@tarojs/runner-utils/bundler/adapter'

/**
 * Rspack 对 runner-utils 共享层的 bundler 能力实现，接口说明见 `IBundlerAdapter`。
 */
export const rspackAdapter: IBundlerAdapter = {
  name: 'rspack',
  bundler: rspack,
  resolveLoader: id => require.resolve(id),
  loadModule: id => require(id),
  cssExtract: {
    Plugin: rspack.CssExtractRspackPlugin,
    loader: rspack.CssExtractRspackPlugin.loader
  },
  CopyPlugin: rspack.CopyRspackPlugin,
  // webpackbar 依赖 webpack 内部 hooks，Rspack 下由 BaseConfig.getProgressPlugins 改用 rspack.ProgressPlugin
  ProgressBarPlugin: null,
  // @rspack/dev-server 不再支持 devServer.https，只认 devServer.server
  devServerHttpsOption: 'server'
}
