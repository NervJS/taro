import postcss from 'postcss'
import { describe, expect, test } from 'vitest'

import htmlPlugin from '../../../taro-plugin-html/src/index'
import { getDefaultPostcssConfig } from '../../src/postcss/postcss.mini'
import { getPostcssPlugins } from '../../src/utils'
import { TaroCompilerContext } from '../../src/utils/compiler/mini'

import type { ViteMiniBuildConfig } from '@tarojs/taro/types/compile/viteCompilerContext'

const source = 'view, button, input, textarea { box-sizing: border-box; }\n'

async function compileStyle (rawTaroConfig: Partial<ViteMiniBuildConfig>, css = source) {
  // Run real config normalization without initializing app/page discovery.
  const context = Object.assign(Object.create(TaroCompilerContext.prototype), { rawTaroConfig }) as TaroCompilerContext
  context.processConfig()

  const postcssOption = getDefaultPostcssConfig({
    designWidth: 750,
    deviceRatio: context.taroConfig.deviceRatio,
    postcssOption: context.taroConfig.postcss,
  })
  const result = await postcss(getPostcssPlugins(process.cwd(), postcssOption)).process(css, { from: undefined })
  return result.css
}

// Run the config hook of @tarojs/plugin-html on a mini program build config.
function applyHtmlPlugin (postcss: Record<string, any>) {
  let modifyRunnerOpts: (args: { opts: Record<string, any> }) => void = () => {}
  const ctx = {
    helper: { fs: { readFileSync: () => '', writeFileSync: () => {} } },
    modifyWebpackChain () {},
    registerMethod () {},
    onParseCreateElement () {},
    modifyRunnerOpts (fn) { modifyRunnerOpts = fn },
  }
  htmlPlugin(ctx as any, {})
  const opts = { platform: 'weapp', postcss }
  modifyRunnerOpts({ opts })
  return opts.postcss
}

describe('mini postcss html transform', () => {
  test('keeps mini program component selectors by default', async () => {
    expect(await compileStyle({})).toBe(source)
  })

  test('still rewrites HTML tag selectors when @tarojs/plugin-html enables it', async () => {
    // @tarojs/plugin-html sets `postcss.htmltransform = { enable: true }` for mini program builds.
    expect(await compileStyle({ postcss: { htmltransform: { enable: true } } })).toBe(
      'view, .h5-button, .h5-input, .h5-textarea { box-sizing: border-box; }\n'
    )
  })

  test('@tarojs/plugin-html enables it when only htmltransform.config is set', async () => {
    const postcss = applyHtmlPlugin({ htmltransform: { config: { removeCursorStyle: true } } })
    expect(await compileStyle({ postcss }, 'div { color: red; cursor: pointer }\n')).toBe('.h5-div { color: red }\n')
  })

  test('@tarojs/plugin-html keeps an explicit enable: false', async () => {
    const postcss = applyHtmlPlugin({ htmltransform: { enable: false } })
    expect(await compileStyle({ postcss })).toBe(source)
  })
})
