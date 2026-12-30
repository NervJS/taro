import '../src/dom-external/inner-html/html'

import { describe, expect, test } from 'vitest'

import { parser } from '../src/dom-external/inner-html/parser'
import { Scanner } from '../src/dom-external/inner-html/scanner'
import * as runtime from '../src/index'
import { options } from '../src/options'
import { isElement } from '../src/utils'

const document = runtime.document

// 测试还没写完，先跳过
describe.skip('html', () => {
  test('tt', () => {
    const s = '<h1 style="color:red" class="fork">This is a Heading</h1>'
    parser(s, document)
  })
})

describe('html with <style>', () => {
  test('tag selector', () => {
    const html = `
      <style>
        span {
          color: red;
          font-size: 10;
        }
      </style>
      <div class="parent">
        <span></span>
        <span></span>
      </div>
    `
    const res = parser(html, document)
    const el0 = res[0].children[0]
    const el1 = res[0].children[0]
    expect(el0.style.cssText).toBe('color: red; font-size: 10;')
    expect(el1.style.cssText).toBe('color: red; font-size: 10;')
  })

  test('id selector', () => {
    const html = `
      <style>
        #foo {
          color: red;
          font-size: 10;
          transition: color ease-in 300ms;
          border: 1px solid red;
        }
      </style>
      <div class="parent">
        <div></div>
        <div id="foo"></div>
      </div>
    `
    const res = parser(html, document)
    const el = res[0].children[1]
    expect(el.style.cssText).toBe('color: red; font-size: 10; transition: color ease-in 300ms; border: 1px solid red;')
  })

  test('class selector', () => {
    const html = `
      <style>
        .parent {
          background: red
        }
        .item {
          font-weight: bold;
        }
        .child-1 {
          color: red;
          font-size: 10;
        }
        .item.child-2 {
          margin: 10px;
        }
      </style>
      <div class="parent" style="border: 1px;padding: 10px;">
        <div class="item child-1"></div>
        <div class="item child-2"></div>
      </div>
    `
    const res = parser(html, document)
    const el0 = res[0]
    const el1 = res[0].children[0]
    const el2 = res[0].children[1]
    expect(el0.style.cssText).toBe('background: red; border: 1px; padding: 10px;')
    expect(el1.style.cssText).toBe('font-weight: bold; color: red; font-size: 10;')
    expect(el2.style.cssText).toBe('font-weight: bold; margin: 10px;')
  })

  test('attributes selector', () => {
    const html = `
      <style>
        [name="title"]   {
          color: red;
        }
        [name="body"][content='hello-world'] {
          font-size: 10;
        }
      </style>
      <div>
        <div name="title"></div>
        <div name="body" content="hello-world"></div>
      </div>
    `
    const res = parser(html, document)
    const el0 = res[0].children[0]
    const el1 = res[0].children[1]
    expect(el0.style.cssText).toBe('color: red;')
    expect(el1.style.cssText).toBe('font-size: 10;')
  })

  test('attributes selector with space', () => {
    const html = `
      <style>
        [    name = "title"]   {
          color: red;
        }
        [name = "body"][content = 'hello-world'] {
          font-size: 10;
        }
      </style>
      <div>
        <div name="title"></div>
        <div name="body" content="hello-world"></div>
      </div>
    `
    const res = parser(html, document)
    const el0 = res[0].children[0]
    const el1 = res[0].children[1]
    expect(el0.style.cssText).toBe('color: red;')
    expect(el1.style.cssText).toBe('font-size: 10;')
  })

  test('combination', () => {
    const html = `
      <style>
        div[name="top"].wrapper#foo.title.fixed[size="large"] {
          background: red
        }
      </style>
      <div id="foo" class="wrapper title fixed" name="top" size="large"></div>
    `
    const res = parser(html, document)
    const el0 = res[0]
    expect(el0.style.cssText).toBe('background: red;')
  })

  test('selector list', () => {
    const html = `
      <style>
        .item.child-1, #foo {
          color: red;
        }
      </style>
      <div class="parent">
        <div class="item child-1"></div>
        <div class="item child-2"></div>
        <div id="foo"></div>
      </div>
    `
    const res = parser(html, document)
    const el0 = res[0].children[0]
    const el1 = res[0].children[2]
    expect(el0.style.cssText).toBe('color: red;')
    expect(el1.style.cssText).toBe('color: red;')
  })

  test('descendant combinator', () => {
    const html = `
      <style>
        div.parent span.item {
          background: red
        }
        .parent .inner[name='title'] {
          color: blue;
        }
        .ul .li {
          width: 100%;
        }
      </style>
      <div class="parent" id="body">
        <span class="item child-1"></span>
        <div class="item child-2">
          <div name='title' class='inner'></div>
        </div>
        <div class='ul'>
          <div class="li"></div>
          <div class="li"></div>
        </div>
      </div>
      <div>
        <div name='title' class='inner'></div>
        <div class="li"></div>
      </div>
    `
    const res = parser(html, document).filter(isElement)
    const el0 = res[0].children[0]
    const el1 = res[0].children[1]
    const el2 = res[0].children[1].children[0]
    const el3 = res[1].children[0]
    const el4 = res[0].children[2].children[0]
    const el5 = res[0].children[2].children[1]
    const el6 = res[1].children[1]
    expect(el0.style.cssText).toBe('background: red;')
    expect(el1.style.cssText).toBe('')
    expect(el2.style.cssText).toBe('color: blue;')
    expect(el3.style.cssText).toBe('')
    expect(el4.style.cssText).toBe('width: 100%;')
    expect(el5.style.cssText).toBe('width: 100%;')
    expect(el6.style.cssText).toBe('')
  })

  test('child combinator', () => {
    const html = `
      <style>
        .ul>.li {
          width: 100%;
        }
        .inner .ul  >   .li {
          color: red;
        }
      </style>
      <div class='ul'>
        <div class="li"></div>
        <div class='inner'>
          <div class="li">
            <div class='ul'>
              <div class="li"></div>
            </div>
          </div>
        </div>
        <div>
          <div class="ul li">
            <div class='li'></div>
          </div>
        </div>
      </div>
    `
    const res = parser(html, document).filter(isElement)
    const el1 = res[0].children[0]
    const el2 = res[0].children[1].children[0]
    const el3 = res[0].children[1].children[0].children[0].children[0]
    const el4 = res[0].children[2].children[0].children[0]
    expect(el1.style.cssText).toBe('width: 100%;')
    expect(el2.style.cssText).toBe('')
    expect(el3.style.cssText).toBe('width: 100%; color: red;')
    expect(el4.style.cssText).toBe('width: 100%;')
  })

  test('adjacent sibling combinator', () => {
    const html = `
      <style>
        .first+.li.second #inner {
          width: 100%;
        }
        .first + .third {
          color: red;
        }
        .second + .third {
          color: blue;
        }
      </style>
      <div class='ul'>
        <div class="li first"></div>
        <div class='li second'>
          <div id='inner'></div>
        </div>
        <div class='li third'></div>
      </div>
    `
    const res = parser(html, document).filter(isElement)
    const el1 = res[0].children[0]
    const el2 = res[0].children[1]
    const el3 = res[0].children[1].children[0]
    const el4 = res[0].children[2]
    expect(el1.style.cssText).toBe('')
    expect(el2.style.cssText).toBe('')
    expect(el3.style.cssText).toBe('width: 100%;')
    expect(el4.style.cssText).toBe('color: blue;')
  })

  test('general sibling combinator', () => {
    const html = `
      <style>
        .third ~ .second {
          font-size: 10px;
        }
        .first ~ .third {
          color: red;
        }
        .first~.li.third #inner {
          width: 100%;
        }
      </style>
      <div class='ul'>
        <div class="li first"></div>
        <div class='li second'></div>
        <div class='li third'>
          <div id='inner'></div>
        </div>
      </div>
    `
    const res = parser(html, document).filter(isElement)
    const el1 = res[0].children[0]
    const el2 = res[0].children[1]
    const el3 = res[0].children[2]
    const el4 = res[0].children[2].children[0]
    expect(el1.style.cssText).toBe('')
    expect(el2.style.cssText).toBe('')
    expect(el3.style.cssText).toBe('color: red;')
    expect(el4.style.cssText).toBe('width: 100%;')
  })

  test('enter', () => {
    const html = `
      <style>
        span {
          color: red;
          font-size: 10;
        }
      </style>
      <div class="parent">
        <span>测试换行\nxxxx</span>
        <span>测试换行 xxxx</span>
      </div>
    `
    const res = parser(html, document)
    const el0 = res[0].children[0]
    const el1 = res[0].children[1]
    expect(el0.style.cssText).toBe('color: red; font-size: 10;')
    expect(el0.childNodes[0]._value).toBe('测试换行\nxxxx')
    expect(el1.style.cssText).toBe('color: red; font-size: 10;')
    expect(el1.childNodes[0]._value).toBe('测试换行 xxxx')
  })
})

