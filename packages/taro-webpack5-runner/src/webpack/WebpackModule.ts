import { type CssModuleOptionConfig, type IRule, createBundlerModule } from '@tarojs/runner-utils/bundler/config/BundlerModule'

import { webpackAdapter } from '../adapter'

export type { CssModuleOptionConfig, IRule }

export class WebpackModule extends createBundlerModule(webpackAdapter) {}
