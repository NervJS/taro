import { REG_STYLE } from '@tarojs/helper'

import { normalizeCopyPatterns } from '../utils'

import type { ICopyOptions } from '@tarojs/taro/types/compile'
import type { IBundlerPluginAdapter } from '../adapter'

export type PluginArgs = Record<string, any>[]
export type PluginDefinition = { plugin: any, args: PluginArgs }

/** 插件工厂。bundler 差异全部来自 adapter，见 `../adapter.ts` */
export function createBundlerPlugin (adapter: IBundlerPluginAdapter) {
  const { bundler } = adapter
  const loadModule = (id: string) => adapter.loadModule(id)
  const getPlugin = (plugin, args: PluginArgs = []) => ({
    plugin,
    args
  })

  return class {
    static getPlugin = getPlugin

    static getCopyWebpackPlugin = (appPath: string, copy: ICopyOptions) => {
      const patterns = normalizeCopyPatterns(appPath, copy)
      const args = { patterns }
      return getPlugin(adapter.CopyPlugin, [args])
    }

    static getProviderPlugin = (args: Record<string, string | string[]>) => {
      return getPlugin(bundler.ProvidePlugin, [args])
    }

    static getDefinePlugin = (definitionsList: Record<string, any>[]) => {
      const definitions = Object.assign({}, ...definitionsList)
      return getPlugin(bundler.DefinePlugin, [definitions])
    }

    static getMiniCssExtractPlugin = (args: Record<string, any>) => {
      return getPlugin(adapter.cssExtract.Plugin, [args])
    }

    static getTerserPlugin = (terserOptions) => {
      const TerserPlugin = loadModule('terser-webpack-plugin')
      return getPlugin(TerserPlugin, [{
        parallel: true,
        terserOptions
      }])
    }

    static getESBuildMinifyPlugin = (esbuildMinifyOptions) => {
      const ESBuildMinifyPlugin = loadModule('esbuild-loader').EsbuildPlugin
      return getPlugin(ESBuildMinifyPlugin, [esbuildMinifyOptions])
    }

    static getCssMinimizerPlugin = (minimizer: 'esbuild' | 'lightningcss' | 'csso', minimizerOptions: Record<string, any>) => {
      const CssMinimizerPlugin = loadModule('css-minimizer-webpack-plugin')
      let minify = CssMinimizerPlugin.cssnanoMinify
      if (minimizer === 'esbuild') {
        minify = CssMinimizerPlugin.esbuildMinify
      } else if (minimizer === 'lightningcss') {
        minify = CssMinimizerPlugin.lightningCssMinify
      }
      const options = {
        test: REG_STYLE,
        parallel: true,
        minify,
        minimizerOptions: {
          preset: [
            'default',
            minimizerOptions
          ]
        }
      }
      return getPlugin(CssMinimizerPlugin, [options])
    }

    static getWebpackBarPlugin = (webpackBarOptions = {}) => {
      if (!adapter.ProgressBarPlugin) {
        throw new Error('当前 bundler 未提供 ProgressBarPlugin，请在 runner 的 BaseConfig 中覆写 getProgressPlugins')
      }
      return getPlugin(adapter.ProgressBarPlugin, [webpackBarOptions])
    }
  }
}

export type BundlerPlugin = ReturnType<typeof createBundlerPlugin>
