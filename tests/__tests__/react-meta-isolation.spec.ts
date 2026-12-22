/**
 * 覆盖 reactMeta 的 globalThis 持久化隔离行为：
 * 1. 生产态应用间隔离（对应「同页独立应用不互相覆盖 React 实例」）。
 * 2. 开发态 HMR 跨 factory 重建持久（对应「单应用热更新后保留原 React/PageContext」）。
 */
const GLOBAL_KEY = '__taroReactMeta'
const reactMetaPath = '../../packages/taro-framework-react/src/runtime/react-meta'

function loadOneRuntime (env: 'production' | 'development', inject: (meta: any) => void) {
  let meta: any
  jest.isolateModules(() => {
    const { reactMeta } = require(reactMetaPath)
    inject(reactMeta)
    meta = reactMeta
  })
  return () => meta
}

describe('reactMeta globalThis 持久化隔离', () => {
  const prevEnv = process.env.NODE_ENV

  afterEach(() => {
    process.env.NODE_ENV = prevEnv
    ;(globalThis as any)[GLOBAL_KEY] = undefined
  })

  test('生产态：同页两份独立 runtime 各自持有独立 reactMeta，互不覆盖', () => {
    process.env.NODE_ENV = 'production'

    const getA = loadOneRuntime('production', meta => {
      meta.R = { app: 'A' }
      meta.PageContext = { app: 'A' }
    })
    const getB = loadOneRuntime('production', meta => {
      meta.R = { app: 'B' }
      meta.PageContext = { app: 'B' }
    })

    const metaA = getA()
    const metaB = getB()

    expect(metaA).not.toBe(metaB)
    expect(metaA.R).toEqual({ app: 'A' })
    expect(metaA.PageContext).toEqual({ app: 'A' })
    expect(metaB.R).toEqual({ app: 'B' })
    expect(metaB.PageContext).toEqual({ app: 'B' })
  })

  test('开发态：factory 重执行后复用 globalThis 中的 reactMeta，保留 R 与 PageContext', () => {
    process.env.NODE_ENV = 'development'

    const getA = loadOneRuntime('development', meta => {
      meta.R = { app: 'A' }
      meta.PageContext = { app: 'A' }
    })
    const getB = loadOneRuntime('development', () => {})

    const metaA = getA()
    const metaB = getB()

    expect(metaB).toBe(metaA)
    expect(metaB.R).toEqual({ app: 'A' })
    expect(metaB.PageContext).toEqual({ app: 'A' })
  })
})
