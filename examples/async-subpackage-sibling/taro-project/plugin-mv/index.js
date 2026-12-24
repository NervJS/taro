const fs = require('fs-extra')
const path = require('path')

const ASYNC_PLACEHOLDER_FILES = {
  'index.js': 'Page({})\n',
  'index.json': '{}\n',
  'index.wxml': '<view/>\n',
}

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

function replaceDirSafely (targetDir, populate) {
  const parentDir = path.dirname(targetDir)
  fs.ensureDirSync(parentDir)
  const baseName = path.basename(targetDir)
  const tempDir = fs.mkdtempSync(path.join(parentDir, `.${baseName}.tmp-`))
  const backupDir = path.join(parentDir, `.${baseName}.bak-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  let movedExistingToBackup = false
  let committed = false
  try {
    populate(tempDir)
    if (fs.existsSync(targetDir)) {
      fs.moveSync(targetDir, backupDir, { overwrite: true })
      movedExistingToBackup = true
    }
    fs.moveSync(tempDir, targetDir, { overwrite: true })
    committed = true
  } catch (error) {
    if (movedExistingToBackup && !committed && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
      fs.moveSync(backupDir, targetDir, { overwrite: true })
    }
    fs.removeSync(tempDir)
    throw error
  }
  if (movedExistingToBackup) {
    try {
      fs.removeSync(backupDir)
    } catch (cleanupError) {
      console.warn(`已替换 ${targetDir}，但清理备份目录 ${backupDir} 失败：${cleanupError.message}`)
    }
  }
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

    replaceDirSafely(hostCartPath, (tempDir) => {
      for (const asset of syncAssets) {
        fs.copySync(path.join(syncOutputPath, asset), path.join(tempDir, asset))
      }
    })

    if (hasAsyncEntry) {
      replaceDirSafely(hostCartAsyncPath, (tempDir) => {
        for (const asset of asyncAssets) {
          fs.copySync(path.join(asyncOutputPath, asset), path.join(tempDir, asset))
        }
      })
      console.log('已同步并列分包产物至 miniapp/pages/cart 与 miniapp/pages/cart-async')
    } else {
      replaceDirSafely(hostCartAsyncPath, (tempDir) => {
        for (const [filename, content] of Object.entries(ASYNC_PLACEHOLDER_FILES)) {
          fs.outputFileSync(path.join(tempDir, filename), content)
        }
      })
      if (asyncAssets.length > 0) {
        console.warn('已同步并列分包产物至 miniapp/pages/cart（本轮异步产物缺少 index.js 入口，已写入 miniapp/pages/cart-async 占位页以匹配宿主 app.json）')
      } else {
        console.log('已同步并列分包产物至 miniapp/pages/cart（本轮无异步产物，已写入 miniapp/pages/cart-async 占位页以匹配宿主 app.json）')
      }
    }
  })
}
