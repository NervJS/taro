/**
 * 覆盖 reactMeta 在 HMR 重执行下的持有，以及同页多份独立 runtime 之间的隔离。
 *
 * reactMeta 通过 module.hot（webpack／rspack 的模块级 HMR 状态）跨 factory 重执行
 * 持久：dispose 阶段把当前 reactMeta 写入 data，重执行时从 data 读回。不同 bundle
 * 的 module.hot 互不相通，因此各自的 reactMeta 天然隔离。Jest 不提供 module.hot，
 * 这里用 Node vm 构造假的 module 对象来模拟 dispose→data 协议。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

import { ModuleKind, ScriptTarget, transpileModule } from 'typescript'

const RUNTIME_PATH = resolve(__dirname, '../../packages/taro-framework-react/src/runtime/react-meta.ts')
const compiled = transpileModule(readFileSync(RUNTIME_PATH, 'utf8'), {
  compilerOptions: {
    module: ModuleKind.CommonJS,
    target: ScriptTarget.ES2015,
    esModuleInterop: true,
  },
}).outputText

const EMPTY_OBJ = Object.freeze({})

interface FakeHot {
  data?: { reactMeta?: any }
  dispose?: (callback: (data: { reactMeta: any }) => void) => void
}

function loadRuntime(hot?: FakeHot) {
  const moduleObj: any = { exports: {} }
  if (hot) moduleObj.hot = hot
  const sandbox: any = {
    module: moduleObj,
    exports: moduleObj.exports,
    require: (name: string) => {
      if (name === '@tarojs/shared') return { EMPTY_OBJ }
      throw new Error(`unexpected require: ${name}`)
    },
  }
  sandbox.globalThis = sandbox
  runInNewContext(compiled, sandbox)
  return moduleObj.exports as { reactMeta: any }
}

describe('reactMeta 的 module.hot 持久化与隔离', () => {
  test('HMR 重执行后 reactMeta 的 R 与 PageContext 身份保持不变', () => {
    let disposeCb: ((data: { reactMeta: any }) => void) | undefined

    const first = loadRuntime({
      data: undefined,
      dispose: (callback) => {
        disposeCb = callback
      },
    })
    first.reactMeta.R = { react: 'A' }
    first.reactMeta.PageContext = { page: 'A' }

    // 模拟 webpack／rspack 的 dispose 阶段，把当前 reactMeta 写入 data。
    const disposeData: { reactMeta: any } = {}
    disposeCb!(disposeData)
    expect(disposeData.reactMeta).toBe(first.reactMeta)

    // 第二次 factory 执行：hot.data 带上次保存的 reactMeta，身份保持一致。
    const second = loadRuntime({ data: disposeData })
    expect(second.reactMeta).toBe(first.reactMeta)
    expect(second.reactMeta.R).toEqual({ react: 'A' })
    expect(second.reactMeta.PageContext).toEqual({ page: 'A' })
  })

  test('两份独立 runtime 各自持有独立 reactMeta，互不覆盖', () => {
    const runtimeA = loadRuntime({ data: undefined, dispose: () => {} })
    runtimeA.reactMeta.R = { react: 'A' }
    runtimeA.reactMeta.PageContext = { page: 'A' }

    const runtimeB = loadRuntime({ data: undefined, dispose: () => {} })
    runtimeB.reactMeta.R = { react: 'B' }
    runtimeB.reactMeta.PageContext = { page: 'B' }

    expect(runtimeA.reactMeta).not.toBe(runtimeB.reactMeta)
    expect(runtimeA.reactMeta.R).toEqual({ react: 'A' })
    expect(runtimeA.reactMeta.PageContext).toEqual({ page: 'A' })
    expect(runtimeB.reactMeta.R).toEqual({ react: 'B' })
    expect(runtimeB.reactMeta.PageContext).toEqual({ page: 'B' })
  })
})
