import { REG_TARO_SCOPED_PACKAGE, taroJsComponents } from '@tarojs/helper'

import { REG_POST, SYNC_CORE_REGISTERED_RUNTIMES } from './constants'

/**
 * 共享运行时（split 模式）需 external 到共享全局的 React 全家桶。
 * 这四个包 React 单例敏感、版本错配会真出错，必须共享同一实例：
 * react 本体/jsx-runtime 在同步核，react-dom/react-reconciler/scheduler 在异步核，
 * 但对业务包而言都 external 到同一个全局对象，由运行时核在加载时注册齐全。
 */
export const REG_SHARED_REACT = /^(react|react-dom|react-reconciler|scheduler)(\/|$)/

/**
 * React 全家桶各成员在共享运行时中的分工——单一真理源，所有 runner 侧引用都从这里取。
 *
 * SYNC_REACT_MEMBERS：随同步核打包并 share() 到全局。
 *   业务 app.js 顶层 `class App extends React.Component` 需 react 本体同步就位；
 *   dev 构建启用自动 JSX runtime 时需 react/jsx-dev-runtime 同步就位。
 *
 * ASYNC_REACT_MEMBERS：随异步核 provider 打包并 share() 到全局。
 *   业务包 external 了这两个，真身在异步核内，须显式挂全局，否则 require 拿到 undefined。
 *
 * 注：entry.sync.js 是手写 .js 模板由 webpack 打包，`require(...)` 的 arg 必须是字面量
 * 才能被静态分析——无法用宏展开成动态数组遍历。故 entry.sync.js 里 react/jsx-runtime/
 * jsx-dev-runtime 的 require 仍是字面量；改动本清单时必须同步 entry.sync.js。
 */
export const SYNC_REACT_MEMBERS: readonly string[] = ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime']
export const ASYNC_REACT_MEMBERS: readonly string[] = ['react-reconciler', 'scheduler']

/** React 全家桶所有需注册到共享全局的 key（同步 + 异步），用于 provider 的 reverseExternals 构造 */
export const ALL_REACT_MEMBERS: readonly string[] = [...SYNC_REACT_MEMBERS, ...ASYNC_REACT_MEMBERS, 'react-dom']

export const BUILTIN_SHARED_EXTERNAL_KEYS: ReadonlySet<string> = new Set([
  ...SYNC_CORE_REGISTERED_RUNTIMES,
  ...SYNC_REACT_MEMBERS,
  ...ASYNC_REACT_MEMBERS,
  'react-dom',
  'react-dom/client',
  '@tarojs/plugin-framework-react/dist/runtime',
  '@tarojs/taro',
])

export const SHARED_EXTERNAL_ALIASES: Readonly<Record<string, string>> = {
  '@tarojs/react': 'react-dom',
  '@tarojs/plugin-platform-weapp/dist/runtime.js': '@tarojs/plugin-platform-weapp/dist/runtime',
  '@tarojs/plugin-framework-react/dist/runtime.js': '@tarojs/plugin-framework-react/dist/runtime',
}

/**
 * 将模块请求解析为共享全局中实际注册的键名；未注册/不应外置的请求返回 null。
 */
export function resolveSharedExternalKey (
  request?: string,
  extraPackages: string[] = [],
  runtimeMissing: string[] = []
): string | null {
  if (!request) return null
  // 只处理裸模块请求：排除内联 loader(!)、query(?)、相对/绝对路径
  if (/[!?]/.test(request) || request.startsWith('.') || request.startsWith('/')) return null
  // @tarojs/taro-loader 是编译期 loader，不能 external
  if (request.startsWith('@tarojs/taro-loader')) return null
  // @tarojs/components 不能 external：Taro 的 base.wxml 模板收集依赖组件在编译模块图中可见
  if (request === taroJsComponents || request.startsWith(`${taroJsComponents}/`)) return null

  if (Object.prototype.hasOwnProperty.call(SHARED_EXTERNAL_ALIASES, request)) {
    return SHARED_EXTERNAL_ALIASES[request]
  }
  if (BUILTIN_SHARED_EXTERNAL_KEYS.has(request)) {
    return request
  }
  if (extraPackages.includes(request) || runtimeMissing.includes(request)) {
    return request
  }
  return null
}

