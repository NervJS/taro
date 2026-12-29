import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const mini = ['weapp', 'alipay', 'swan', 'tt', 'qq', 'jd', 'ascf']
const targets = [
  {
    target: 'h5',
    outputs: ['dist/runtime/index.js', 'dist/runtime/apis/index.js'],
    dependencies: ['@tarojs/taro-h5', 'babel-plugin-transform-taroapi']
  },
  ...mini.map(target => ({
    target,
    outputs: ['dist/runtime.js'],
    dependencies: ['@tarojs/shared', target === 'qq' ? '@tarojs/plugin-platform-weapp' : '@tarojs/service']
  })),
  {
    target: 'rn',
    owner: 'taro-rn-runner',
    outputs: ['templates/index.js', 'templates/metro.config.js'],
    dependencies: ['@tarojs/rn-supporter', '@tarojs/rn-supporter/entry-file.js', '@tarojs/rn-transformer',
      '@tarojs/rn-style-transformer', 'react', 'react-native']
  },
  {
    target: 'harmony',
    outputs: ['dist/apis/index.ts', 'dist/runtime.js'],
    dependencies: ['@tarojs/service', '@tarojs/runner-utils']
  },
  {
    target: 'harmony-cpp',
    outputs: [],
    dependencies: ['@tarojs/plugin-platform-harmony-ets/dist', '@tarojs/vite-runner/dist/utils/compiler/harmony',
      '@tarojs/parse-css-to-stylesheet']
  },
  {
    target: 'harmony-hybrid',
    outputs: ['dist/runtime/index.js'],
    dependencies: ['@tarojs/plugin-platform-h5', '@tarojs/taro-h5']
  }
]

function status (path: string, allowEmpty = false) {
  const file = statSync(path, { throwIfNoEntry: false })
  if (!file?.isFile()) return 'missing'
  return file.size || allowEmpty ? 'present' : 'empty'
}

// Inspect only workspace files and static dependency specifiers. Resolution
// from the owner mirrors its search path without loading the target module.
export function platformReport (cwd = root) {
  const profiles = targets.map(({ target, owner = 'taro-platform-' + target, outputs, dependencies }) => {
    const directory = 'packages/' + owner
    const base = join(cwd, directory)
    const files = ['index.js', 'dist/index.js', ...outputs]
    const entries = files.map(path => ({ path, status: status(join(base, path)) }))
    const require = createRequire(join(base, 'dist/index.js'))
    const modules = dependencies.map(name => {
      try {
        // Metro identifies this tracked zero-byte marker by path in taroResolver.ts.
        return { name, status: status(require.resolve(name), name === '@tarojs/rn-supporter/entry-file.js') }
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) ||
          (error.code !== 'MODULE_NOT_FOUND' && error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED')) throw error
        return { name, status: 'unresolved' }
      }
    })
    const gaps = [...entries, ...modules].filter(item => item.status !== 'present').length
    return { target, directory, gaps, entries, modules }
  })
  return {
    checked: profiles.length,
    withGaps: profiles.filter(profile => profile.gaps).length,
    buildVerified: false,
    hostVerified: false,
    profiles
  }
}
