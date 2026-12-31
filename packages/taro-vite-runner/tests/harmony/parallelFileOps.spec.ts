import { rollup } from 'rollup'
import { expect, test } from 'vitest'

import { getMaxParallelFileOps } from '../../src/harmony/parallelFileOps'

test('raises the configured file operation limit', () => {
  expect(getMaxParallelFileOps()).toBe(1000)
  expect(getMaxParallelFileOps(20)).toBe(1000)
  expect(getMaxParallelFileOps(1200)).toBe(1200)
})

test('preserves unlimited file operations', () => {
  expect(getMaxParallelFileOps(0)).toBe(0)
})

test('supports nested load hooks for large page graphs', async () => {
  const pageCount = 30
  const bundle = await rollup({
    input: 'entry',
    maxParallelFileOps: getMaxParallelFileOps(20),
    plugins: [
      {
        name: 'nested-load-repro',
        resolveId (source) {
          return source
        },
        async load (id) {
          if (id === 'entry') {
            await Promise.all(
              Array.from({ length: pageCount }, (_, index) =>
                this.load({ id: `page-${index}` })
              )
            )
            return 'export default 1'
          }

          if (/^page-\d+$/.test(id)) {
            await this.load({ id: `${id}-dependency` })
            return 'export default 1'
          }

          if (id.endsWith('-dependency')) {
            return 'export default 1'
          }
        },
      },
    ],
  })

  try {
    await expect(bundle.generate({ format: 'es' })).resolves.toBeDefined()
  } finally {
    await bundle.close()
  }
})