/**
 * 判断一个模块请求是否应被 external 到共享运行时全局（共享运行时（split 模式））。
 * @param request 裸模块请求名，如 'react'、'@tarojs/runtime'
 * @param extraPackages 接入方声明的额外共享包（config.mini.sharedRuntimeExtraPackages / sharedRuntimeSyncExtraPackages）
 * @param runtimeMissing 来自 runtimePath 且随同步核一起打包注册的插件 runtime 列表
 */
export function shouldShareExternal (
  request?: string,
  extraPackages: string[] = [],
  runtimeMissing: string[] = []
): boolean {
  return resolveSharedExternalKey(request, extraPackages, runtimeMissing) !== null
}

export interface SyncCoreRuntimePlan {
  beforePlatform: string[]
  afterPlatform: string[]
  postRuntimes: string[]
}

const PLATFORM_RUNTIME_ID = '@tarojs/plugin-platform-weapp/dist/runtime'

function isMissingRuntimeCandidate (p: string, registered: Set<string>, claimed: Set<string>): boolean {
  if (!p || /[!?]/.test(p) || p.startsWith('.') || p.startsWith('/')) return false
  if (p.startsWith('@tarojs/taro-loader')) return false
  if (p === taroJsComponents || p.startsWith(`${taroJsComponents}/`)) return false
  if (registered.has(p) || claimed.has(p)) return false
  return REG_TARO_SCOPED_PACKAGE.test(p)
}

/**
 * 规划同步核中 runtimePath 漏网扩展的执行顺序，保留 taro-loader 的普通段与 post: 段相对语义，
 * 并保持平台 runtime 在普通段中的相对位置。
 */
export function planSyncCoreRuntimes (
  runtimePath?: string | string[],
  extraPackages: string[] = [],
  syncExtraPackages: string[] = []
): SyncCoreRuntimePlan {
  const rawList = (Array.isArray(runtimePath) ? runtimePath : [runtimePath])
    .filter((p): p is string => typeof p === 'string' && p.length > 0)

  const normalRaw: string[] = []
  const postRaw: string[] = []
  for (const item of rawList) {
    if (REG_POST.test(item)) {
      postRaw.push(item.replace(REG_POST, ''))
    } else {
      normalRaw.push(item)
    }
  }

  const registered = new Set<string>(SYNC_CORE_REGISTERED_RUNTIMES)
  const claimed = new Set<string>([...extraPackages, ...syncExtraPackages])
  const seen = new Set<string>()

  const beforePlatform: string[] = []
  const afterPlatform: string[] = []
  const postRuntimes: string[] = []

  const hasPlatformRuntime = normalRaw.includes(PLATFORM_RUNTIME_ID)
  let seenPlatform = false

  for (const p of normalRaw) {
    if (p === PLATFORM_RUNTIME_ID) {
      seenPlatform = true
      continue
    }
    if (seen.has(p)) continue
    seen.add(p)
    if (!isMissingRuntimeCandidate(p, registered, claimed)) continue
    if (hasPlatformRuntime && !seenPlatform) {
      beforePlatform.push(p)
    } else {
      afterPlatform.push(p)
    }
  }

  for (const p of postRaw) {
    if (seen.has(p)) continue
    seen.add(p)
    if (!isMissingRuntimeCandidate(p, registered, claimed)) continue
    postRuntimes.push(p)
  }

  return { beforePlatform, afterPlatform, postRuntimes }
}

/**
 * 计算「被主构建 external 到共享全局、却没有任何运行时核注册」的漏网 runtime（按最终执行序排列）。
 */
export function computeMissingRuntimes (
  runtimePath?: string | string[],
  extraPackages: string[] = [],
  syncExtraPackages: string[] = []
): string[] {
  const { beforePlatform, afterPlatform, postRuntimes } = planSyncCoreRuntimes(runtimePath, extraPackages, syncExtraPackages)
  return [...beforePlatform, ...afterPlatform, ...postRuntimes]
}
