const fs = require('fs-extra')
const path = require('path')

function toPosix (filePath) {
  return filePath.replace(/\\/g, '/')
}

function getEmittedAssetNames (stats) {
  const compilation = stats && stats.compilation
  if (!compilation) return []
  if (typeof compilation.getAssets === 'function') {
    return compilation.getAssets().map((asset) => asset.name)
  }
  return Object.keys(compilation.assets || {})
}

module.exports = (ctx) => {
  ctx.onBuildFinish(({ error, stats } = {}) => {
    const { platform, newBlended } = ctx.runOpts.options || {}
    if (platform !== 'weapp' || !newBlended) return
    if (error || !stats || stats.hasErrors()) return

    const syncOutputPath = ctx.paths.outputPath
    const asyncOutputPath = path.resolve(syncOutputPath, '../cart-async')
    const hostCartPath = path.resolve(__dirname, '../../miniapp/pages/cart')
    const hostCartAsyncPath = path.resolve(__dirname, '../../miniapp/pages/cart-async')

    const asyncPrefix = `${path.posix.relative(toPosix(syncOutputPath), toPosix(asyncOutputPath))}/`
    const syncAssets = []
    const asyncAssets = []
    for (const rawName of getEmittedAssetNames(stats)) {
      const normalized = path.posix.normalize(toPosix(rawName))
      const filename = path.posix.basename(normalized)
      if (filename.endsWith('.map')) continue
      if (normalized.startsWith(asyncPrefix)) {
        asyncAssets.push(normalized.slice(asyncPrefix.length))
        continue
      }
      if (normalized.startsWith('../')) continue
      if (normalized === 'app.json' || filename === 'project.config.json' || filename === 'project.private.config.json') {
        continue
      }
      syncAssets.push(normalized)
    }

    const hasCartEntry = ['.js', '.json', '.wxml'].every((ext) =>
      syncAssets.includes(`pages/cart/index${ext}`)
    )
    if (!hasCartEntry) return

    const hasAsyncEntry = asyncAssets.includes('index.js')
    const missingSync = syncAssets.filter((asset) => !fs.existsSync(path.join(syncOutputPath, asset)))
    const missingAsync = hasAsyncEntry
      ? asyncAssets.filter((asset) => !fs.existsSync(path.join(asyncOutputPath, asset)))
      : []
    if (missingSync.length > 0 || missingAsync.length > 0) {
      console.warn(`本轮产物文件缺失（sync: ${missingSync.join(', ') || '无'}；async: ${missingAsync.join(', ') || '无'}），已跳过同步`)
      return
    }

    fs.removeSync(hostCartPath)
    for (const asset of syncAssets) {
      fs.copySync(path.join(syncOutputPath, asset), path.join(hostCartPath, asset))
    }

    fs.removeSync(hostCartAsyncPath)
    if (hasAsyncEntry) {
      for (const asset of asyncAssets) {
        fs.copySync(path.join(asyncOutputPath, asset), path.join(hostCartAsyncPath, asset))
      }
      console.log('已同步并列分包产物至 miniapp/pages/cart 与 miniapp/pages/cart-async')
    } else {
      console.log('已同步并列分包产物至 miniapp/pages/cart（本轮无异步产物，已清理 miniapp/pages/cart-async）')
    }
  })
}
