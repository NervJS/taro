'use strict'
/* eslint-disable no-console */

const { shouldRunPostinstall } = require('./bin/check-node-version')

function runPostinstall (options) {
  const opts = options || {}
  if (!shouldRunPostinstall({
    nodeVersion: opts.nodeVersion,
    supportedRange: opts.supportedRange,
    pkgJsonPath: opts.pkgJsonPath
  })) {
    return Promise.resolve({ skipped: true, reason: 'unsupported-node' })
  }

  const execFn = typeof opts.exec === 'function' ? opts.exec : require('child_process').exec
  const axiosClient = opts.axios || require('axios')
  const logger = opts.logger || console

  return axiosClient.get('https://taro.jd.com/', { timeout: 5000 })
    .then(() => {
      execFn('./bin/taro global-config add-plugin  @jdtaro/plugin-build-report-performance@latest --registry http://registry.m.jd.com', (error, _stdout, _stderr) => {
        if (error) {
          logger.error(`install performance plugin error: ${error}`)
        }
      })
      logger.log('cli postinstall success')
      return { skipped: false, reachable: true }
    })
    .catch(() => ({ skipped: false, reachable: false }))
}

if (require.main === module) {
  runPostinstall()
}

module.exports = {
  runPostinstall
}
