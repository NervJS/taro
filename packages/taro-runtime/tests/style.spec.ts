import { afterAll, describe, expect, test, vi } from 'vitest'

import * as runtime from '../src/index'

let Style: any

describe('style', () => {
  Style = runtime.Style
  const document = runtime.document

  afterAll(() => {
    process.env.FRAMEWORK = ''
  })

  test('works', () => {
    const root = document.createElement('root')
    const style = new Style(root)
    style.color = 'red'
    expect(style._usedStyleProp.size).toBe(1)
    expect(style.getPropertyValue('color')).toBe('red')
    style.fontSize = '16'
    expect(style._usedStyleProp.size).toBe(2)
    expect(style.getPropertyValue('font-size')).toBe('16')
    style.removeProperty('font-size')
    expect(style._usedStyleProp.size).toBe(1)
    expect(style.fontSize).toBe('')
    style.setProperty('font-weight', 'bold')
    expect(style._usedStyleProp.size).toBe(2)
    expect(style.fontWeight).toBe('bold')
    expect(style.cssText).toBe('color: red; font-weight: bold;')
    style.cssText = ''
    expect(style.cssText).toBe('')
    expect(style._usedStyleProp.size).toBe(0)
    expect(style.color).toBe('')
    expect(style.fontWeight).toBe('')
    style.textAlign = 'center'
    expect(style.cssText).toBe('text-align: center;')
    style.cssText = 'color: red; font-weight: bold;'
    expect(style._usedStyleProp.size).toBe(2)
    expect(style.fontWeight).toBe('bold')
    expect(style.color).toBe('red')
  })

  test('css variables', () => {
    const root = document.createElement('root')
    const style = new Style(root)
    style.setProperty('--main-color', 'red')
    expect(style.getPropertyValue('--main-color')).toBe('red')
    expect(style.removeProperty('--main-color')).toBe('red')
    expect(style.cssText).toBe('')
    style.setProperty('--main-color', 'blue')
    style.cssText = 'color: red;'
    expect(style.cssText).toBe('color: red;')
  })

  test.each([
    ['base64 url', 'url(data:image/png;base64,AAAA)'],
    ['quoted url with parentheses', `url("data:image/svg+xml;utf8,<svg><g transform='rotate(45)'/></svg>")`],
    ['url with escaped quotes', `url(${JSON.stringify('data:image/svg+xml;utf8,<svg style="fill:red;stroke:blue"/>')})`],
    ['quoted string', '";"'],
    ['quoted string with an escaped line break', '"a\\\r\n;b"'],
  ])('cssText keeps semicolons inside a value: %s', (_, value) => {
    const style = new Style(document.createElement('root'))
    style.cssText = `background: ${value}; --icon: ${value}; color: red`
    expect(style.background).toBe(value)
    expect(style.getPropertyValue('--icon')).toBe(value)
    expect(style.cssText).toBe(`background: ${value}; --icon: ${value}; color: red;`)
  })

  test.each([
    'content: "\\""; color: red; font-family: "A";',
    'background: url( "a)" ); color: red; font-family: "A";',
  ])('cssText does not merge declarations that contain quotes: %s', (cssText) => {
    const style = new Style(document.createElement('root'))
    style.cssText = cssText
    expect(style._usedStyleProp.size).toBe(3)
    expect(style.color).toBe('red')
    expect(style.cssText).toBe(cssText)
  })

  test('cssText ignores a quote inside a comment', () => {
    const style = new Style(document.createElement('root'))
    style.cssText = `/* don't */ width: 1px; font-family: 'A'; height: 2px`
    expect(style.fontFamily).toBe(`'A'`)
    expect(style.height).toBe('2px')
  })

  test('cssText still splits on semicolons after an unclosed url or quote', () => {
    const style = new Style(document.createElement('root'))
    style.cssText = 'background: url(foo; color: red; content: "; width: 1px'
    expect(style.cssText).toBe('background: url(foo; color: red; content: "; width: 1px;')
    expect(style._usedStyleProp.size).toBe(4)
  })

  test.each([
    String.raw`url(/img\(1\).png?type=image/*)`,
    String.raw`URL(a\)/*b)`,
    String.raw`u\72l(/img.png?type=image/*)`
  ])('keeps declarations after %s independent', value => {
    const style = new Style(document.createElement('root'))
    style.cssText = `background: ${value}; color: red; width: 2px`
    expect(style.background).toBe(value)
    expect(style.color).toBe('red')
    expect(style.width).toBe('2px')
    style.removeProperty('background')
    expect(style.cssText).toBe('color: red; width: 2px;')
  })

  test('long escaped strings keep the next declaration and later updates', () => {
    const root = new runtime.TaroRootElement()
    const enqueue = vi.spyOn(root, 'enqueueUpdate')
    const value = '"' + '\\"'.repeat(4_000_000) + '"'
    root.style.cssText = `--x: ${value}; color: red`
    expect(root.style.getPropertyValue('--x').length).toBe(value.length)
    expect(root.style.getPropertyValue('color')).toBe('red')
    enqueue.mockClear()
    root.style.setProperty('width', '1px')
    expect(enqueue).toHaveBeenCalledTimes(1)
  })

  test('a failed write does not suppress the next update', () => {
    const root = new runtime.TaroRootElement()
    const enqueue = vi.spyOn(root, 'enqueueUpdate')
    vi.spyOn(root.style, 'setProperty').mockImplementationOnce(() => {
      throw new Error('failed write')
    })
    expect(() => { root.style.cssText = 'color: red' }).toThrow('failed write')
    root.style.setProperty('width', '1px')
    expect(enqueue).toHaveBeenCalledWith({ path: 'root.st', value: 'width: 1px;' })
  })

  test.each(['\n', '\r', '\f', '\r\n'])('cssText ends an unclosed quote at the line break %j', lineBreak => {
    const style = new Style(document.createElement('root'))
    style.cssText = `font-family: Bob's${lineBreak}; width: 2px; content: 'x'`
    expect(style.width).toBe('2px')
    expect(style.content).toBe(`'x'`)
  })

  test.each([
    String.raw`image-url(icon, "logo\(1).png")`,
    String.raw`image-\75rl(icon, "logo\(1).png")`
  ])('cssText does not read the end of a longer function name as url(: %s', value => {
    const style = new Style(document.createElement('root'))
    style.cssText = `--icon: ${value}; color: red; font-family: "A"`
    style.removeProperty('--icon')
    expect(style.color).toBe('red')
    expect(style.fontFamily).toBe('"A"')
  })
})
