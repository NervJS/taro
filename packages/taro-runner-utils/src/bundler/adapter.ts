/**
 * Bundler 差异的唯一声明点。
 *
 * 规则：
 * 1. runner-utils 的共享代码不 import `webpack` / `@rspack/*`，也不按 bundler 名字写分支。
 * 2. 两个 bundler 实现不同的能力，必须在这里声明成**必填**字段，由各 runner 在自己的
 *    `src/adapter.ts` 里提供实现；共享层只调用 adapter，不设「不传就当 webpack」的默认值。
 * 3. 某个 bundler 不支持的能力，显式填 `null` 并在 runner 侧说明替代方案。
 *
 * 实现方：
 * - `@tarojs/webpack5-runner/src/adapter.ts`
 * - `@tarojs/rspack-runner/src/adapter.ts`
 */
export interface IBundlerAdapter {
  /** 仅用于日志和报错信息，共享层不允许据此写分支 */
  readonly name: string

  /** bundler 命名空间（`webpack` / `rspack`），提供 DefinePlugin、ProvidePlugin 等同名 API */
  readonly bundler: any

  /** 从 runner 自身的依赖里解析 loader 路径（loader 安装在各 runner 的 node_modules 中） */
  resolveLoader (id: string): string

  /** 从 runner 自身的依赖里加载模块（terser、css-minimizer、sass 等） */
  loadModule (id: string): any

  /**
   * CSS 抽取插件和配套 loader，必须成对提供。
   * - webpack5: `mini-css-extract-plugin`
   * - rspack: `rspack.CssExtractRspackPlugin`
   */
  readonly cssExtract: {
    Plugin: any
    loader: string
  }

  /**
   * 静态资源拷贝插件，构造参数需兼容 `{ patterns }`。
   * - webpack5: `copy-webpack-plugin`
   * - rspack: `rspack.CopyRspackPlugin`
   */
  readonly CopyPlugin: any

  /**
   * 构建进度条插件，构造参数需兼容 webpackbar 的 options。
   * 不支持时填 `null`，并在 runner 的 BaseConfig 里覆写 `getProgressPlugins`。
   * - webpack5: `TaroWebpackBarPlugin`
   * - rspack: `null`（改用 `rspack.ProgressPlugin`）
   */
  readonly ProgressBarPlugin: any | null

  /**
   * dev server 开启 HTTPS 的配置方式。
   * - `'https'`: 使用 `devServer.https`（webpack-dev-server v4）
   * - `'server'`: 使用 `devServer.server`，用户配置的 legacy `https` 会被转换（@rspack/dev-server）
   */
  readonly devServerHttpsOption: 'https' | 'server'
}

export type IBundlerModuleAdapter = Pick<IBundlerAdapter, 'resolveLoader' | 'loadModule' | 'cssExtract'>

export type IBundlerPluginAdapter = Pick<IBundlerAdapter, 'bundler' | 'loadModule' | 'cssExtract' | 'CopyPlugin' | 'ProgressBarPlugin'>
