import { describe, expect, it } from 'vitest'

import { findTaroBindings, scanCode } from '../src/shared-runtime/scan-imperative-api'

describe('findTaroBindings（覆盖多种导入形态）', () => {
  it('默认导入 → namespace', () => {
    const b = findTaroBindings("import Taro from '@tarojs/taro'")
    expect(b.namespaces.has('Taro')).toBe(true)
  })

  it('默认 + 具名混合导入', () => {
    const b = findTaroBindings("import Taro, { showToast, useLoad } from '@tarojs/taro'")
    expect(b.namespaces.has('Taro')).toBe(true)
    expect(b.named.has('showToast')).toBe(true)
    expect(b.named.has('useLoad')).toBe(true)
  })

  it('具名别名导入 → 取本地别名', () => {
    const b = findTaroBindings("import { getSystemInfoSync as g } from '@tarojs/taro'")
    expect(b.named.has('g')).toBe(true)
    expect(b.named.get('g')).toBe('getSystemInfoSync')
    expect(b.named.has('getSystemInfoSync')).toBe(false)
  })

  it('命名空间导入 * as', () => {
    const b = findTaroBindings("import * as Taro from '@tarojs/taro'")
    expect(b.namespaces.has('Taro')).toBe(true)
  })

  it('require 默认 → namespace', () => {
    const b = findTaroBindings("const Taro = require('@tarojs/taro')")
    expect(b.namespaces.has('Taro')).toBe(true)
  })

  it('require 解构（含重命名 :） → named', () => {
    const b = findTaroBindings("const { showToast, getSystemInfoSync: g } = require('@tarojs/taro')")
    expect(b.named.has('showToast')).toBe(true)
    expect(b.named.has('g')).toBe(true)
    expect(b.named.get('g')).toBe('getSystemInfoSync')
  })

  it('注释和字符串里的导入不建立绑定', () => {
    const code = [
      "/* import Fake from '@tarojs/taro' */",
      '"import Other from \'@tarojs/taro\'"',
      "// const { showToast } = require('@tarojs/taro')",
      "import Taro /* binding */ from '@tarojs/taro'",
    ].join('\n')
    const b = findTaroBindings(code)
    expect([...b.namespaces]).toEqual(['Taro'])
    expect(b.named.size).toBe(0)
  })
})