describe('unquoted attribute value', () => {
  test.each([
    ['<a href=/detail/1>Go</a>', '/detail/1'],
    ['<a href = /detail/1 >Go</a>', '/detail/1'],
    ['<a href=https://taro.zone/docs/?a=1>Go</a>', 'https://taro.zone/docs/?a=1'],
  ])('should keep slashes in %s', (html, href) => {
    const res = parser(html + '<p>next</p>', document)
    expect(res).toHaveLength(2)
    expect(res[0].getAttribute('href')).toBe(href)
    expect(res[0].textContent).toBe('Go')
    expect(res[1].textContent).toBe('next')
  })

  test.each(['class', 'style'])('should read a bare %s as empty', (name) => {
    const res = parser(`<a href=/detail/1 ${name}>Go</a><p>next</p>`, document)
    expect(res).toHaveLength(2)
    expect(res[0].getAttribute('href')).toBe('/detail/1')
    expect(res[0].textContent).toBe('Go')
    expect(res[1].textContent).toBe('next')
    expect(res[0].className).toBe('h5-a')
    expect(res[0].style.cssText).toBe('')
  })

  test('should keep only the tag class for class=""', () => {
    const [el] = parser('<a class="">Go</a>', document)
    expect(el.className).toBe('h5-a')
  })

  test('should keep an empty class attribute with renderHTMLTag', () => {
    options.html.renderHTMLTag = true
    const [empty, link] = parser('<a class=""></a><a class=link></a>', document)
    options.html.renderHTMLTag = false
    expect(empty.hasAttribute('class')).toBe(true)
    expect(empty.className).toBe('')
    expect(link.className).toBe('link')
  })

  test('should append a class to the tag class', () => {
    const [el] = parser('<a class=link>Go</a>', document)
    expect(el.className).toBe('h5-a link')
  })

  test('should keep attributes after a value with slashes', () => {
    const [el] = parser('<div data-url=/a/b title=foo>text</div>', document)
    expect(el.getAttribute('data-url')).toBe('/a/b')
    expect(el.getAttribute('title')).toBe('foo')
    expect(el.textContent).toBe('text')
  })

  test.each([
    ['<img src=/a/b.png/>', '/a/b.png'],
    ['<view src=/a/b.png/>', '/a/b.png'],
    ['<img src="/a/b.png"/>', '/a/b.png'],
    ['<img src=/a/b.png />', '/a/b.png'],
  ])('should still self-close %s', (html, src) => {
    const res = parser('<div>' + html + 'text</div>', document)
    const [el, text] = res[0].childNodes
    expect(el.getAttribute('src')).toBe(src)
    expect(text.textContent).toBe('text')
  })
})

