import { describe, expect, test } from 'vitest'

import { getComponentName } from '../../taro-runner-utils/src/bundler/componentName'
import SubPackageIndiePlugin from '../src/plugins/SubPackageIndiePlugin'

const SOURCE_DIR = '/tmp/taro-indie'

function createPlugin () {
  const miniPlugin: any = {
    appConfig: {
      pages: ['pages/index/index'],
      subPackageIndie: [
        {
          mainPackageRoot: 'pages/index/index',
          subPackageRoots: [{ path: 'pages/sub1/index' }],
        },
      ],
    },
    nativeComponents: new Map(),
    options: {
      newBlended: true,
      sourceDir: SOURCE_DIR,
      fileType: { style: '.wxss', templ: '.wxml', config: '.json' },
      logger: { quiet: true },
      combination: { config: {} },
    },
    getComponentName: (p: string) => getComponentName(p, SOURCE_DIR),
  }
  return new SubPackageIndiePlugin(miniPlugin)
}

describe('SubPackageIndiePlugin 源码目录边界', () => {
  test('同前缀相邻目录的模块不参与源码分包分类，也不触发严格校验', () => {
    const plugin = createPlugin()
    // `src-shared` 是 `src` 的字符串前缀，旧的 startsWith 判定会把它误判进源码目录，
    // 随后 getComponentName 因目录边界校验抛错、构建中断
    expect(
      plugin.shouldSkipSubPackageIndieModule({ resource: `${SOURCE_DIR}-shared/Card.js` }, 'pages/sub1')
    ).toBe(false)
  })

  test('源码目录内的模块照常分类', () => {
    const plugin = createPlugin()
    // pages/sub1/index 归属 pages/sub1 分包，与 root=pages/index 不同 → 跳过
    expect(
      plugin.shouldSkipSubPackageIndieModule({ resource: `${SOURCE_DIR}/pages/sub1/index.js` }, 'pages/index')
    ).toBe(true)
    // 同一 root → 不跳过
    expect(
      plugin.shouldSkipSubPackageIndieModule({ resource: `${SOURCE_DIR}/pages/sub1/index.js` }, 'pages/sub1')
    ).toBe(false)
  })

  test('源码目录外的普通依赖继续参与构建，但不进入源码分包分类', () => {
    const plugin = createPlugin()
    expect(
      plugin.shouldSkipSubPackageIndieModule({ resource: '/other/lib/index.js' }, 'pages/sub1')
    ).toBe(false)
    expect(
      plugin.shouldSkipSubPackageIndieModule({ resource: '/other/lib/index.js' }, 'pages/index')
    ).toBe(false)
  })
})
