import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { getComponentName, getNpmComponentName, getRelativeOutputPath, isPathInsideOf } from '../../taro-runner-utils/src/bundler/componentName'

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

describe('isPathInsideOf', () => {
  it.each([
    ['源码目录内的文件', '/project/src', '/project/src/pages/index.js', true],
    ['同前缀相邻目录不算在内', '/project/src', '/project/src-shared/Card.js', false],
    ['同前缀相邻目录（src-other）', '/project/src', '/project/src-other/x.js', false],
    ['Windows 盘符大小写差异', 'D:\\project\\src', 'd:\\project\\src\\pages\\a.js', true],
    ['Windows 同前缀相邻目录', 'D:\\project\\src', 'D:\\project\\src-shared\\Card.js', false],
    ['不同盘符', 'D:\\project\\src', 'E:\\project\\src\\a.js', false],
    ['目录外的普通依赖', '/project/src', '/other/lib.js', false],
  ])('%s', (_name, dir, target, expected) => {
    expect(isPathInsideOf(dir, target)).toBe(expected)
  })

  it('符号链接项目根不误判为越界', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-inside-of-'))
    try {
      const realRoot = path.join(tmp, 'real')
      const realSrc = path.join(realRoot, 'src')
      fs.mkdirSync(realSrc, { recursive: true })
      const realComp = path.join(realSrc, 'foo.tsx')
      fs.writeFileSync(realComp, '')
      const linkRoot = path.join(tmp, 'link')
      fs.symlinkSync(realRoot, linkRoot, 'dir')

      expect(isPathInsideOf(path.join(linkRoot, 'src'), realComp)).toBe(true)
      expect(isPathInsideOf(realSrc, path.join(linkRoot, 'src', 'foo.tsx'))).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('getRelativeOutputPath', () => {
  it.each([
    ['根级组件引用根级 base', 'foo', 'base.wxml', './base.wxml'],
    ['一级目录组件', 'components/foo', 'base.wxml', '../base.wxml'],
    ['多级目录组件', 'components/share/index', 'base.wxml', '../../base.wxml'],
    ['页面引用根级 base', 'pages/index/index', 'base.wxml', '../../base.wxml'],
    ['页面引用根级 comp', 'pages/index/index', 'comp', '../../comp'],
    ['独立分包页面引用分包内 base', 'sub1/pages/foo/foo', 'sub1/base.wxml', '../../base.wxml'],
    ['同目录引用分包内 base', 'pages/sub1/index', 'pages/sub1/base.wxml', './base.wxml'],
    ['同目录引用分包内 comp', 'pages/sub1/index', 'pages/sub1/comp', './comp'],
    ['跨目录引用', 'shared/foo', 'sub1/base.wxml', '../sub1/base.wxml'],
  ])('%s', (_name, fromName, toFile, expected) => {
    expect(getRelativeOutputPath(fromName, toFile)).toBe(expected)
  })

  it('符号链接下产物名与模板引用保持一致', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-output-name-'))
    try {
      const realRoot = path.join(tmp, 'real')
      const realSrc = path.join(realRoot, 'src')
      const realComp = path.join(realSrc, 'components', 'foo.tsx')
      fs.mkdirSync(path.dirname(realComp), { recursive: true })
      fs.writeFileSync(realComp, '')
      const linkRoot = path.join(tmp, 'link')
      fs.symlinkSync(realRoot, linkRoot, 'dir')

      // 产物名与模板引用必须出自同一输出名，否则 <import src> 会指到产物目录之外
      const name = getComponentName(realComp, path.join(linkRoot, 'src'))
      expect(name).toBe('components/foo')
      expect(getRelativeOutputPath(name, 'base.wxml')).toBe('../base.wxml')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
