import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

// https://cn.vitest.dev/guide/
export default defineConfig({
  resolve: {
    alias: {
      '@tarojs/runtime': resolve(__dirname, 'src/index.ts'),
      '@tarojs/shared': resolve(__dirname, '../shared/src/index.ts')
    }
  },
  define: {
    ENABLE_INNER_HTML: true,
    ENABLE_ADJACENT_HTML: true,
    ENABLE_SIZE_APIS: true,
    ENABLE_TEMPLATE_CONTENT: true,
    ENABLE_MUTATION_OBSERVER: true,
    ENABLE_CLONE_NODE: true,
    ENABLE_CONTAINS: true,
  },
  test: {
    include: ['tests/**/*.spec.ts?(x)'],
    coverage: {
      provider: 'istanbul',
      include: ['src/**/*.ts'],
    },
    setupFiles: [resolve(__dirname, './tests/setup.ts')]
  }
})
