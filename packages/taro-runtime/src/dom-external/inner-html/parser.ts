import { isFunction } from '@tarojs/shared'

import { Current } from '../../current'
import { options } from '../../options'
import { Scanner, Token } from './scanner'
import StyleTagParser from './style'
import { isBlockElements, isInlineElements, isMiniElements, specialMiniElements } from './tags'
import { unquote } from './utils'

import type { TaroDocument } from '../../dom/document'
import type { TaroElement } from '../../dom/element'
import type { TaroNode } from '../../dom/node'

interface State {
  tokens: Token[]
  cursor: number
  stack: Element[]
}

const closingTagAncestorBreakers = {
  li: ['ul', 'ol', 'menu'],
  dt: ['dl'],
  dd: ['dl'],
  tbody: ['table'],
  thead: ['table'],
  tfoot: ['table'],
  tr: ['table'],
  td: ['table']
}

interface Node {
  type: string
}

interface Comment extends Node {
  type: 'comment'
  content: string
}

export interface Text extends Node {
  type: 'text'
  content: string
}

export interface Element extends Node {
  type: 'element'
  tagName: string
  children: ChildNode[]
  attributes: string[]
}

export interface ParsedTaroElement extends TaroElement{
  h5tagName?: string
}

type ChildNode = Comment | Text | Element

function hasTerminalParent (tagName: string, stack: Element[]) {
  const tagParents: undefined | string[] = closingTagAncestorBreakers[tagName]
  if (tagParents) {
    let currentIndex = stack.length - 1
    while (currentIndex >= 0) {
      const parentTagName = stack[currentIndex].tagName
      if (parentTagName === tagName) {
        break
      }
      if (tagParents && tagParents.includes(parentTagName!)) {
        return true
      }
      currentIndex--
    }
  }
  return false
}

function getTagName (tag: string) {
  if (options.html!.renderHTMLTag) {
    return tag
  }

  if (specialMiniElements[tag]) {
    return specialMiniElements[tag]
  } else if (isMiniElements(tag)) {
    return tag
  } else if (isBlockElements(tag)) {
    return 'view'
  } else if (isInlineElements(tag)) {
    return 'text'
  }

  return 'view'
}

// React 设置 innerHTML 时宿主可能还未挂载。只有微信的 HTML span 需要在挂载后
// 按所属页面选择原生 span 或 text，不能把解析时的前台页面当成最终归属。
function spanDescriptors (fallback: 'span' | 'text'): PropertyDescriptorMap {
  return {
    nodeName: {
      get (this: TaroElement) {
        const page = this._root?.ctx
        if (!page) return fallback
        return page.renderer === 'skyline' ? 'span' : 'text'
      },
      // transformElement 显式改名时保留用户的映射。
      set (this: TaroElement, value: string) {
        Object.defineProperty(this, 'nodeName', { value, writable: true })
      }
    },
    tagName: {
      get (this: TaroElement) {
        return this.nodeName.toUpperCase()
      },
      set (this: TaroElement, value: string) {
        Object.defineProperty(this, 'tagName', { value, writable: true })
      }
    }
  }
}

const weappSpanNames = process.env.TARO_ENV === 'weapp'
  ? { skyline: spanDescriptors('span'), webview: spanDescriptors('text') }
  : undefined

export function copyHtmlSpanNames (source: ParsedTaroElement, target: ParsedTaroElement) {
  if (!weappSpanNames || source.h5tagName?.toLowerCase() !== 'span') return

  // Vue 会跨页面克隆静态内容。副本挂载前沿用源节点当前的名称，挂载后读取自己的页面。
  target.h5tagName = source.h5tagName
  const { skyline, webview } = weappSpanNames
  const names = target.nodeName === 'span' ? skyline : webview
  for (const key of ['nodeName', 'tagName'] as const) {
    const getter = Object.getOwnPropertyDescriptor(source, key)?.get
    if (getter === skyline[key].get || getter === webview[key].get) {
      Object.defineProperty(target, key, names[key])
    } else {
      target[key] = source[key]
    }
  }
}

function splitEqual (str: string) {
  const sep = '='
  const idx = str.indexOf(sep)
  if (idx === -1) return [str]
  const key = str.slice(0, idx).trim()
  const value = str.slice(idx + sep.length).trim()
  return [key, value]
}

