import type {
  AddPageChunks,
  CommonBuildConfig as BaseCommonBuildConfig,
  IChain,
  IComponent,
  IComponentObj,
  IFileType,
  IH5BuildConfig as BaseH5BuildConfig,
  IHarmonyBuildConfig as BaseHarmonyBuildConfig,
  IMiniBuildConfig as BaseMiniBuildConfig,
  IOption
} from '@tarojs/runner-utils/bundler/types'
import type Webpack from 'webpack'

export type { AddPageChunks, IChain, IComponent, IComponentObj, IFileType, IOption }

export type CommonBuildConfig = BaseCommonBuildConfig<Webpack.EntryObject>
export type IMiniBuildConfig = BaseMiniBuildConfig<Webpack.EntryObject> & {
  /** 共享运行时（split 模式）：开启后把 Taro/React 运行时 external 到全局，不打进业务包 */
  sharedRuntime?: boolean
  /** 共享运行时模式。当前仅支持 'split'（同步核随包 + 异步核共享子包） */
  sharedRuntimeMode?: 'split'
}
export type IH5BuildConfig = BaseH5BuildConfig<Webpack.EntryObject>
export type IHarmonyBuildConfig = BaseHarmonyBuildConfig<Webpack.EntryObject>
