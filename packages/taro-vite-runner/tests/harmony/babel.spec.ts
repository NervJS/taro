import { expect, test } from 'vitest'

import importPlugin from '../../src/harmony/babel'

import type { ViteHarmonyCompilerContext } from '@tarojs/taro/types/compile/viteCompilerContext'
import type { Plugin } from 'vite'

test('does not parse Vue SFC source with babel before the Vue plugin compiles it', () => {
  const [preTransform] = importPlugin({
    taroConfig: {},
    frameworkExts: ['.vue'],
    sourceDir: '/src',
  } as unknown as ViteHarmonyCompilerContext) as Plugin[]
  const sfc = '<template>\n  <view class="index" />\n</template>\n<script>\nexport default {}\n</script>\n'

  expect(() => (preTransform.transform as any).call({}, sfc, '/src/pages/index/index.vue')).not.toThrow()
})
