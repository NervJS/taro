type EventName = string | symbol
type EventCallbacks = Record<EventName, Record<'next' | 'tail', unknown>>
type Listener = (...args: any[]) => void

// 记录 once 包装函数对应的原回调，仅模块内部可见，避免误匹配带有同名属性的普通监听器
const onceCallbacks = new WeakMap<Listener, Listener>()

export class Events {
  protected callbacks?: EventCallbacks
  static eventSplitter = ',' // Note: Harmony ACE API 8 开发板不支持使用正则 split 字符串 /\s+/

  constructor (opts?) {
    this.callbacks = opts?.callbacks ?? {}
  }

  on (eventName: EventName, callback: (...args: any[]) => void, context?: any): this {
    let event: EventName | undefined, tail, _eventName: EventName[]
    if (!callback) {
      return this
    }
    if (typeof eventName === 'symbol') {
      _eventName = [eventName]
    } else {
      _eventName = eventName.split(Events.eventSplitter)
    }
    this.callbacks ||= {}
    const calls = this.callbacks
    while ((event = _eventName.shift())) {
      const list = calls[event]
      const node: any = list ? list.tail : {}
      node.next = tail = {}
      node.context = context
      node.callback = callback
      calls[event] = {
        tail,
        next: list ? list.next : node
      }
    }
    return this
  }

  once (events: EventName, callback: (...r: any[]) => void, context?: any): this {
    let fired = false
    const wrapper = (...args: any[]) => {
      // Note: 监听器内再次 trigger 同一事件时，wrapper 会在 off 之前被重入，
      // 因此用 fired 标记保证回调只执行一次；回调报错时也需要解绑。
      if (fired) {
        return
      }
      fired = true
      try {
        callback.apply(context || this, args)
      } finally {
        this.off(events, wrapper, context)
      }
    }

    // 记录原回调，使 off(events, callback) 也能解绑通过 once 注册的监听器
    onceCallbacks.set(wrapper, callback)
    this.on(events, wrapper, context)

    return this
  }

  off (events?: EventName, callback?: (...args: any[]) => void, context?: any) {
    let event: EventName | undefined, calls: EventCallbacks | undefined, _events: EventName[]
    if (!(calls = this.callbacks)) {
      return this
    }
    if (!(events || callback || context)) {
      delete this.callbacks
      return this
    }
    if (typeof events === 'symbol') {
      _events = [events]
    } else {
      _events = events ? events.split(Events.eventSplitter) : Object.keys(calls)
    }
    while ((event = _events.shift())) {
      let node: any = calls[event]
      delete calls[event]
      if (!node || !(callback || context)) {
        continue
      }
      const tail = node.tail
      while ((node = node.next) !== tail) {
        const cb = node.callback
        const ctx = node.context
        if ((callback && cb !== callback && onceCallbacks.get(cb) !== callback) || (context && ctx !== context)) {
          this.on(event, cb, ctx)
        }
      }
    }
    return this
  }

  trigger (events: EventName, ...args: any[]) {
    let event: EventName | undefined, node, calls: EventCallbacks | undefined, _events: EventName[]
    if (!(calls = this.callbacks)) {
      return this
    }
    if (typeof events === 'symbol') {
      _events = [events]
    } else {
      _events = events.split(Events.eventSplitter)
    }
    while ((event = _events.shift())) {
      if ((node = calls[event])) {
        const tail = node.tail
        while ((node = node.next) !== tail) {
          node.callback.apply(node.context || this, args)
        }
      }
    }
    return this
  }
}
