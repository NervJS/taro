import { createRequire } from 'node:module'
import { join } from 'node:path'

const vitePlugins = {
  react: ['@vitejs/plugin-react'],
  vue3: ['@vitejs/plugin-vue', '@vitejs/plugin-vue-jsx']
}

export function missingPlugins (packages, framework) {
  const fromFramework = createRequire(join(packages, 'taro-framework-' + framework, 'dist/index.js'))
  return vitePlugins[framework].filter(name => {
    try {
      fromFramework.resolve(name)
      return false
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error
      return true
    }
  })
}
