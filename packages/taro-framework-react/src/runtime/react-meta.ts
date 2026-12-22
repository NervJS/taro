import { EMPTY_OBJ } from '@tarojs/shared'

import type { Current } from '@tarojs/runtime'
import type React from 'react'

interface ReactMeta {
  PageContext: React.Context<string>
  RouterContext?: React.Context<typeof Current.router>
  R: typeof React
}

// reactMeta 是模块级可变单例，R 与 PageContext 由 createReactApp 等入口函数在
// 冷启动时赋值。开发态 HMR 可能触发本模块 factory 重新执行，模块级单例会重置为
// EMPTY_OBJ，但 createReactApp 只在入口 bootstrap 冷启动执行一次、不会重跑，
// 导致 R 为空、后续 React.useContext is not a function。故仅在开发态把 reactMeta
// 挂到 globalThis 上跨 factory 重建持久；生产态保持模块级单例，避免同页多个
// 独立 Taro runtime 经由 globalThis 互相覆盖 React 实例、破坏应用之间的隔离。
const GLOBAL_KEY = '__taroReactMeta'
const isDev = process.env.NODE_ENV !== 'production'
const g = globalThis as any

const sharedReactMeta: ReactMeta | undefined = isDev ? g[GLOBAL_KEY] : undefined

export const reactMeta: ReactMeta = sharedReactMeta || {
  PageContext: EMPTY_OBJ,
  R: EMPTY_OBJ,
}

if (isDev) {
  g[GLOBAL_KEY] = reactMeta
}

// React 由应用注入，页面和 useRouter 共享同一个上下文。
export function getRouterContext () {
  reactMeta.RouterContext ||= reactMeta.R.createContext<typeof Current.router>(null)
  return reactMeta.RouterContext
}
