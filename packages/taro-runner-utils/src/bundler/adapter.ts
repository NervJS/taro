/**
 * Bundler 差异的唯一声明点。
 *
 * 规则：
 * 1. runner-utils 的共享代码不 import `webpack` / `@rspack/*`，也不按 bundler 名字写分支。
 * 2. 两个 bundler 实现不同的能力，必须在这里声明成**必填**字段，由各内置 runner 在自己的
 *    `src/adapter.ts` 里提供完整实现；历史公开入口（`BundlerModule`、`BundlerPlugin`、
 *    `getH5DevServerOptions`、`runH5Build`）保留 webpack 兼容默认值以维持向后兼容。
 * 3. 某个 bundler 不支持的能力，显式填 `null` 并在 runner 侧说明替代方案。
 *
 * 实现方：
 * - `@tarojs/webpack5-runner/src/adapter.ts`
 * - `@tarojs/rspack-runner/src/adapter.ts`
 */
/**
 * 插件类的结构类型：能被 `new`，实例带 `apply(compiler)`。
 * 共享层不能引用 webpack / rspack 的 Compiler 类型，因此 compiler 和构造参数保持 any。
 */
export type BundlerPluginClass = new (...args: any[]) => { apply (compiler: any): void }

export interface IBundlerAdapter {
  /** 仅用于日志和报错信息，共享层不允许据此写分支 */
  readonly name: string

  /**
   * bundler 命名空间（`webpack` / `rspack`）中共享层用到的同名 API。
   * 共享层需要新的 bundler API 时，先在这里声明，不要把类型放宽成 any。
   */
  readonly bundler: {
    readonly DefinePlugin: BundlerPluginClass
    readonly ProvidePlugin: BundlerPluginClass
  }

  /** 从 runner 自身的依赖里解析 loader 路径（loader 安装在各 runner 的 node_modules 中） */
  resolveLoader (id: string): string

  /** 从 runner 自身的依赖里加载模块（terser、css-minimizer、sass 等） */
  loadModule<T = any> (id: string): T

  /**
   * CSS 抽取插件和配套 loader，必须成对提供。
   * - webpack5: `mini-css-extract-plugin`
   * - rspack: `rspack.CssExtractRspackPlugin`
   */
  readonly cssExtract: {
    Plugin: BundlerPluginClass
    loader: string
  }

  /**
   * 静态资源拷贝插件，构造参数需兼容 `{ patterns }`。
   * - webpack5: `copy-webpack-plugin`
   * - rspack: `rspack.CopyRspackPlugin`
   */
  readonly CopyPlugin: BundlerPluginClass

  /**
   * 构建进度条插件，构造参数需兼容 webpackbar 的 options。
   * 不支持时填 `null`，并在 runner 的 BaseConfig 里覆写 `getProgressPlugins`。
   * - webpack5: `TaroWebpackBarPlugin`
   * - rspack: `null`（改用 `rspack.ProgressPlugin`）
   */
  readonly ProgressBarPlugin: BundlerPluginClass | null

  /**
   * dev server 开启 HTTPS 的配置方式。
   * - `'https'`: 使用 `devServer.https`（webpack-dev-server v4）
   * - `'server'`: 使用 `devServer.server`，用户配置的 legacy `https` 会被转换（@rspack/dev-server）
   */
  readonly devServerHttpsOption: 'https' | 'server'
}

export type IBundlerModuleAdapter = Pick<IBundlerAdapter, 'resolveLoader' | 'loadModule' | 'cssExtract'>

export type IBundlerPluginAdapter = Pick<IBundlerAdapter, 'bundler' | 'loadModule' | 'cssExtract' | 'CopyPlugin' | 'ProgressBarPlugin'>