describe('scanCode（顶层命令式 API 调用检测）', () => {
  it.each([
    "import { showToast as useToast } from '@tarojs/taro'",
    "const { showToast: useToast } = require('@tarojs/taro')",
  ])('命令式 API 的 use 前缀别名仍应告警：%s', (binding) => {
    const hits = scanCode(`${binding}\nuseToast()`)
    expect(hits.map(hit => hit.api)).toEqual(['useToast'])
  })

  it.each([
    "import { useLoad as loaded } from '@tarojs/taro'",
    "const { useLoad: loaded } = require('@tarojs/taro')",
  ])('hook 的非 use 前缀别名不告警：%s', (binding) => {
    expect(scanCode(`${binding}\nloaded()`)).toEqual([])
  })

  it('同行闭合块注释不产生调用或影响花括号深度，并保留两侧真实代码', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      '/* Taro.showToast() { */',
      'Taro.showToast(); /* { Taro.showModal() } */ Taro.hideToast()',
    ].join('\n')
    expect(scanCode(code).map(hit => [hit.api, hit.line])).toEqual([
      ['Taro.showToast', 3],
      ['Taro.hideToast', 3],
    ])
  })

  it('多行块注释不产生调用或影响深度，并保留起止行真实代码', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      'Taro.showToast(); /* {',
      'Taro.showModal()',
      '} */ Taro.hideToast()',
    ].join('\n')
    expect(scanCode(code).map(hit => [hit.api, hit.line])).toEqual([
      ['Taro.showToast', 2],
      ['Taro.hideToast', 4],
    ])
  })

  it('字符串中的注释标记、转义引号和花括号不影响后续真实调用', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      "const block = '/*'",
      'const url = "https://host/{"; Taro.showToast()',
      String.raw`const escaped = "\" /* { Taro.showModal()"; Taro.hideToast()`,
    ].join('\n')
    expect(scanCode(code).map(hit => [hit.api, hit.line])).toEqual([
      ['Taro.showToast', 3],
      ['Taro.hideToast', 4],
    ])
  })

  it('JSX 文本里的单引号不吞掉组件闭合花括号及后续顶层调用', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      "function App() { return <Text>Don't wait</Text> }",
      'Taro.showToast()',
    ].join('\n')
    expect(scanCode(code).map(hit => [hit.api, hit.line])).toEqual([
      ['Taro.showToast', 3],
    ])
  })

  it('除法表达式不屏蔽后续真实调用', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      'const ratio = left / right / 2; Taro.showToast()',
    ].join('\n')
    expect(scanCode(code).map(hit => hit.api)).toEqual(['Taro.showToast'])
  })

  it('正则字面量中的引号和注释标记不被当作字符串或注释', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      String.raw`const quotes = /["']/; Taro.showToast()`,
      String.raw`const url = /https?:\/\/host/; Taro.hideToast()`,
    ].join('\n')
    expect(scanCode(code).map(hit => [hit.api, hit.line])).toEqual([
      ['Taro.showToast', 2],
      ['Taro.hideToast', 3],
    ])
  })

  it('模板文本不告警，插值中的顶层表达式保留行号并告警', () => {
    const code = [
      "import Taro, { showToast as toast } from '@tarojs/taro'",
      'const text = `Taro.showModal() ${',
      '  Taro.showToast()',
      '} ${`nested ${toast()}`} ${"Taro.hideToast()"}`', // eslint-disable-line no-template-curly-in-string
    ].join('\n')
    expect(scanCode(code).map(hit => [hit.api, hit.line])).toEqual([
      ['Taro.showToast', 3], ['toast', 4],
    ])
  })

  it('模板插值内的延迟函数不告警，嵌套对象表达式中的调用仍告警', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      'const lazy = `${() => Taro.showToast()}`', // eslint-disable-line no-template-curly-in-string
      'const value = `${({',
      '  title: Taro.getSystemInfoSync()',
      '}).title}`',
    ].join('\n')
    expect(scanCode(code).map(hit => [hit.api, hit.line])).toEqual([
      ['Taro.getSystemInfoSync', 4],
    ])
  })

  it('同一行的独立插值不继承前一个插值的延迟标记', () => {
    const code = [
      "import Taro, { showModal as modal } from '@tarojs/taro'",
      'const value = `${() => Taro.showToast()} ${Taro.showModal()} ${function () { return Taro.showToast() }} ${modal()}`', // eslint-disable-line no-template-curly-in-string
    ].join('\n')
    expect(scanCode(code).map(hit => [hit.api, hit.line])).toEqual([
      ['Taro.showModal', 2], ['modal', 2],
    ])
  })

  it('嵌套模板仍保留外层延迟函数的执行上下文', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      'const lazy = `${() => `nested ${Taro.showToast()}`}`', // eslint-disable-line no-template-curly-in-string
      'const immediate = `${`nested ${Taro.showModal()}`}`', // eslint-disable-line no-template-curly-in-string
    ].join('\n')
    expect(scanCode(code).map(hit => [hit.api, hit.line])).toEqual([
      ['Taro.showModal', 3],
    ])
  })

  it('多行模板字符串中的文本不产生调用或影响后续深度', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      'const text = `/* {',
      'Taro.showToast()',
      '`',
      'Taro.hideToast()',
    ].join('\n')
    expect(scanCode(code).map(hit => [hit.api, hit.line])).toEqual([
      ['Taro.hideToast', 5],
    ])
  })

  it('顶层 Taro.showToast() → 命中', () => {
    const hits = scanCode("import Taro from '@tarojs/taro'\nTaro.showToast({ title: 'x' })")
    expect(hits.length).toBe(1)
    expect(hits[0].api).toBe('Taro.showToast')
  })

  it('顶层具名裸调用 showToast() → 命中（P2 修复：早期漏报）', () => {
    const hits = scanCode("import { showToast } from '@tarojs/taro'\nshowToast({ title: 'x' })")
    expect(hits.length).toBe(1)
    expect(hits[0].api).toBe('showToast')
  })

  it('别名裸调用 g() → 命中', () => {
    const hits = scanCode("import { getSystemInfoSync as g } from '@tarojs/taro'\nconst info = g()")
    expect(hits.length).toBe(1)
    expect(hits[0].api).toBe('g')
  })

  it('函数体/组件体内调用（深度>0） → 不报', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      'function App() {',
      '  Taro.showToast({ title: "x" })',
      '  return null',
      '}',
    ].join('\n')
    expect(scanCode(code).length).toBe(0)
  })

  it('hooks（use 开头）不报', () => {
    const code = "import { useLoad } from '@tarojs/taro'\nuseLoad(() => {})"
    expect(scanCode(code).length).toBe(0)
    const code2 = "import Taro from '@tarojs/taro'\nTaro.useReady(() => {})"
    expect(scanCode(code2).length).toBe(0)
  })

  it('无 @tarojs/taro 导入 → 不报', () => {
    expect(scanCode("import x from 'other'\nx.foo()").length).toBe(0)
  })

  it('注释/字符串里的调用不误报', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      '// Taro.showToast() in comment',
      'const s = "Taro.showToast()"',
    ].join('\n')
    expect(scanCode(code).length).toBe(0)
  })

  it('成员访问的同名方法不误伤具名裸调用（obj.showToast 不算 showToast 裸调用）', () => {
    const code = "import { showToast } from '@tarojs/taro'\nother.showToast()"
    // other.showToast() 是成员调用，obj=other 不在 namespaces，且 BARE_CALL_RE 前置排除了 . 前缀
    expect(scanCode(code).length).toBe(0)
  })

  // ---- 延迟上下文（review Finding 1 修复）：顶层定义但不立即执行 ----
  it('顶层箭头函数体（表达式）内的调用 → 不报', () => {
    const code = "import Taro from '@tarojs/taro'\nexport const showErr = () => Taro.showToast({ icon: 'none' })"
    expect(scanCode(code).length).toBe(0)
  })

  it('顶层箭头函数体（表达式）内的具名裸调用 → 不报', () => {
    const code = "import { showToast } from '@tarojs/taro'\nexport const t = () => showToast()"
    expect(scanCode(code).length).toBe(0)
  })

  it('顶层单行箭头体块 { showToast() } → 不报', () => {
    const code = "import { showToast } from '@tarojs/taro'\nconst cb = () => { showToast() }"
    expect(scanCode(code).length).toBe(0)
  })

  it('顶层函数表达式体内调用 → 不报', () => {
    const code = "import Taro from '@tarojs/taro'\nconst f = function () { Taro.showToast() }"
    expect(scanCode(code).length).toBe(0)
  })

  it('立即执行的顶层调用仍应命中（不被 => 隔壁行影响）', () => {
    const code = [
      "import Taro from '@tarojs/taro'",
      'const f = () => 1', // 顶层箭头（无风险）
      'Taro.showToast()', // 立即执行 —— 应命中
    ].join('\n')
    expect(scanCode(code).length).toBe(1)
  })
})
