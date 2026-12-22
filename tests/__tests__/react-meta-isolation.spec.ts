/**
 * 覆盖 reactMeta 在同页多份独立 runtime 之间的隔离。
 *
 * reactMeta 的持久化走 module.hot（webpack／rspack 的模块级 HMR 状态），
 * 不同 bundle 的 module.hot 互不相通，因此各自的 reactMeta 天然隔离。
 * 本测试在无 module.hot 的 Jest 环境（等价生产态／非 webpack）下，用两份
 * 隔离的模块注册表模拟「同页两份独立 runtime」，断言二者互不覆盖。
 */
const reactMetaPath = '../../packages/taro-framework-react/src/runtime/react-meta'

function loadOneRuntime (inject: (meta: any) => void) {
  let meta: any
  jest.isolateModules(() => {
    const { reactMeta } = require(reactMetaPath)
    inject(reactMeta)
    meta = reactMeta
  })
  return () => meta
}

describe('reactMeta 多 runtime 隔离', () => {
  test('同页两份独立 runtime 各自持有独立 reactMeta，互不覆盖', () => {
    const getA = loadOneRuntime(meta => {
      meta.R = { app: 'A' }
      meta.PageContext = { app: 'A' }
    })
    const getB = loadOneRuntime(meta => {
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
})
