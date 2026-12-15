import { EMPTY_OBJ } from '@tarojs/shared'

import type { Current } from '@tarojs/runtime'
import type React from 'react'

interface ReactMeta {
  PageContext: React.Context<string>
  RouterContext?: React.Context<typeof Current.router>
  R: typeof React
}

export const reactMeta: ReactMeta = {
  PageContext: EMPTY_OBJ,
  R: EMPTY_OBJ,
}

// React 由应用注入，页面和 useRouter 共享同一个上下文。
export function getRouterContext () {
  reactMeta.RouterContext ||= reactMeta.R.createContext<typeof Current.router>(null)
  return reactMeta.RouterContext
}
