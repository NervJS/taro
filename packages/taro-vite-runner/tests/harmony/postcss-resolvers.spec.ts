import path from 'node:path'

import { describe, expect, test } from 'vitest'

import { sass, scss } from '../../src/harmony/postcss/resolvers'

const root = path.resolve(__dirname, '../..')
const noopResolvers = {
  css: async () => undefined,
  sass: async () => undefined,
  less: async () => undefined,
}

describe('harmony postcss sass/scss resolvers', () => {
  test('compiles scss with additionalData and legacy custom importer', async () => {
    const result = await scss(
      '@import "virtual:tokens";\n.box { color: $primary; .inner { font-size: $size; } }',
      root,
      {
        filename: path.join(root, 'src/index.scss'),
        alias: [],
        enableSourcemap: false,
        additionalData: '$size: 16px;\n',
        importer: (url, _prev, done) => {
          if (url === 'virtual:tokens') {
            done({ contents: '$primary: #ff0000;' })
            return
          }
          done(null)
        },
      },
      noopResolvers,
    )

    expect(result.error).toBeUndefined()
    expect(result.code).toContain('.box')
    expect(result.code).toContain('color: #ff0000')
    expect(result.code).toContain('font-size: 16px')
  })

  test('compiles indented sass syntax', async () => {
    const result = await sass(
      '$color: #00ff00\n.card\n  color: $color\n',
      root,
      {
        filename: path.join(root, 'src/index.sass'),
        alias: [],
        enableSourcemap: false,
      },
      noopResolvers,
    )

    expect(result.error).toBeUndefined()
    expect(result.code).toContain('.card')
    expect(result.code).toContain('color: #00ff00')
  })

  test('returns normalized sass error on invalid syntax', async () => {
    const result = await scss(
      '.broken { color: $undefinedVar; }',
      root,
      {
        filename: path.join(root, 'src/broken.scss'),
        alias: [],
        enableSourcemap: false,
      },
      noopResolvers,
    )

    expect(result.code).toBe('')
    expect(result.error).toBeDefined()
    expect(result.error?.message).toMatch(/^\[sass\]/)
  })
})
