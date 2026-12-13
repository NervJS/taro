import { type PluginArgs, createBundlerPlugin } from '@tarojs/runner-utils/bundler/config/BundlerPlugin'

import { webpackAdapter } from '../adapter'

export type { PluginArgs }

export default class WebpackPlugin extends createBundlerPlugin(webpackAdapter) {}
