import webpack from 'webpack'

import { TaroWebpackBarPlugin } from './plugins/WebpackBarPlugin'

import type { BundlerPluginClass, IBundlerAdapter } from '@tarojs/runner-utils/bundler/adapter'

/**
 * webpack5 对 runner-utils 共享层的 bundler 能力实现，接口说明见 `IBundlerAdapter`。
 * 插件均按需加载（getter），与重构前的加载时机保持一致。
 */
export const webpackAdapter: IBundlerAdapter = {
  name: 'webpack5',
  bundler: webpack,
  resolveLoader: id => require.resolve(id),
  loadModule: id => require(id),
  get cssExtract () {
    const MiniCssExtractPlugin = require('mini-css-extract-plugin')
    return { Plugin: MiniCssExtractPlugin, loader: MiniCssExtractPlugin.loader }
  },
  get CopyPlugin () {
    return require('copy-webpack-plugin')
  },
  // TaroWebpackBarPlugin 继承自 require('webpackbar')（无类型），apply 来自 webpackbar，TS 推断不出
  ProgressBarPlugin: TaroWebpackBarPlugin as unknown as BundlerPluginClass,
  // webpack-dev-server v4 仍支持 devServer.https
  devServerHttpsOption: 'https'
}
