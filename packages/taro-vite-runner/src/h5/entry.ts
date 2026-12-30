import path from 'node:path'

import { fs, normalizePath } from '@tarojs/helper'
import { lookup } from 'mrmime'

import { getDefaultPostcssConfig } from '../postcss/postcss.h5'
import { appendVirtualModulePrefix, generateQueryString, getMode, getQueryParams } from '../utils'
import { ENTRY_QUERY, PAGENAME_QUERY } from '../utils/constants'

import type { ViteH5CompilerContext } from '@tarojs/taro/types/compile/viteCompilerContext'
import type { PluginOption } from 'vite'

export default function (viteCompilerContext: ViteH5CompilerContext): PluginOption {
  const { taroConfig, app } = viteCompilerContext
  const routerConfig = taroConfig.router || {}
  const isProd = getMode(taroConfig) === 'production'
  const configPath = normalizePath(app.configPath)
  return {
    name: 'taro:vite-h5-entry',
    enforce: 'pre',

    async resolveId (source, importer, options) {
      // mpa 模式关于 入口脚本文件 的处理已经解藕到 mpa.ts
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (resolved?.id && resolved.id === configPath) {
        const params = {
          [ENTRY_QUERY]: 'true'
        }
        const queryString = generateQueryString(params)
        return appendVirtualModulePrefix(resolved.id + `?${queryString}`)
      }
      return null
    },
    load (id) {
      const queryParams = getQueryParams(id)
      const encodeIsEntry = queryParams?.[ENTRY_QUERY] || ''
      const encodePagename = queryParams?.[PAGENAME_QUERY] || ''
      const isEntry = decodeURIComponent(encodeIsEntry as string)
      const pagename = decodeURIComponent(encodePagename as string)

      if (isEntry) {
        const appConfig = {
          router: routerConfig,
          ...app.config,
        }
        // runtime
        const runtimePath = Array.isArray(taroConfig.runtimePath) ? taroConfig.runtimePath : (taroConfig.runtimePath ? [taroConfig.runtimePath] : [])
        let setReconcilerPost = ''
        const setReconciler = runtimePath.reduce((res, item) => {
          if (/^post:/.test(item)) {
            setReconcilerPost += `import '${item.replace(/^post:/, '')}'\n`
            return res
          } else {
            return res + `import '${item}'\n`
          }
        }, '')

        // tabbar
        let tabBarImport = ''
        let tabBarCode = ''
        if (appConfig.tabBar) {
          // 图标地址交由 Vite 生成，使 publicPath 生效，并避免不同目录下的同名图标互相覆盖
          const getTabbarIcon = (name: string, iconPath: string) => {
            // 以 / 开头的路径优先相对源码目录解析，不存在时再视为文件系统绝对路径
            const sourcePath = path.join(viteCompilerContext.sourceDir, iconPath)
            const filePath = normalizePath(path.isAbsolute(iconPath) && !fs.existsSync(sourcePath) ? iconPath : sourcePath)
            if (isProd) {
              // 按配置顺序输出，保证每次构建的文件名一致
              const referenceId = this.emitFile({
                type: 'asset',
                // [] 会被 Rollup 当作占位符，#、%、? 在 url 中有特殊含义
                name: path.basename(filePath).replace(/[[\]#%?]/g, '_'),
                source: Uint8Array.from(fs.readFileSync(filePath))
              })
              this.addWatchFile(filePath)
              return `"__VITE_ASSET__${referenceId}__"`
            }
            // 图标无法导入时不能影响应用启动：找不到的文件保留原路径，Vite 4 不支持导入含 #、%、? 的路径，改为内联
            if (!fs.existsSync(filePath)) return JSON.stringify(iconPath)
            if (/[#%?]/.test(filePath)) {
              const mimeType = lookup(filePath) ?? 'application/octet-stream'
              return JSON.stringify(`data:${mimeType};base64,${fs.readFileSync(filePath).toString('base64')}`)
            }
            tabBarImport += `import ${name} from ${JSON.stringify(`${filePath}?url`)}\n`
            return name
          }
          tabBarCode = [
            'var tabbarIconPath = []',
            'var tabbarSelectedIconPath = []\n',
          ].join('\n')
          const tabbarList = appConfig.tabBar.list
          tabBarCode = tabbarList.reduce((prev, current, index) => {
            if (current.iconPath) {
              prev += `tabbarIconPath[${index}] = ${getTabbarIcon(`tabbarIcon${index}`, current.iconPath)}\n`
            }
            if (current.selectedIconPath) {
              prev += `tabbarSelectedIconPath[${index}] = ${getTabbarIcon(`tabbarSelectedIcon${index}`, current.selectedIconPath)}\n`
            }
            return prev
          }, tabBarCode)
          tabBarCode += [
            'var tabbarList = config.tabBar.list',
            'for (var i = 0; i < tabbarList.length; i++) {',
            '  var t = tabbarList[i]',
            '  if (t.iconPath) {',
            '    t.iconPath = tabbarIconPath[i]',
            '  }',
            '  if (t.selectedIconPath) {',
            '    t.selectedIconPath = tabbarSelectedIconPath[i]',
            '  }',
            '}',
          ].join('\n')
        }

        const { getRoutesConfig, routerCreator } = viteCompilerContext.routerMeta
        const routesConfig = getRoutesConfig(pagename)

        const {
          creator,
          creatorLocation,
          importFrameworkStatement,
          extraImportForWeb,
          execBeforeCreateWebApp,
          frameworkArgs,
          importFrameworkName,
        } = viteCompilerContext.loaderMeta

        // pxTransform
        const __postcssOption = getDefaultPostcssConfig({
          designWidth: taroConfig.designWidth,
          deviceRatio: taroConfig.deviceRatio,
          option: taroConfig.postcss,
          esnextModules: taroConfig.esnextModules || []
        })
        const [, pxtransformOption] = __postcssOption.find(([name]) => name === 'postcss-pxtransform') || []
        const pxTransformConfig = pxtransformOption?.config || {}
        const routerMode = appConfig?.router?.mode || 'hash'
        const historyCreator = routerMode === 'browser' ? 'createBrowserHistory' : routerMode === 'multi' ? 'createMpaHistory' : 'createHashHistory'
        const appMountHandler = appConfig.tabBar ? 'handleAppMountWithTabbar' : 'handleAppMount'

        return [
          setReconciler,
          'import "@tarojs/components/global.css"',
          'import { initPxTransform } from "@tarojs/taro"',
          `import { ${routerCreator}, ${historyCreator}, ${appMountHandler} } from "@tarojs/router"`,
          `import component from "${normalizePath(app.scriptPath)}"`,
          'import { window } from "@tarojs/runtime"',
          `import { ${creator} } from "${creatorLocation}"`,
          importFrameworkStatement,
          extraImportForWeb,
          tabBarImport,
          setReconcilerPost,
          `var config = window.__taroAppConfig = ${JSON.stringify(appConfig)}`,
          tabBarCode,
          routesConfig,
          execBeforeCreateWebApp || '',
          `var inst = ${creator}(component, ${frameworkArgs})`,
          `var history = ${historyCreator}({ window })`,
          `${appMountHandler}(config, history)`,
          `${routerCreator}(history, inst, config, ${importFrameworkName})`,
          'initPxTransform({',
          `  designWidth: ${pxTransformConfig.designWidth},`,
          `  deviceRatio: ${JSON.stringify(pxTransformConfig.deviceRatio)},`,
          `  baseFontSize: ${pxTransformConfig.baseFontSize || (pxTransformConfig.minRootSize >= 1 ? pxTransformConfig.minRootSize : 20)},`,
          `  unitPrecision: ${pxTransformConfig.unitPrecision},`,
          `  targetUnit: ${JSON.stringify(pxTransformConfig.targetUnit)}`,
          '})',
        ].join('\n')
      }
    }
  }
}
