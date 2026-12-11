import { createPageConfig } from '@tarojs/runtime'

import { reactMeta } from './react-meta'
import { isClassComponent } from './utils'

import type { PageConfig, PageInstance, PageProps } from '@tarojs/runtime'
import type React from 'react'

type Page = React.ComponentType<PageProps> & Pick<PageInstance, 'onShareAppMessage' | 'onShareTimeline'> & {
  enableShareAppMessage?: boolean
  enableShareTimeline?: boolean
}

type HotPages = Map<string, {
  options: PageInstance
  update:(component: Page) => void
}>

// 每次注册都使用独立的配置，避免 mixins 累积，并按当前页面声明更新分享入口。
function getPageOptions (options: PageInstance, component: Page, config: PageConfig) {
  const result = { ...options }
  for (const name of ['ShareAppMessage', 'ShareTimeline'] as const) {
    const hook = `on${name}` as const
    const flag = `enable${name}` as const
    if (!component[hook] && !component.prototype?.[hook] && !component[flag] && !config[flag]) {
      delete result[hook]
    }
  }
  return result
}

// 支付宝保留原生页面和生命周期闭包。重新注册时，只替换已挂载的 React 页面组件。
export function createHotPageConfig (component: Page, path: string, data: Record<string, unknown>, config: PageConfig, runtime: Record<symbol, HotPages>) {
  // 共享模块重新执行后，已挂载页面的订阅仍由同一个 Webpack 运行时持有。
  const key = Symbol.for('taro.react.alipay.hotPages')
  const hotPages: HotPages = runtime[key] ||= new Map()
  const page = hotPages.get(path)
  if (page) {
    page.update(component)
    return getPageOptions(page.options, component, config)
  }

  const listeners = new Set<() => void>()
  const subscribe = (notify: () => void) => {
    listeners.add(notify)
    return () => listeners.delete(notify)
  }
  const getSnapshot = () => component

  function HotPage (props: PageProps & { forwardedRef?: React.Ref<React.Component<PageProps>> }) {
    const { R } = reactMeta
    const PageComponent = R.useSyncExternalStore(subscribe, getSnapshot)
    const refs = isClassComponent(R, PageComponent) ? { ref: props.forwardedRef } : {}
    return R.createElement(PageComponent, { ...props, ...refs })
  }

  HotPage.__taroHotSubscribe = subscribe
  // 预留两个原生回调，允许热更新后再开启分享。
  HotPage.enableShareAppMessage = true
  HotPage.enableShareTimeline = true
  const options = createPageConfig(HotPage, path, data, config)
  hotPages.set(path, {
    options,
    update (next) {
      component = next
      // 本轮重试失败时新注册的订阅应等到下一次更新。
      Array.from(listeners).forEach(notify => notify())
    }
  })
  return getPageOptions(options, component, config)
}
