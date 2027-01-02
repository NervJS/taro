import Taro from '@tarojs/api'
import { isFunction } from '@tarojs/shared'

export class SocketTask {
  ws: WebSocket
  CONNECTING: number
  OPEN: number
  CLOSING: number
  CLOSED: number
  closeDetail?: { code: any, reason: any }
  _destroyWhenClose?: () => void

  constructor (url, protocols) {
    if (protocols && protocols.length) {
      this.ws = new WebSocket(url, protocols)
    } else {
      this.ws = new WebSocket(url)
    }
    this.ws.addEventListener('close', () => {
      this._destroyWhenClose && this._destroyWhenClose()
    })
    this.CONNECTING = 0
    this.OPEN = 1
    this.CLOSING = 2
    this.CLOSED = 3
  }

  get readyState () {
    return this.ws.readyState
  }

  send (opts: Partial<Taro.SocketTask.SendOption> = {}) {
    if (typeof opts !== 'object' || !opts) opts = {}

    const { data = '', success, fail, complete } = opts

    if (this.readyState !== 1) {
      const res = { errMsg: 'SocketTask.send:fail SocketTask.readState is not OPEN' }
      console.error(res.errMsg)
      isFunction(fail) && fail(res)
      isFunction(complete) && complete(res)
      return Promise.reject(res)
    }

    this.ws.send(data)

    const res = { errMsg: 'sendSocketMessage:ok' }
    isFunction(success) && success(res)
    isFunction(complete) && complete(res)
    return Promise.resolve(res)
  }

  close (opts: Partial<Taro.SocketTask.CloseOption> = {}) {
    if (typeof opts !== 'object' || !opts) opts = {}

    const {
      code = 1000,
      reason,
      fail,
      success,
      complete
    } = opts

    const previous = this.closeDetail
    this.closeDetail = { code, reason: reason ?? 'server complete,close' }
    try {
      if (opts.code === undefined && reason === undefined) {
        this.ws.close()
      } else {
        this.ws.close(code, reason)
      }
    } catch (error) {
      this.closeDetail = previous
      const res = { errMsg: 'closeSocket:fail ' + error.message }
      isFunction(fail) && fail(res)
      isFunction(complete) && complete(res)
      return Promise.reject(res)
    }
    this._destroyWhenClose && this._destroyWhenClose()

    const res = { errMsg: 'closeSocket:ok' }
    isFunction(success) && success(res)
    isFunction(complete) && complete(res)
    return Promise.resolve(res)
  }

  onOpen (func) {
    this.ws.onopen = func
  }

  onMessage (func) {
    this.ws.onmessage = func
  }

  onClose (func) {
    this.ws.onclose = ({ code, reason }) => {
      func(this.closeDetail || { code, reason })
    }
  }

  onError (func) {
    this.ws.onerror = func
  }
}
