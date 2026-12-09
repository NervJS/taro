import { createPageConfig } from '@tarojs/runtime'

import { reactMeta } from './react-meta'
import { isClassComponent } from './utils'

import type { PageConfig, PageInstance, PageProps } from '@tarojs/runtime'
import type React from 'react'

type Page = React.ComponentType<PageProps> & Pick<PageInstance, 'onShareAppMessage' | 'onShareTimeline'> & {
  enableShareAppMessage?: boolean
  enableShareTimeline?: boolean
}

const hotPages = /* #__PURE__ */ new Map<string, {
  options: PageInstance
  update:(component: Page) => void
}>()

// 支付宝保留原生页面和生命周期闭包。重新注册时，只替换已挂载的 React 页面组件。
export function createHotPageConfig (component: Page, path: string, data: Record<string, unknown>, config: PageConfig) {
  const page = hotPages.get(path)
  if (page) {
    page.update(component)
    return { ...page.options }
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

  // 保留 createPageConfig 对类方法、静态方法和分享开关的判断。
  HotPage.enableShareAppMessage = component.enableShareAppMessage || component.onShareAppMessage || component.prototype?.onShareAppMessage
  HotPage.enableShareTimeline = component.enableShareTimeline || component.onShareTimeline || component.prototype?.onShareTimeline
  const options = createPageConfig(HotPage, path, data, config)
  hotPages.set(path, {
    options,
    update (next) {
      component = next
      listeners.forEach(notify => notify())
    }
  })
  // loader 会把组件的 mixins 追加到返回对象上，不能在下次注册时重复追加。
  return { ...options }
}
