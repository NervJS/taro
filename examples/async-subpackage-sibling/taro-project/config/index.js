const path = require('path')

const config = {
  projectName: 'async-subpackage-sibling',
  date: '2026-12-08',
  designWidth: 750,
  deviceRatio: {
    640: 2.34 / 2,
    750: 1,
    828: 1.81 / 2,
  },
  sourceRoot: 'src',
  // 将整个同步产物输出到 dist/cart，配合 asyncSubPackages[].root: '../cart-async'
  // 直接产出 dist/cart 与 dist/cart-async 两个并列分包目录。
  outputRoot: 'dist/cart',
  plugins: [path.resolve(__dirname, '../plugin-mv/index.js')],
  framework: 'react',
  compiler: {
    type: 'webpack5',
    prebundle: {
      enable: false,
    },
  },
  mini: {
    enableSourceMap: false,
    postcss: {
      pxtransform: {
        enable: true,
        config: {},
      },
      url: {
        enable: true,
        config: {
          limit: false,
        },
      },
      cssModules: {
        enable: false,
        config: {
          namingPattern: 'module',
          generateScopedName: '[name]__[local]___[hash:base64:5]',
        },
      },
    },
  },
}

module.exports = function (merge) {
  if (process.env.NODE_ENV === 'development') {
    return merge({}, config, require('./dev'))
  }
  return merge({}, config, require('./prod'))
}
