import { defineConfig } from 'vitest/config'

// https://cn.vitest.dev/guide/
export default defineConfig({
  test: {
    include: ['tests/**/*.spec.ts?(x)', 'src/__tests__/raf-webpack.spec.ts'],
    coverage: {
      provider: 'istanbul',
      include: ['src/**/*.ts'],
    }
  }
})
