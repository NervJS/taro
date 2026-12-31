import { describe, expect, it } from 'vitest'

import { getComponentName } from '../../taro-runner-utils/src/bundler/componentName'

describe('getComponentName', () => {
  it('生成相对于 sourceDir 的组件路径并移除扩展名', () => {
    expect(
      getComponentName(
        '/project/src/product/pages/components/menulistview/ascf/index.tsx',
        '/project/src'
      )
    ).toBe('product/pages/components/menulistview/ascf/index')
  })

  it('在 Windows 下忽略盘符大小写差异', () => {
    expect(
      getComponentName(
        'D:\\project\\src\\product\\pages\\components\\menulistview\\ascf\\index.tsx',
        'd:\\project\\src'
      )
    ).toBe('product/pages/components/menulistview/ascf/index')
  })

  it.each(['comp', 'base', 'custom-wrapper', 'sub-package/base'])('保留内部相对输出名 %s', outputName => {
    expect(getComponentName(outputName, '/project/src')).toBe(outputName)
  })

  it('在 buildPlugin 模式下移除 plugin 目录', () => {
    expect(
      getComponentName(
        'D:\\project\\src\\plugin\\components\\share\\index.ts',
        'd:\\project\\src',
        true
      )
    ).toBe('components/share/index')
  })

  it.each([
    ['源码目录的父目录', 'D:\\project\\src-other\\components\\share\\index.ts', 'D:\\project\\src'],
    ['不同盘符', 'E:\\project\\src\\components\\share\\index.ts', 'D:\\project\\src'],
    ['源码目录本身', 'D:\\project\\src', 'd:\\project\\src']
  ])('拒绝位于 sourceDir 外的组件：%s', (_name, componentPath, sourceDir) => {
    expect(() => getComponentName(componentPath, sourceDir)).toThrow(
      `Component "${componentPath}" must be inside sourceDir "${sourceDir}"`
    )
  })
})