describe('html with tag should be skipped', () => {
  test('scanSkipTag should skip script', () => {
    const s = '<script type="text/javascript"> </script><div></div>'
    const tokens = new Scanner(s).scan()
    expect(tokens[1].content).toBe('script')
  })

  test('html should be rendered successfully', () => {
    const s = '<script type="text/javascript"> </script><div>hello world</div>'
    const res = parser(s, document)
    expect(res[0].props.class).toBe('h5-script')
    expect(res[1].childNodes[0]._value).toBe('hello world')
  })
})

describe('sort style', () => {
  test('cssText should be sort', () => {
    const html = `
      <style>
        #id {
          color: blue;
        }
        .class {
          font-size: 12px;
        }
        div {
          color: red;
          font-size: 14px;
        }
      </style>
      <div id="id" class="class"></div>
    `
    const res = parser(html, document)
    const node = res[0]

    expect(node.style.cssText).toBe('color: blue; font-size: 12px;')
  })

  describe('html with transformText', () => {
    test('transformText function works', () => {
      options.html.transformText = (taroText: any) => {
        taroText._value = 'c'
        return taroText
      }
      const html = '<span>a</span>'
      const res = parser(html, document)
      const node = res[0]
      expect(node.childNodes[0]._value).toBe('c')
    })
  })
})
