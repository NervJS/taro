import * as babel from '@babel/core'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import * as ts from 'typescript'
import { describe, expect, test } from 'vitest'

import { document } from '../src/index'

const elementPath = resolve(__dirname, '../src/dom/element.ts')

// 复现 babel loose 模式（ES5 目标）对 element.ts 的编译：
// 若 setter 内是 `super.textContent = text`，loose 模式会被编译成 `this.textContent = text`，
// 从而在 setter 内无限递归（issue #16512）。
function compileWithBabelLoose (filePath: string): string {
  const source = readFileSync(filePath, 'utf-8')
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2015, module: ts.ModuleKind.ESNext }
  }).outputText
  const result = babel.transformSync(js, {
    babelrc: false,
    configFile: false,
    presets: [['@babel/preset-env', { targets: 'ie 11', loose: true, modules: false }]]
  })
  return result!.code!
}

describe('TaroElement textContent setter', () => {
  test('babel loose compile does not turn the setter into a self-assignment', () => {
    const compiled = compileWithBabelLoose(elementPath)
    const selfAssign = /\bthis\.textContent\s*=(?!=)/.exec(compiled)
    expect(selfAssign, 'loose-mode compile of textContent setter recurses').toBeNull()
  })

  test('setting textContent replaces children with a text node and clears them', () => {
    const el = document.createElement('view')
    el.textContent = 'hello'
    expect(el.textContent).toBe('hello')
    expect(el.childNodes.length).toBe(1)

    el.textContent = ''
    expect(el.textContent).toBe('')
    expect(el.childNodes.length).toBe(0)
  })
})
