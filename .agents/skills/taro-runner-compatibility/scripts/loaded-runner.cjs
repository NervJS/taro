// Observe the isolated CLI process without importing any runner.
const { writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const app = createRequire(resolve('package.json'))
process.once('exit', code => {
  if (code || !require('node:worker_threads').isMainThread || process.argv[1] !== process.env.TARO_OBSERVED_CLI) return
  const loaded = []
  for (const name of ['@tarojs/webpack5-runner', '@tarojs/vite-runner', '@tarojs/rspack-runner']) {
    try {
      if (require.cache[app.resolve(name)]?.loaded) loaded.push(name)
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error
    }
  }
  writeFileSync('.loaded-runners.json', JSON.stringify(loaded), { flag: 'wx' })
})
