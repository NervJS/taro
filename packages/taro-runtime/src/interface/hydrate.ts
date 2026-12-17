import type { Shortcuts } from '@tarojs/shared'
import type { PageInstance } from '../dsl/instance'
import type { PageConfig } from './utils'

export interface MpInstance {
  config: PageConfig
  setData: (data: unknown, cb: () => void) => void
  renderer?: PageInstance['renderer']
  route?: string
  __route__: string
  $taroParams?: Record<string, unknown>
  $taroPath: string
  __data__: any
  data: any
  exitState?: any
  selectComponent: (selector: string) => any
  __webviewId__?: number
}

export interface MiniElementData {
  [Shortcuts.Childnodes]?: MiniData[]
  [Shortcuts.NodeName]: string
  [Shortcuts.Class]?: string
  [Shortcuts.Style]?: string
  uid?: string
  sid: string
  [key: string]: unknown
}

export interface MiniTextData {
  [Shortcuts.Text]: string
  [Shortcuts.NodeName]: string
}

export type MiniData = MiniElementData | MiniTextData

export type HydratedData = () => MiniData | MiniData[]
