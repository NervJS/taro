import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { getComponentName, getNpmComponentName } from '../../taro-runner-utils/src/bundler/componentName'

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
    ['目录段含扩展名同名字符串时不动目录名', '/project/src/a.ts/b.ts', 'a.ts/b'],
    ['多点文件名只去掉最后一个扩展名', '/project/src/foo.bar.tsx', 'foo.bar'],
    ['无扩展名原样保留', '/project/src/foo', 'foo'],
  ])('仅移除末尾扩展名：%s', (_name, componentPath, expected) => {
    expect(getComponentName(componentPath, '/project/src')).toBe(expected)
  })

  it('项目根经符号链接解析时不误判为越界', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-component-name-'))
    try {
      const realRoot = path.join(tmp, 'real')
      const realSrc = path.join(realRoot, 'src')
      fs.mkdirSync(realSrc, { recursive: true })
      const realComp = path.join(realSrc, 'foo.tsx')
      fs.writeFileSync(realComp, '')
      const linkRoot = path.join(tmp, 'link')
      fs.symlinkSync(realRoot, linkRoot, 'dir')

      // sourceDir 走符号链接、componentPath 是真实路径
      expect(getComponentName(realComp, path.join(linkRoot, 'src'))).toBe('foo')
      // 反过来
      expect(getComponentName(path.join(linkRoot, 'src', 'foo.tsx'), realSrc)).toBe('foo')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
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

describe('getNpmComponentName', () => {
  it('node_modules 换成 npm 并保留前缀目录', () => {
    expect(
      getNpmComponentName('/project/packages/app/node_modules/foo/bar.js', '/project')
    ).toBe('packages/app/npm/foo/bar')
  })

  it('在 Windows 下忽略盘符大小写差异', () => {
    expect(
      getNpmComponentName('D:\\project\\node_modules\\foo\\bar.js', 'd:\\project')
    ).toBe('npm/foo/bar')
  })

  it.each([
    ['POSIX 绝对路径', '/other/node_modules/foo/bar.js', '/project'],
    ['不同盘符', 'E:\\other\\node_modules\\foo\\bar.js', 'D:\\project'],
  ])('不在 context 内时去掉盘符/根前缀：%s', (_name, componentPath, context) => {
    expect(getNpmComponentName(componentPath, context)).toBe('other/npm/foo/bar')
  })
})
