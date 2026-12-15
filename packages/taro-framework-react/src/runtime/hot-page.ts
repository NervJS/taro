import { createPageConfig, Current, getPageInstance, ON_LOAD, ON_SHOW, safeExecute } from '@tarojs/runtime'
import { hooks } from '@tarojs/shared'

import { getRouterContext, reactMeta } from './react-meta'
import { ensureIsArray, isClassComponent } from './utils'

import type { PageConfig, PageContext, PageInstance, PageProps } from '@tarojs/runtime'
import type React from 'react'

type Page = React.ComponentType<PageProps> & Pick<PageInstance, 'onShareAppMessage' | 'onShareTimeline'> & {
  enableShareAppMessage?: boolean
  enableShareTimeline?: boolean
}

type HotPages = Map<string, {
  options: PageInstance
  update: (component: Page, config: PageConfig) => void
}>

type HotPageProps = PageProps & { forwardedRef?: React.Ref<React.Component<PageProps>> }

// 只在同步分发生命周期时切换页面，避免后台页覆盖前台页的全局上下文。
function runWithPage (context: PageContext, run: () => void) {
  const { page, router } = Current
  try {
    Current.page = context.page
    Current.router = context.router
    run()
  } finally {
    Current.page = page
    Current.router = router
  }
}

// 热替换时逐个清理旧订阅，避免一个卸载回调抛错中断后续清理或卸载新组件。
function unloadHotPage (tid: string) {
  const instance = getPageInstance(tid)
  if (!instance) {
    return
  }
  const handlers = hooks.call('getLifecycle', instance, 'onUnload')
  if (!handlers) {
    return
  }
  for (const handler of ensureIsArray(handlers)) {
    try {
      handler.call(instance)
    } catch (error) {
      console.error(error)
    }
  }
}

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
    page.update(component, config)
    return getPageOptions(page.options, component, config)
  }

  const listeners = new Set<() => void>()
  const subscribe = (notify: () => void) => {
    listeners.add(notify)
    return () => listeners.delete(notify)
  }
  const contexts = new Map<string, PageContext>()
  let version = 0
  const getSnapshot = () => version

  // 随页面组件一起替换，确保父组件先执行清理，再解绑子组件的 Hook 和类实例。
  function PageContent ({ PageComponent, ...props }: HotPageProps & { PageComponent: Page }) {
    const { R } = reactMeta
    const { tid } = props
    const context = tid ? contexts.get(tid) : undefined
    const loaded = R.useRef(false)
    const removing = R.useRef(false)

    // React 18 StrictMode 会重放 layout effect，只有真实卸载才清理 insertion effect。
    R.useInsertionEffect(() => {
      removing.current = false
      return () => { removing.current = true }
    }, [])

    // 在重放前注册清理，覆盖生命周期抛错和后续渲染失败。原生退出时上下文已移除。
    R.useLayoutEffect(() => () => {
      if (!tid || !removing.current) {
        return
      }
      const previous = contexts.get(tid)
      if (previous) {
        runWithPage(previous, () => unloadHotPage(tid))
      }
    }, [])

    // 首次挂载由原生 onLoad 分发，热替换时子组件已经注册好新的生命周期。
    R.useLayoutEffect(() => {
      if (!tid || !context || loaded.current) {
        return
      }
      loaded.current = true
      const visible = Current.page === context.page && context.showOptions !== undefined
      runWithPage(context, () => {
        safeExecute(tid, ON_LOAD, context.page.$taroParams)
        if (visible) {
          safeExecute(tid, ON_SHOW, context.showOptions)
        }
      })
    }, [])

    const refs = isClassComponent(R, PageComponent) ? { ref: props.forwardedRef } : {}
    return R.createElement(getRouterContext().Provider, { value: context?.router ?? Current.router },
      R.createElement(PageComponent, { ...props, ...refs }))
  }

  function HotPage (props: HotPageProps) {
    const { R } = reactMeta
    const key = R.useSyncExternalStore(subscribe, getSnapshot)
    return R.createElement(PageContent, { ...props, key, PageComponent: component })
  }

  HotPage.__taroHotSubscribe = subscribe
  // 预留两个原生回调，允许热更新后再开启分享。
  HotPage.enableShareAppMessage = true
  HotPage.enableShareTimeline = true
  const options = createPageConfig(HotPage, path, data, () => config, contexts)
  hotPages.set(path, {
    options,
    update (next, nextConfig) {
      config = nextConfig
      if (component !== next) {
        component = next
        version++
      }
      // 本轮重试失败时新注册的订阅应等到下一次更新。
      Array.from(listeners).forEach(notify => notify())
    }
  })
  return getPageOptions(options, component, config)
}
