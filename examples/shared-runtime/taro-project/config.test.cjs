const test = require('node:test')
const assert = require('node:assert/strict')

function loadMiniConfig (configPath) {
  const merge = (...objects) => objects.reduce((result, object) => ({
    ...result,
    ...object,
    mini: { ...result.mini, ...object.mini },
  }), {})
  const config = require(configPath)(merge)
  return config.mini
}

test('shared-runtime business packages use distinct chunkLoadingGlobal values', () => {
  const pages = loadMiniConfig('./config/index.js')
  const native = loadMiniConfig('../native-comp-project/config/index.js')

  assert.equal(pages.output.chunkLoadingGlobal, 'webpackJsonpSharedPages')
  assert.equal(native.output.chunkLoadingGlobal, 'webpackJsonpSharedNativeComp')
  assert.notEqual(pages.output.chunkLoadingGlobal, native.output.chunkLoadingGlobal)
})