function format (
  children: ChildNode[],
  document: TaroDocument,
  context: {
    spanNames?: PropertyDescriptorMap
    styleTagParser: StyleTagParser
    descendantList: number[]
  },
  parent?: TaroElement
) {
  return children
    .filter(child => {
      // 过滤注释和空文本节点
      if (child.type === 'comment') {
        return false
      } else if (child.type === 'text') {
        return child.content !== ''
      }
      return true
    })
    .map((child: Text | Element) => {
      // 文本节点
      if (child.type === 'text') {
        let text = document.createTextNode(child.content)
        if (isFunction(options.html!.transformText)) {
          text = options.html!.transformText(text, child)
        }
        parent?.appendChild(text)
        return text
      }

      const { spanNames, styleTagParser, descendantList } = context
      const el: ParsedTaroElement = document.createElement(getTagName(child.tagName))
      el.h5tagName = child.tagName

      parent?.appendChild(el)

      if (!options.html!.renderHTMLTag) {
        if (spanNames && el.nodeName === 'span') {
          Object.defineProperties(el, spanNames)
        }
        el.className = `h5-${child.tagName}`
      }

      for (let i = 0; i < child.attributes.length; i++) {
        const attr = child.attributes[i]
        const [key, value] = splitEqual(attr)
        if (key === 'class') {
          const className = unquote(value || '')
          if (className) el.className += ' ' + className
        } else if (key[0] === 'o' && key[1] === 'n') {
          continue
        } else {
          // a bare `style` is an empty string, other bare attributes are booleans
          el.setAttribute(key, value == null ? key !== 'style' || '' : unquote(value))
        }
      }

      const list = descendantList.slice()
      const style = styleTagParser.matchStyle(child.tagName, el, list)

      el.setAttribute('style', style + el.style.cssText)
      // console.log('style, ', style)

      format(child.children, document, {
        spanNames,
        styleTagParser,
        descendantList: list
      }, el)

      if (isFunction(options.html!.transformElement)) {
        return options.html!.transformElement(el, child)
      }

      return el
    })
}

export function parser (html: string, document: TaroDocument, host?: TaroNode) {
  const styleTagParser = new StyleTagParser()
  html = styleTagParser.extractStyle(html)

  const tokens = new Scanner(html).scan()

  const root: Element = { tagName: '', children: [], type: 'element', attributes: [] }

  const state = { tokens, options, cursor: 0, stack: [root] }
  parse(state)

  let spanNames: PropertyDescriptorMap | undefined
  if (weappSpanNames) {
    const page = host?._root?.ctx ?? Current.page
    spanNames = page?.renderer === 'skyline' ? weappSpanNames.skyline : weappSpanNames.webview
  }
  return format(root.children, document, {
    spanNames,
    styleTagParser,
    descendantList: Array(styleTagParser.styles.length).fill(0)
  })
}

function parse (state: State) {
  const { tokens, stack } = state
  let { cursor } = state

  const len = tokens.length

  let nodes = stack[stack.length - 1].children

  while (cursor < len) {
    const token = tokens[cursor]
    if (token.type !== 'tag-start') {
      // comment or text
      nodes.push(token as ChildNode)
      cursor++
      continue
    }

    const tagToken = tokens[++cursor]
    cursor++
    const tagName = tagToken.content!.toLowerCase()
    if (token.close) {
      let index = stack.length
      let shouldRewind = false
      while (--index > -1) {
        if (stack[index].tagName === tagName) {
          shouldRewind = true
          break
        }
      }
      while (cursor < len) {
        const endToken = tokens[cursor]
        if (endToken.type !== 'tag-end') break
        cursor++
      }
      if (shouldRewind) {
        stack.splice(index)
        break
      } else {
        continue
      }
    }

    const isClosingTag = options.html!.closingElements.has(tagName)
    let shouldRewindToAutoClose = isClosingTag
    if (shouldRewindToAutoClose) {
      shouldRewindToAutoClose = !hasTerminalParent(tagName, stack)
    }

    if (shouldRewindToAutoClose) {
      let currentIndex = stack.length - 1
      while (currentIndex > 0) {
        if (tagName === stack[currentIndex].tagName) {
          stack.splice(currentIndex)
          const previousIndex = currentIndex - 1
          nodes = stack[previousIndex].children
          break
        }
        currentIndex = currentIndex - 1
      }
    }

    const attributes: string[] = []
    let attrToken: Token
    while (cursor < len) {
      attrToken = tokens[cursor]
      if (attrToken.type === 'tag-end') break
      attributes.push(attrToken.content!)
      cursor++
    }

    cursor++
    const children: Element[] = []
    const element: Element = {
      type: 'element',
      tagName: tagToken.content!,
      attributes,
      children
    }
    nodes.push(element)

    const hasChildren = !(attrToken!.close || options.html!.voidElements.has(tagName))
    if (hasChildren) {
      stack.push({ tagName, children } as any)
      const innerState: State = { tokens, cursor, stack }
      parse(innerState)
      cursor = innerState.cursor
    }
  }

  state.cursor = cursor
}
