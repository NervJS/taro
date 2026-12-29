import { describe, expect, test } from 'vitest'

import * as runtime from '../src/index'

describe('Class', () => {
  const document = runtime.document

  global.document = runtime.document
  global.window = runtime.window
  // global.navigator = runtime.navigator

  describe('attribute', () => {
    test('setAttribute: class', () => {
      const div = document.createElement('div')
      div.className = 'test'
      expect(div.className).toBe('test')
      div.className = 'test1 test2'
      expect(div.className).toBe('test1 test2')
    })

    test('removeAttribute: class', () => {
      const div = document.createElement('div')
      div.className = 'test'
      div.removeAttribute('class')
      expect(div.className).toBe('')
    })
  })

  describe('getElementsByClassName', () => {
    test.each(['shared', '\u00A0', '\u3000'])('matches descendants only for %j', (token) => {
      const parent = document.createElement('div')
      const child = document.createElement('div')
      const sibling = document.createElement('div')
      parent.className = token
      child.className = token
      sibling.className = 'other'
      parent.appendChild(child)
      parent.appendChild(sibling)

      const matches = parent.getElementsByClassName(token)
      expect(matches).toHaveLength(1)
      expect(matches[0]).toBe(child)

      child.className = 'other'
      expect(parent.getElementsByClassName(token)).toHaveLength(0)
    })

    test('matches all ASCII-delimited tokens without splitting non-ASCII whitespace', () => {
      const parent = document.createElement('div')
      const child = document.createElement('div')
      const sibling = document.createElement('div')
      child.className = 'foo\u00A0bar \u3000'
      sibling.className = 'foo bar'
      parent.appendChild(child)
      parent.appendChild(sibling)

      const matches = parent.getElementsByClassName(' \tfoo\u00A0bar\r\n\f\u3000 ')
      expect(matches).toHaveLength(1)
      expect(matches[0]).toBe(child)
      expect(parent.getElementsByClassName('foo')).toEqual([sibling])
      expect(parent.getElementsByClassName('')).toHaveLength(0)
      expect(parent.getElementsByClassName(' \t\n\f\r ')).toHaveLength(0)
    })
  })

  describe('classList', () => {
    test('get value', () => {
      const div = document.createElement('div')
      expect(div.classList.value).toBe('')
      div.classList.add('test1')
      expect(div.classList.value).toBe('test1')
      div.classList.add('test2')
      expect(div.classList.value).toBe('test1 test2')
    })

    test('get init value', () => {
      const div = document.createElement('div')
      div.className = 'test1 test2'
      expect(div.classList.value).toBe('test1 test2')
    })

    test('empty and whitespace-only classes have no tokens', () => {
      const div = document.createElement('div')
      expect(div.classList.length).toBe(0)
      div.className = ' \t\n\f\r '
      expect(div.classList.length).toBe(0)
    })

    test('preserve non-ASCII whitespace in class tokens', () => {
      const div = document.createElement('div')
      div.className = '\u00A0'
      expect(div.classList.length).toBe(1)
      expect(div.classList.value).toBe('\u00A0')

      div.className = ' \t中文\u00A0class\r\n\f\u3000 '
      expect(div.classList.length).toBe(2)
      expect(div.classList.value).toBe('中文\u00A0class \u3000')
    })

    test.each(['\u00A0', '\u3000', 'foo\u00A0bar'])('accepts non-ASCII whitespace during mutation: %j', (token) => {
      const div = document.createElement('div')
      div.classList.add(token)
      expect(div.classList.contains(token)).toBe(true)
      expect(div.className).toBe(token)
      div.classList.toggle(token)
      expect(div.classList.contains(token)).toBe(false)
      div.classList.toggle(token)
      expect(div.classList.contains(token)).toBe(true)
      div.classList.replace(token, 'other')
      expect(div.className).toBe('other')
      div.classList.replace('other', token)
      expect(div.className).toBe(token)
      div.classList.remove(token)
      expect(div.className).toBe('')
    })

    test('get length', () => {
      const div = document.createElement('div')
      div.classList.add('test1')
      expect(div.classList.length).toBe(1)
      div.classList.add('test2')
      expect(div.classList.length).toBe(2)
    })

    test('trigger add function', () => {
      const div = document.createElement('div')
      div.classList.add('test1')
      expect(div.className).toBe('test1')
      div.classList.add('test1')
      expect(div.className).toBe('test1')
      div.classList.add('test2')
      expect(div.className).toBe('test1 test2')
    })

    test('trigger remove function', () => {
      const div = document.createElement('div')
      div.classList.add('test1')
      div.classList.add('test2')
      div.classList.remove('test2')
      expect(div.className).toBe('test1')
      div.classList.remove('test3')
      expect(div.className).toBe('test1')
      div.classList.remove('test1')
      expect(div.className).toBe('')
    })

    describe.each(['add', 'remove'] as const)('%s without tokens', (method) => {
      test.each(['', 'kept', 'kept undefined'])('preserves the class list %j', (className) => {
        const div = document.createElement('div')
        div.className = className
        const classList = div.classList
        const length = classList.length
        const tokens: string[] = []

        classList[method](...tokens)

        expect(div.className).toBe(className)
        expect(classList.value).toBe(className)
        expect(classList.length).toBe(length)

        classList[method]()

        expect(div.className).toBe(className)
        expect(classList.value).toBe(className)
        expect(classList.length).toBe(length)
      })
    })

    test('trigger toggle function', () => {
      const div = document.createElement('div')
      div.classList.toggle('test')
      expect(div.className).toBe('test')
      div.classList.toggle('test')
      expect(div.className).toBe('')
    })

    test('trigger replace function', () => {
      const div = document.createElement('div')
      div.classList.add('test1')
      div.classList.add('test2')
      div.classList.replace('test1', 'test3')
      expect(div.className).toBe('test3 test2')
      div.classList.replace('test4', 'test5')
      expect(div.className).toBe('test3 test2')
    })

    test('replace with an existing class', () => {
      const div = document.createElement('div')
      div.className = 'test1 test2 test3'
      div.classList.replace('test1', 'test3')
      expect(div.className).toBe('test3 test2')
      div.classList.replace('test2', 'test3')
      expect(div.className).toBe('test3')
      div.classList.remove('test3')
      expect(div.className).toBe('')
    })

    test('replace a token with itself keeps the list unchanged', () => {
      const div = document.createElement('div')
      div.className = 'x a x'
      div.classList.replace('x', 'x')
      expect(div.className).toBe('x a x')
    })

    test('replace a token with itself still writes the class attribute', () => {
      const div = document.createElement('div')
      div.className = '  x   a  '
      div.classList.replace('x', 'x')
      expect(div.className).toBe('x a')
    })

    test('trigger contains function', () => {
      const div = document.createElement('div')
      div.classList.add('test1')
      div.classList.add('test2')
      expect(div.classList.contains('test1')).toBe(true)
      expect(div.classList.contains('test3')).toBe(false)
    })

    test('trigger toString function', () => {
      const div = document.createElement('div')
      div.classList.add('test1')
      div.classList.add('test2')
      expect(div.classList.toString()).toBe('test1 test2')
    })
  })
})
