import { EMPTY_OBJ } from '@tarojs/shared'

import type { Current } from '@tarojs/runtime'
import type React from 'react'

interface ReactMeta {
  PageContext: React.Context<string>
  RouterContext?: React.Context<typeof Current.router>
  R: typeof React
}

interface HotModule {
  data?: { reactMeta?: ReactMeta }
  dispose?: (callback: (data: { reactMeta?: ReactMeta }) => void) => void
}

// reactMeta 是模块级可变单例，R 与 PageContext 由 createReactApp 等入口函数在
// 冷启动时赋值。开发态 HMR 使本模块 factory 重新执行时，模块级单例会重置为
// EMPTY_OBJ，但 createReactApp 只在入口 bootstrap 冷启动执行一次、不会重跑，
// 导致 R 为空、后续 React.useContext is not a function。故借助 module.hot 的
// 模块级 data 做跨 factory 重建持久：同一 bundle 内重执行复用原对象，不同 bundle
// （同页多份独立 runtime）的 module.hot 互不相通，天然保持运行时隔离。
const hot = (typeof module !== 'undefined' ? (module as { hot?: HotModule }).hot : undefined) as HotModule | undefined

export const reactMeta: ReactMeta = hot?.data?.reactMeta || {
  PageContext: EMPTY_OBJ,
  R: EMPTY_OBJ,
}

hot?.dispose?.(data => {
  data.reactMeta = reactMeta
})

// React 由应用注入，页面和 useRouter 共享同一个上下文。
export function getRouterContext () {
  reactMeta.RouterContext ||= reactMeta.R.createContext<typeof Current.router>(null)
  return reactMeta.RouterContext
}
