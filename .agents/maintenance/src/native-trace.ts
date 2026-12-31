import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const shared = 'shared/src/native-apis.ts'
const harmony = 'taro-platform-harmony/src/apis/'
const rn = 'taro-rn/src/lib/'

type Anchor = [file: string, text: string]
type Kind = 'bridge' | 'implementation' | 'stub' | 'forward' | 'excluded' | 'override'
type Samples = Record<string, [kind: Kind, first: Anchor, ...rest: Anchor[]]>
type Trace = { target: string, name: string, kind: Kind | 'review' | 'untraced', locations: (string | null)[] }

// Curated anchors. If an implementation moves, lose the classification until it is reviewed.
const samples: Record<'harmony' | 'rn', Samples> = {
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

function mini (target: 'weapp' | 'alipay'): Samples {
  const file = 'taro-platform-' + target + '/src/apis.ts'
  const dispatch: Anchor = [file, 'processApis(taro, ' + (target === 'weapp' ? 'wx' : 'my') + ',']
  const removed = target === 'weapp' ? 'lanDebug' : 'confirm'
  return {
    getNetworkType: ['forward', dispatch, [shared, "'getNetworkType'"], [shared, 'task = global[key](']],
    [removed]: ['excluded', dispatch, [file, "apis.delete('" + removed + "')"]],
    ...(target === 'weapp'
      ? { getRenderer: ['override', dispatch, [file, 'taro.getRenderer = function']] }
      : { login: ['override', dispatch, [file, '  login: {'], [file, "alias: 'getAuthCode'"], [file, 'apiAlias = apiItem.alias']] })
  }
}

export function nativeTrace ({ apis, targets = ['weapp', 'alipay', 'harmony', 'rn'] }: { apis: string[], targets?: string[] }) {
  assert.ok(Array.isArray(apis) && apis.length <= 100 && apis.every(api => typeof api === 'string' && /^[\w$]+$/.test(api)))
  const sources: Record<string, Samples> = { ...samples, weapp: mini('weapp'), alipay: mini('alipay') }
  const entries: Trace[] = []
  const cache = new Map<string, string[]>()
  for (const target of targets) {
    assert.ok(Object.hasOwn(sources, target))
    for (const name of apis) {
      const [kind, ...anchors] = Object.hasOwn(sources[target], name) ? sources[target][name] : ['untraced'] as const
      const locations = anchors.map(([file, anchor]) => {
        let lines = cache.get(file)
        if (!lines) {
          lines = readFileSync(new URL('../../../packages/' + file, import.meta.url), 'utf8').split('\n')
          cache.set(file, lines)
        }
        const line = lines.findIndex(text => text.includes(anchor))
        return line < 0 ? null : 'packages/' + file + ':' + (line + 1)
      })
      entries.push({ target, name, kind: locations.includes(null) ? 'review' : kind, locations })
    }
  }
  return { runtimeVerified: false, entries }
}

const fields = ['version', 'target', 'baseLibrary', 'build', 'api'] as const
type Device = Record<typeof fields[number], string>
type Observation = Partial<Device> & { outcome: string }

export function deviceEvidence ({ expected, observations }: { expected: Device, observations: Observation[] }) {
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
