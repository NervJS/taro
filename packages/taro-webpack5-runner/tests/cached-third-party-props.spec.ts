import { beforeEach, describe, expect, test, vi } from 'vitest'
import webpack from 'webpack'

import { TaroBaseNormalModule } from '../src/plugins/TaroNormalModule'
import TaroNormalModulesPlugin from '../src/plugins/TaroNormalModulesPlugin'
import { componentConfig, componentNameSet, elementNameSet } from '../src/utils/component'

const createModule = () => new TaroBaseNormalModule({
  layer: null,
  type: '',
  resource: '',
  context: '',
  request: null,
  userRequest: null,
  rawRequest: null,
  loaders: null,
  matchResource: null,
  parser: null,
  parserOptions: null,
  generator: null,
  generatorOptions: null,
  resolveOptions: null
})

describe('cached third-party component props', () => {
  beforeEach(() => {
    componentConfig.thirdPartyComponents.clear()
    elementNameSet.clear()
    componentNameSet.clear()
  })

  test('restores props of native components from the cache', () => {
    vi.spyOn(webpack.NormalModule.prototype, 'deserialize').mockImplementation(() => undefined)

    // 模拟首次构建时缓存的数据：iconfont 的属性及其元素名
    const restored = [
      { iconfont: 'name|size|color|style' },
      new Set(['iconfont']),
      new Set(),
      {},
      {},
      [],
      []
    ]
    const module = createModule()
    module.deserialize({ read: () => restored.shift() })

    // 缓存恢复后，finishModules 阶段才会注册第三方组件
    let onCompilation: any
    const compiler = { hooks: { compilation: { tap: (_name, fn) => { onCompilation = fn } } } }
    const onParseCreateElement = (name: string, config: typeof componentConfig) => {
      config.thirdPartyComponents.set(name, new Set())
    }
    new TaroNormalModulesPlugin(onParseCreateElement).apply(compiler as any)

    let onFinishModules: any
    const compilation = { hooks: { finishModules: { tap: (_name, fn) => { onFinishModules = fn } } } }
    const normalModuleFactory = {
      hooks: {
        createModule: { tapPromise: () => {} },
        parser: { for: () => ({ tap: () => {} }) }
      }
    }
    onCompilation(compilation, { normalModuleFactory })
    onFinishModules(new Set([module]))

    const props = [...componentConfig.thirdPartyComponents.get('iconfont')!].sort()
    expect(props).toEqual(['color', 'name', 'size', 'style'])
  })

  test('does not add an empty attribute name for a component with no props', () => {
    // 首次解析的组件只有 id 时，collectProps 为空字符串，不应产生空属性名
    const module = createModule()
    module.collectProps = { iconfont: '' }

    let onCompilation: any
    const compiler = { hooks: { compilation: { tap: (_name, fn) => { onCompilation = fn } } } }
    const onParseCreateElement = (name: string, config: typeof componentConfig) => {
      config.thirdPartyComponents.set(name, new Set())
    }
    new TaroNormalModulesPlugin(onParseCreateElement).apply(compiler as any)

    let onFinishModules: any
    const compilation = { hooks: { finishModules: { tap: (_name, fn) => { onFinishModules = fn } } } }
    const normalModuleFactory = {
      hooks: {
        createModule: { tapPromise: () => {} },
        parser: { for: () => ({ tap: () => {} }) }
      }
    }
    onCompilation(compilation, { normalModuleFactory })
    elementNameSet.add('iconfont')
    onFinishModules(new Set([module]))

    expect([...componentConfig.thirdPartyComponents.get('iconfont')!]).toEqual([])
  })
})
