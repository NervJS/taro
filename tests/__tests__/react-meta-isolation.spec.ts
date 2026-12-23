/**
 * 覆盖 reactMeta 在 HMR 重执行下的持有，以及同页多份独立 runtime 之间的隔离。
 *
 * reactMeta 通过 module.hot（webpack/rspack 的模块级 HMR 状态）跨 factory 重执行
 * 持久：dispose 阶段把当前 reactMeta 写入 data，重执行时从 data 读回。不同 bundle
 * 的 module.hot 互不相通，因此各自的 reactMeta 天然隔离。Jest 不提供 module.hot，
 * 这里用 Node vm 构造假的 module 对象来模拟 dispose→data 协议：
 *   - 所有 runtime 放在同一个 vm context 内（共享 globalThis）；
 *   - 每次加载用独立的 module / module.exports / module.hot，保留模块实例隔离。
 * 这样既能验证「不同 runtime 不共享 globalThis 缓存而互相覆盖」，也能验证
 * 「同一 runtime 的 HMR 重执行复用 data、R 与 PageContext 的身份保持一致」。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createContext, Script } from 'node:vm'

import { ModuleKind, ScriptTarget, transpileModule } from 'typescript'

const RUNTIME_PATH = resolve(__dirname, '../../packages/taro-framework-react/src/runtime/react-meta.ts')
const compiled = transpileModule(readFileSync(RUNTIME_PATH, 'utf8'), {
  compilerOptions: {
    module: ModuleKind.CommonJS,
    target: ScriptTarget.ES2015,
    esModuleInterop: true,
  },
}).outputText

// 用 IIFE 包裹：每次执行在独立函数作用域内，复用同一 context 时顶层 const 不冲突；
// module / exports / require 通过参数注入（每次独立），globalThis 仍来自共享 context。
const script = new Script(`(function (module, exports, require) {\n${compiled}\n})(module, exports, require)`)

const EMPTY_OBJ = Object.freeze({})

interface FakeHot {
  data?: { reactMeta?: any }
  dispose?: (callback: (data: { reactMeta?: any }) => void) => void
}

// 共享同一个 globalThis，但每次加载用独立的 module / exports / hot，模拟同页多 runtime。
const sharedSandbox: any = createContext({
  require: (name: string) => {
    if (name === '@tarojs/shared') return { EMPTY_OBJ }
    throw new Error(`unexpected require: ${name}`)
  },
})
sharedSandbox.globalThis = sharedSandbox

function loadRuntime(hot?: FakeHot) {
  const moduleObj: any = { exports: {} }
  if (hot) moduleObj.hot = hot
  sharedSandbox.module = moduleObj
  sharedSandbox.exports = moduleObj.exports
  script.runInContext(sharedSandbox)
  return moduleObj.exports as { reactMeta: any }
}

describe('reactMeta 的 module.hot 持久化与隔离', () => {
  test('HMR 重执行后 reactMeta 及其 R、PageContext 的身份保持不变', () => {
    let disposeCb: ((data: { reactMeta?: any }) => void) | undefined
    const rRef = { react: 'A' }
    const pageContextRef = { page: 'A' }

    const first = loadRuntime({
      data: undefined,
      dispose: (callback) => {
        disposeCb = callback
      },
    })
    first.reactMeta.R = rRef
    first.reactMeta.PageContext = pageContextRef

    // 模拟 webpack/rspack 的 dispose 阶段，把当前 reactMeta 写入 data。
    const disposeData: { reactMeta?: any } = {}
    disposeCb!(disposeData)
    expect(disposeData.reactMeta).toBe(first.reactMeta)

    // 第二次 factory 执行：从 hot.data 读回，对象与字段的身份均应保持不变。
    const second = loadRuntime({ data: disposeData })
    expect(second.reactMeta).toBe(first.reactMeta)
    expect(second.reactMeta.R).toBe(rRef)
    expect(second.reactMeta.PageContext).toBe(pageContextRef)
  })

  test('共享 globalThis 下两份 runtime 仍各自持有独立 reactMeta，互不覆盖', () => {
    const runtimeA = loadRuntime({ data: undefined, dispose: () => {} })
    const rRefA = { react: 'A' }
    runtimeA.reactMeta.R = rRefA
    runtimeA.reactMeta.PageContext = { page: 'A' }

    const runtimeB = loadRuntime({ data: undefined, dispose: () => {} })
    runtimeB.reactMeta.R = { react: 'B' }
    runtimeB.reactMeta.PageContext = { page: 'B' }

    // 两份 runtime 共享 globalThis 但 module.hot 独立，B 不应覆盖 A。
    expect(runtimeA.reactMeta).not.toBe(runtimeB.reactMeta)
    expect(runtimeA.reactMeta.R).toBe(rRefA)
    expect(runtimeA.reactMeta.PageContext).toEqual({ page: 'A' })
    expect(runtimeB.reactMeta.R).toEqual({ react: 'B' })
    expect(runtimeB.reactMeta.PageContext).toEqual({ page: 'B' })
  })
})
