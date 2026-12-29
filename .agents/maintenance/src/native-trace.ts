import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const shared = 'shared/src/native-apis.ts'
const harmony = 'taro-platform-harmony/src/apis/'
const rn = 'taro-rn/src/lib/'

// Curated anchors. If an implementation moves, lose the classification until it is reviewed.
const samples = {
  harmony: {
    getStorage: ['bridge', [harmony + 'storage/index.ts', 'export function getStorage<'], [harmony + 'storage/index.ts', "from '@ohos.data.distributedKVStore'"]],
    showToast: ['implementation', [harmony + 'ui/interaction/index.ts', 'export function showToast ']],
    requestPayment: ['stub', [harmony + 'payment/index.ts', "temporarilyNotSupport('requestPayment')"]]
  },
  rn: {
    getStorage: ['bridge', [rn + 'getStorage/index.ts', 'export async function getStorage('], [rn + 'getStorage/index.ts', 'AsyncStorage.getItem(']],
    arrayBufferToBase64: ['implementation', [rn + 'arrayBufferToBase64/index.ts', 'export function arrayBufferToBase64(']],
    getStorageSync: ['stub', [rn + 'getStorageSync/index.ts', "from '../unsupportedApi'"], [rn + 'unsupportedApi.ts', "temporarilyNotSupport('getStorageSync'"]]
  }
}

function mini (target) {
  const file = 'taro-platform-' + target + '/src/apis.ts'
  const dispatch = [file, 'processApis(taro, ' + (target === 'weapp' ? 'wx' : 'my') + ',']
  const removed = target === 'weapp' ? 'lanDebug' : 'confirm'
  return {
    getNetworkType: ['forward', dispatch, [shared, "'getNetworkType'"], [shared, 'task = global[key](']],
    [removed]: ['excluded', dispatch, [file, "apis.delete('" + removed + "')"]],
    ...(target === 'weapp'
      ? { getRenderer: ['override', dispatch, [file, 'taro.getRenderer = function']] }
      : { login: ['override', dispatch, [file, '  login: {'], [file, "alias: 'getAuthCode'"], [file, 'apiAlias = apiItem.alias']] })
  }
}

export function nativeTrace ({ apis, targets = ['weapp', 'alipay', 'harmony', 'rn'] }: any) {
  assert.ok(Array.isArray(apis) && apis.length <= 100 && apis.every(api => typeof api === 'string' && /^[\w$]+$/.test(api)))
  const sources = { ...samples, weapp: mini('weapp'), alipay: mini('alipay') }
  const entries = []
  const cache = new Map()
  for (const target of targets) {
    assert.ok(Object.hasOwn(sources, target))
    for (const name of apis) {
      const [kind, ...anchors] = Object.hasOwn(sources[target], name) ? sources[target][name] : ['untraced']
      const locations = anchors.map(([file, anchor]) => {
        if (!cache.has(file)) cache.set(file, readFileSync(new URL('../../../packages/' + file, import.meta.url), 'utf8').split('\n'))
        const line = cache.get(file).findIndex(text => text.includes(anchor))
        return line < 0 ? null : 'packages/' + file + ':' + (line + 1)
      })
      entries.push({ target, name, kind: locations.includes(null) ? 'review' : kind, locations })
    }
  }
  return { runtimeVerified: false, entries }
}

export function deviceEvidence ({ expected, observations }: any) {
  const fields = ['version', 'target', 'baseLibrary', 'build', 'api']
  assert.ok(fields.every(key => typeof expected[key] === 'string' && expected[key].trim()) && Array.isArray(observations))
  const matched = []
  const excluded = []
  for (const [index, item] of observations.entries()) {
    assert.ok(['passed', 'failed'].includes(item.outcome))
    const mismatch = fields.filter(key => item[key] !== expected[key])
    if (mismatch.length) excluded.push({ index, mismatch })
    else matched.push({ index, outcome: item.outcome })
  }
  return {
    expected,
    matched,
    excluded,
    status: !matched.length ? 'unverified'
      : matched.every(item => item.outcome === 'passed') ? 'passed' : 'failed'
  }
}
