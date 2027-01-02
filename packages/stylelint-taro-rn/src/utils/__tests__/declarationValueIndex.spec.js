import postcss from 'postcss'

import { declarationValueIndex } from '../declarationValueIndex.js'

describe('declarationValueIndex', () => {
  it('returns the index after prop and default colon when raws.between is omitted', () => {
    const decl = {
      prop: 'line-height',
      value: '16px',
      raws: {},
    }
    expect(declarationValueIndex(decl)).toBe('line-height:'.length)
  })

  it('accounts for raws.prop.prefix, raws.prop.raw, raws.prop.suffix, raws.between, and raws.value.prefix', () => {
    const decl = {
      prop: 'line-height',
      value: '16px',
      raws: {
        prop: {
          prefix: '/* pre */ ',
          raw: 'LINE-HEIGHT',
          suffix: ' /* suf */',
        },
        between: ' : /* mid */ ',
        value: {
          prefix: '/* val */ ',
        },
      },
    }
    const expected = '/* pre */ LINE-HEIGHT /* suf */ : /* mid */ /* val */ '.length
    expect(declarationValueIndex(decl)).toBe(expected)
  })

  it('computes the exact value offset on a PostCSS-parsed declaration with comments and whitespace', () => {
    const root = postcss.parse('a { line-height /* prop-comment */ : /* val-comment */ 1.5; }')
    let decl
    root.walkDecls(d => {
      decl = d
    })
    const rawDecl = decl.toString()
    const idx = declarationValueIndex(decl)
    expect(rawDecl.slice(idx)).toBe('1.5')
  })
})
