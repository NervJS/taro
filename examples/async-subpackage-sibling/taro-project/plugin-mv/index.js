const fs = require('fs-extra')
const path = require('path')

module.exports = (ctx) => {
  ctx.onBuildFinish(({ error, stats } = {}) => {
    const { platform, newBlended } = ctx.runOpts.options || {}
    if (platform !== 'weapp' || !newBlended) return
    if (error || !stats || stats.hasErrors()) return

    const syncOutputPath = ctx.paths.outputPath
    const asyncOutputPath = path.resolve(syncOutputPath, '../cart-async')
    const hostCartPath = path.resolve(__dirname, '../../miniapp/pages/cart')
    const hostCartAsyncPath = path.resolve(__dirname, '../../miniapp/pages/cart-async')

    const hasCartEntry = ['.js', '.json', '.wxml'].every((ext) =>
      fs.existsSync(path.join(syncOutputPath, `pages/cart/index${ext}`))
    )
    const hasAsyncEntry = fs.existsSync(path.join(asyncOutputPath, 'index.js'))
    if (!hasCartEntry || !hasAsyncEntry) return

    fs.removeSync(hostCartPath)
    fs.copySync(syncOutputPath, hostCartPath, {
      filter: (source) => {
        const relative = path.relative(syncOutputPath, source)
        const filename = path.basename(source)
        return relative !== 'app.json' &&
          filename !== 'project.config.json' &&
          filename !== 'project.private.config.json' &&
          !filename.endsWith('.map')
      },
    })

    fs.removeSync(hostCartAsyncPath)
    fs.copySync(asyncOutputPath, hostCartAsyncPath, {
      filter: (source) => !path.basename(source).endsWith('.map'),
    })

    console.log('已同步并列分包产物至 miniapp/pages/cart 与 miniapp/pages/cart-async')
  })
}
