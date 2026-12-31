import { hooks, isArray, isNull, isString, isUndefined, Shortcuts, toCamelCase, toDashed, warn } from '@tarojs/shared'

import { PROPERTY_THRESHOLD } from '../constants'
import { MutationObserver, MutationRecordType } from '../dom-external/mutation-observer'
import { TaroElement } from './element'
import { styleProperties } from './style_properties'

// 不带引号的 url(，字母可能写成转义形式，例如 u\72l(；带引号的 url 由引号分支处理
const CSS_URL_REG = /(?:\\?u|\\0{0,4}[57]5(?:\r\n|[ \t\n\f\r])?)(?:\\?r|\\0{0,4}[57]2(?:\r\n|[ \t\n\f\r])?)(?:\\?l|\\0{0,4}[46]c(?:\r\n|[ \t\n\f\r])?)\((?!\s*["'])|/gi

// 返回结束符的位置；没有闭合时返回 start，让后面的声明仍能按分号拆分
function findCssValueEnd (text: string, start: number, delimiter: string) {
  // 未转义的换行会终止字符串，与浏览器一致
  const stop = delimiter === ')' ? '(' : '\n\r\f'
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i]
    if (char === '\\') {
      i += text.startsWith('\r\n', i + 1) ? 2 : 1
    } else if (char === delimiter) {
      return i
    } else if (stop.includes(char)) {
      break
    }
  }
  return start
}

// 按分号拆分声明，注释、字符串、转义字符和 url(...) 中的分号除外。逐字符扫描，避免超长的值让正则栈溢出
function splitCssDeclarations (text: string) {
  const rules: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === ';') {
      rules.push(text.slice(start, i))
      start = i + 1
    } else if (char === '"' || char === "'") {
      i = findCssValueEnd(text, i, char)
    } else if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end === -1) break
      i = end + 1
    } else if (char === 'u' || char === 'U' || char === '\\') {
      // image-url( 之类更长的函数名不是 url(
      if (i > 0 && /[\w\x80-\uFFFF-]/.test(text[i - 1])) {
        if (char === '\\') i++
        continue
      }
      CSS_URL_REG.lastIndex = i
      CSS_URL_REG.test(text)
      if (CSS_URL_REG.lastIndex > i) i = findCssValueEnd(text, CSS_URL_REG.lastIndex - 1, ')')
      else if (char === '\\') i++
    }
  }
  rules.push(text.slice(start))
  return rules
}

function recordCss (obj: Style) {
  MutationObserver.record({
    type: MutationRecordType.ATTRIBUTES,
    target: obj._element,
    attributeName: 'style',
    oldValue: obj.cssText
  })
}

function enqueueUpdate (obj: Style) {
  const element = obj._element
  if (element._root) {
    element.enqueueUpdate({
      path: `${element._path}.${Shortcuts.Style}`,
      value: obj.cssText
    })
  }
}

function setStyle (this: Style, newVal: string, styleKey: string) {
  process.env.NODE_ENV !== 'production' && warn(
    isString(newVal) && newVal.length > PROPERTY_THRESHOLD,
    `Style 属性 ${styleKey} 的值数据量过大，可能会影响渲染性能，考虑使用 CSS 类或其它方案替代。`
  )

  const old = this[styleKey]

  if (old === newVal) return

  !this._pending && recordCss(this)

  if (isNull(newVal) || isUndefined(newVal) || newVal === '') {
    this._usedStyleProp.delete(styleKey)
    delete this._value[styleKey]
  } else {
    this._usedStyleProp.add(styleKey)
    this._value[styleKey] = newVal
  }

  !this._pending && enqueueUpdate(this)
}

function initStyle (ctor: typeof Style, styleProperties: string[]) {
  const properties = {}

  for (let i = 0; i < styleProperties.length; i++) {
    const styleKey = styleProperties[i]

    if (ctor[styleKey]) return

    properties[styleKey] = {
      get (this: Style) {
        const val = this._value[styleKey]
        return isNull(val) || isUndefined(val) ? '' : val
      },
      set (this: Style, newVal: string) {
        setStyle.call(this, newVal, styleKey)
      }
    }
  }

  Object.defineProperties(ctor.prototype, properties)
}

function isCssVariable (propertyName) {
  return /^--/.test(propertyName)
}

export class Style {
  public _pending: boolean

  public _usedStyleProp: Set<string>

  public _value: Partial<CSSStyleDeclaration>

  public _element: TaroElement

  public constructor (element: TaroElement) {
    this._element = element
    this._usedStyleProp = new Set()
    this._value = {}
  }

  private setCssVariables (styleKey: string) {
    this.hasOwnProperty(styleKey) || Object.defineProperty(this, styleKey, {
      enumerable: true,
      configurable: true,
      get: () => {
        return this._value[styleKey] || ''
      },
      set: (newVal: string) => {
        setStyle.call(this, newVal, styleKey)
      }
    })
  }

  public get cssText () {
    if (!this._usedStyleProp.size) return ''

    const texts: string[] = []
    this._usedStyleProp.forEach(key => {
      const val = this[key]
      if (isNull(val) || isUndefined(val)) return
      let styleName = isCssVariable(key) ? key : toDashed(key)
      if (styleName.indexOf('webkit') === 0 || styleName.indexOf('Webkit') === 0) {
        styleName = `-${styleName}`
      }
      texts.push(`${styleName}: ${val};`)
    })
    return texts.join(' ')
  }

  public set cssText (str: string) {
    const rules = splitCssDeclarations(str ?? '')
    this._pending = true
    try {
      recordCss(this)
      this._usedStyleProp.forEach(prop => this.removeProperty(prop))
      for (let i = 0; i < rules.length; i++) {
        const rule = rules[i].trim()
        if (!rule) continue
        // 可能存在 'background: url(http:x/y/z)' 的情况
        const [name, ...parts] = rule.split(':')
        this.setProperty(name.trim(), parts.join(':').trim())
      }
    } finally {
      this._pending = false
    }
    enqueueUpdate(this)
  }

  public setProperty (propertyName: string, value?: string | null) {
    if (propertyName[0] === '-') {
      // 支持 webkit 属性或 css 变量
      this.setCssVariables(propertyName)
    } else {
      propertyName = toCamelCase(propertyName)
    }

    if (isNull(value) || isUndefined(value)) {
      this.removeProperty(propertyName)
    } else {
      this[propertyName] = value
    }
  }

  public removeProperty (propertyName: string): string {
    // Prefer stored keys while preserving dashed access to registered camelCase vendor setters.
    propertyName = isCssVariable(propertyName) || this._usedStyleProp.has(propertyName)
      ? propertyName
      : toCamelCase(propertyName)
    if (!this._usedStyleProp.has(propertyName)) {
      return ''
    }

    const value = this[propertyName]
    this[propertyName] = undefined
    return value
  }

  public getPropertyValue (propertyName: string) {
    // CSS variables retain their spelling; other names resolve through a stored key or camelCase.
    propertyName = isCssVariable(propertyName) || this._usedStyleProp.has(propertyName)
      ? propertyName
      : toCamelCase(propertyName)
    const value = this[propertyName]
    if (!value) {
      return ''
    }

    return value
  }
}

initStyle(Style, styleProperties)

hooks.tap('injectNewStyleProperties', (newStyleProperties: string[]) => {
  if (isArray(newStyleProperties)) {
    initStyle(Style, newStyleProperties)
  } else {
    if (typeof newStyleProperties !== 'string') return

    initStyle(Style, [newStyleProperties])
  }
})
