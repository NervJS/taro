import postcss from 'postcss'
import { describe, expect, test } from 'vitest'

import { getDefaultPostcssConfig } from '../../src/postcss/postcss.mini'
import { getPostcssPlugins } from '../../src/utils'
import { TaroCompilerContext } from '../../src/utils/compiler/mini'

import type { ViteMiniBuildConfig } from '@tarojs/taro/types/compile/viteCompilerContext'

const source = 'view, button, input, textarea { box-sizing: border-box; }\n'

async function compileStyle (rawTaroConfig: Partial<ViteMiniBuildConfig>) {
  // Run real config normalization without initializing app/page discovery.
  const context = Object.assign(Object.create(TaroCompilerContext.prototype), { rawTaroConfig }) as TaroCompilerContext
  context.processConfig()

  const postcssOption = getDefaultPostcssConfig({
    designWidth: 750,
    deviceRatio: context.taroConfig.deviceRatio,
    postcssOption: context.taroConfig.postcss,
  })
  const result = await postcss(getPostcssPlugins(process.cwd(), postcssOption)).process(source, { from: undefined })
  return result.css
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
})
