import {
  MessageKind,
  validateConfig
} from '@tarojs/plugin-doctor'

import { normalizeProjectConfigForValidation } from '../../doctor'
import { extractCompileEntry } from '../../util/appConfig'
import * as hooks from '../constant'

import type { IPluginContext } from '@tarojs/service'

export default (ctx: IPluginContext) => {
  ctx.registerCommand({
    name: 'build',
    optionsMap: {
      '--type [typeName]': 'Build type, weapp/swan/alipay/tt/qq/jd/h5/rn',
      '--watch': 'Watch mode',
      '--env [env]': 'Value for process.env.NODE_ENV',
      '--pages': 'Specify the pages to be compiled, separate multiple by comma',
      '--components': 'Specify the components to be compiled, separate multiple by comma',
      '--mode [mode]': 'Value of dotenv extname',
      '-p, --port [port]': 'Specified port',
      '--no-build': 'Do not build project',
      '--platform': '[rn] Specific React-Native build target: android / ios, android is default value',
      '--reset-cache': '[rn] Clear transform cache',
      '--public-path': '[rn] Assets public path',
      '--bundle-output': '[rn] File name where to store the resulting bundle',
      '--sourcemap-output': '[rn] File name where to store the sourcemap file for resulting bundle',
      '--sourcemap-use-absolute-path': '[rn]  Report SourceMapURL using its full path',
      '--sourcemap-sources-root': '[rn] Path to make sourcemaps sources entries relative to',
      '--assets-dest': '[rn] Directory name where to store assets referenced in the bundle',
      '--qr': '[rn] Print qrcode of React-Native bundle server',
      '--blended': 'Blended Taro project in an original MiniApp project',
      '--new-blended': 'Blended Taro project in an original MiniApp project while supporting building components independently',
      '--shared-runtime': 'Externalize Taro/React runtime to a shared global so business packages do not bundle their own copy',
      '--shared-runtime-mode [mode]': 'Shared runtime mode, only "split" is supported (sync core per package + shared async subpackage)',
      '--plugin [typeName]': 'Build Taro plugin project, weapp',
      '--env-prefix [envPrefix]': "Provide the dotEnv varables's prefix",
      '--no-inject-global-style': '[H5] Do not inject global style',
      '--no-check': 'Do not check config is valid or not',
    },
    synopsisList: [
      'taro build --type weapp',
      'taro build --type weapp --watch',
      'taro build --type weapp --watch --pages pages/index/index',
      'taro build --type weapp --env production',
      'taro build --type weapp --blended',
      'taro build --type weapp --no-build',
      'taro build native-components --type weapp',
      'taro build --type weapp --new-blended',
      'taro build --type weapp --new-blended --shared-runtime --shared-runtime-mode split',
      'taro build --plugin weapp --watch',
      'taro build --plugin weapp',
      'taro build --type weapp --mode prepare --env-prefix TARO_APP_',
    ],
    async fn(opts) {
      const { options, config, _ } = opts
      const { platform, isWatch, blended, newBlended, withoutBuild, noInjectGlobalStyle, noCheck, sharedRuntime, sharedRuntimeMode } = options
      const { fs, chalk, PROJECT_CONFIG } = ctx.helper
      const { outputPath, configPath } = ctx.paths
      const { args } = options

      if (!configPath || !fs.existsSync(configPath)) {
        console.log(chalk.red(`找不到项目配置文件${PROJECT_CONFIG}，请确定当前目录是 Taro 项目根目录!`))
        process.exit(1)
      }

      if (typeof platform !== 'string') {
        console.log(chalk.red('请传入正确的编译类型！'))
        process.exit(0)
      }

      // 共享运行时（split 模式）flag 校验，fail-fast
      if (sharedRuntimeMode != null && !sharedRuntime) {
        console.log(chalk.red('--shared-runtime-mode 必须与 --shared-runtime 一起使用。'))
        process.exit(1)
      }
      if (sharedRuntime) {
        // 守卫顺序：plugin → 平台白名单 → mode。
        // plugin 需先判：cli.ts:161 会把 platform 无条件重写为 'plugin'，若先走白名单，
        // plugin 场景会被更笼统的"平台不支持"拦下，错过精准提示。
        //
        // 小程序插件（--plugin）模式：插件宿主运行时无共享上下文，共享运行时不支持。
        if (typeof args?.plugin === 'string') {
          console.log(chalk.red(
            '小程序插件（--plugin）模式不适用共享运行时（split 模式）：插件宿主运行时无共享上下文。' +
            '请去掉 --shared-runtime。'
          ))
          process.exit(1)
        }
        // native-components 模式早期曾被 fail-fast 拒绝(彼时 BuildNativePlugin 删掉
        // app.js entry,同步核无注入点会崩)。现已扩展 TaroInjectSyncCorePlugin 支持 PAGE 注入,
        // 并在 connect-native.ts/native-component loader 引入 isNativeShared 第三分支——
        // native-components 现在可与 --shared-runtime 共存,守卫移除。
        // 共享运行时模板目前仍依赖微信平台运行时与 require.async，其他平台必须 fail-fast。
        if (platform !== 'weapp') {
          console.log(chalk.red(
            `--shared-runtime 仅支持小程序端，且当前仅支持微信小程序 weapp，收到 "${platform}"。` +
            '其他平台请去掉 --shared-runtime。'
          ))
          process.exit(1)
        }
        // 当前仅支持 split；未显式指定时默认 split。非法值 fail-fast，不静默回退
        const mode = sharedRuntimeMode ?? 'split'
        if (mode !== 'split') {
          console.log(chalk.red(`--shared-runtime-mode 仅支持 "split"，收到 "${sharedRuntimeMode}"。`))
          process.exit(1)
        }
        // framework 白名单：共享运行时模板(app-shim/entry.sync/async-provider)硬编码
        // @tarojs/plugin-framework-react/dist/runtime，vue3/solid 会调用不存在的 createVue3App 崩溃。
        // preact 与 react 同属 framework:'react' 的 Frameworks 值域(taro-framework-react)，但共享运行时
        // 子构建是独立 webpack config，不继承主构建的 react→preact/compat resolve.alias——preact 项目里
        // 子构建 require('react') 会解析到真实 react 或失败，故 preact 亦不支持。
        const framework = ctx.initialConfig.framework || 'react'
        if (framework !== 'react') {
          console.log(chalk.red(
            `--shared-runtime 当前仅支持 framework: 'react'，收到 "${framework}"。` +
            '共享运行时模板硬编码 framework-react；vue3/solid 会崩，preact 因子构建不继承 resolve.alias 同样不支持。' +
            '请去掉 --shared-runtime，或将 framework 改为 react。'
          ))
          process.exit(1)
        }
        const compilerConfig = config?.compiler ?? ctx.initialConfig.compiler ?? 'webpack5'
        const compiler = typeof compilerConfig === 'object' ? compilerConfig.type : compilerConfig
        if (compiler !== 'webpack5') {
          console.log(chalk.red(
            `--shared-runtime 当前仅支持 compiler: 'webpack5'，收到 "${compiler}"。` +
            '请将 compiler 配为 webpack5，或去掉 --shared-runtime。'
          ))
          process.exit(1)
        }
        // prerender 预渲染在 vm2 沙箱内同步执行 app.js，缺少微信小程序 require.async 与异步核激活能力，
        // 无法驱动共享运行时下的页面渲染，明确 fail-fast。
        const prerenderConfig = config?.prerender ?? (ctx.initialConfig as any)?.mini?.prerender
        const hasPrerender = Boolean(
          prerenderConfig &&
          (typeof prerenderConfig !== 'object' || Object.keys(prerenderConfig).length > 0)
        )
        if (hasPrerender) {
          console.log(chalk.red(
            '--shared-runtime 不支持与 prerender（预渲染）同时使用：' +
            '预渲染沙箱（vm2）不具备小程序 require.async 能力，无法加载并激活异步运行时核。' +
            '请关闭 mini.prerender，或去掉 --shared-runtime。'
          ))
          process.exit(1)
        }
      }

      // 校验 Taro 项目配置
      if (!noCheck) {
        const checkResult = await checkConfig({
          projectConfig: ctx.initialConfig,
          helper: ctx.helper
        })
        if (!checkResult.isValid) {
          const ERROR = chalk.red('[✗] ')
          const WARNING = chalk.yellow('[!] ')
          const SUCCESS = chalk.green('[✓] ')

          const lineChalk = chalk.hex('#fff')
          const errorChalk = chalk.hex('#f00')
          console.log(errorChalk(`Taro 配置有误，请检查！ (${configPath})`))
          checkResult.messages.forEach((message) => {
            switch (message.kind) {
              case MessageKind.Error:
                console.log('  ' + ERROR + lineChalk(message.content))
                break
              case MessageKind.Success:
                console.log('  ' + SUCCESS + lineChalk(message.content))
                break
              case MessageKind.Warning:
                console.log('  ' + WARNING + lineChalk(message.content))
                break
              case MessageKind.Manual:
                console.log('  ' + lineChalk(message.content))
                break
              default:
                break
            }
          })
          console.log('')
          process.exit(0)
        }
      }

      const isProduction = process.env.NODE_ENV === 'production' || !isWatch

      // dist folder
      fs.ensureDirSync(outputPath)

      // is build native components mode?
      const isBuildNativeComp = _[1] === 'native-components'

      await ctx.applyPlugins(hooks.ON_BUILD_START)
      await ctx.applyPlugins({
        name: platform,
        opts: {
          config: {
            ...config,
            isWatch,
            mode: isProduction ? 'production' : 'development',
            blended,
            isBuildNativeComp,
            withoutBuild,
            newBlended,
            sharedRuntime,
            // 已在上方校验，开启共享运行时时规范化为 split
            sharedRuntimeMode: sharedRuntime ? 'split' : undefined,
            noInjectGlobalStyle,
            async modifyAppConfig (appConfig) {
              extractCompileEntry(appConfig, args, ctx)

              await ctx.applyPlugins({
                name: hooks.MODIFY_APP_CONFIG,
                opts: {
                  appConfig
                }
              })

              // 共享运行时不支持 independent(独立)分包:独立分包冷启动会跳过主包 app.js 下载/执行,
              // 同步核(taro-shared-sync,仅在业务 app.js 顶层同步 require)因此不会运行,该分包页面执行时
              // externals 指向的共享全局(react/@tarojs/* 真身与占位)为空 → 运行时崩。
              // 校验时机:置于 MODIFY_APP_CONFIG 插件修改之后、分包编译之前，确保能看到插件修改后的最终 subPackages。
              if (sharedRuntime) {
                const subPackages = (appConfig as any).subPackages || (appConfig as any).subpackages || []
                const independentRoots = (Array.isArray(subPackages) ? subPackages : [])
                  .filter((sp: any) => sp && sp.independent)
                  .map((sp: any) => sp.root)
                if (independentRoots.length) {
                  console.log(chalk.red(
                    `--shared-runtime 不支持 independent(独立)分包：${independentRoots.join('、')}。` +
                    '独立分包冷启动跳过主包 app.js，同步核(挂在 app.js 顶层)不会执行，' +
                    '分包内 externals 指向的共享全局为空会崩。请对这些分包去掉 independent，或不使用 --shared-runtime。'
                  ))
                  process.exit(1)
                }
              }
            },
            async modifyWebpackChain (chain, webpack, data) {
              await ctx.applyPlugins({
                name: hooks.MODIFY_WEBPACK_CHAIN,
                initialVal: chain,
                opts: {
                  chain,
                  webpack,
                  data,
                },
              })
            },
            async modifyViteConfig(viteConfig, data, viteCompilerContext) {
              await ctx.applyPlugins({
                name: hooks.MODIFY_VITE_CONFIG,
                initialVal: viteConfig,
                opts: {
                  viteConfig,
                  data,
                  viteCompilerContext
                },
              })
            },
            async modifyBuildAssets(assets, miniPlugin) {
              await ctx.applyPlugins({
                name: hooks.MODIFY_BUILD_ASSETS,
                initialVal: assets,
                opts: {
                  assets,
                  miniPlugin,
                },
              })
            },
            async modifyMiniConfigs(configMap) {
              await ctx.applyPlugins({
                name: hooks.MODIFY_MINI_CONFIGS,
                initialVal: configMap,
                opts: {
                  configMap,
                },
              })
            },
            async modifyComponentConfig(componentConfig, config) {
              await ctx.applyPlugins({
                name: hooks.MODIFY_COMPONENT_CONFIG,
                opts: {
                  componentConfig,
                  config,
                },
              })
            },
            async onCompilerMake(compilation, compiler, plugin) {
              await ctx.applyPlugins({
                name: hooks.ON_COMPILER_MAKE,
                opts: {
                  compilation,
                  compiler,
                  plugin,
                },
              })
            },
            async onParseCreateElement(nodeName, componentConfig) {
              await ctx.applyPlugins({
                name: hooks.ON_PARSE_CREATE_ELEMENT,
                opts: {
                  nodeName,
                  componentConfig,
                },
              })
            },
            async onBuildFinish({ error, stats, isWatch }) {
              await ctx.applyPlugins({
                name: hooks.ON_BUILD_FINISH,
                opts: {
                  error,
                  stats,
                  isWatch,
                },
              })
            },
          },
        },
      })
      await ctx.applyPlugins(hooks.ON_BUILD_COMPLETE)
    },
  })
}

async function checkConfig ({ projectConfig, helper }) {
  const result = await validateConfig(normalizeProjectConfigForValidation(projectConfig), helper)
  return result
}
