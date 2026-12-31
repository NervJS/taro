import { window } from '@tarojs/runtime'
import { request, RequestTask } from '@tarojs/taro'

import { XMLHttpRequest, XMLHttpRequestEvent } from '../../dist/runtime'

jest.mock('@tarojs/taro', () => {
  return {
    request: jest.fn(),
  }
})

const requestMock = jest.mocked(request)

describe('XMLHttpRequest', () => {
  it('大写header key', async () => {
    const data = 'success'
    // 模拟实现 request 函数
    requestMock.mockImplementation((opt) => {
      if (opt.success) {
        const header = { 'Content-Length': data.length.toString() }
        opt.success({ data: data as any, header, statusCode: 200, errMsg: '' })
      }
      if (opt.complete) {
        opt.complete({ errMsg: '' })
      }
      return {} as RequestTask<any>
    })
    // 发起请求
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'localhost')
    const req = new Promise<XMLHttpRequestEvent>((resolve, reject) => {
      xhr.addEventListener('load', resolve)
      xhr.addEventListener('error', reject)
    })
    xhr.send('')
    await req
    // 检查是否能正常读取大写的header
    expect(xhr.status).toBe(200)
    expect(data.length).toBeGreaterThan(0)
    expect(xhr.getResponseHeader('Content-length')).toBe(data.length.toString())
    expect(xhr.getResponseHeader('content-length')).toBe(data.length.toString())
    expect(xhr.getResponseHeader('Content-Length')).toBe(data.length.toString())
  })
  it('小写header key', async () => {
    const data = 'success'
    // 模拟实现 request 函数
    requestMock.mockImplementation((opt) => {
      if (opt.success) {
        const header = { 'content-length': data.length.toString() }
        opt.success({ data: data as any, header, statusCode: 200, errMsg: '' })
      }
      if (opt.complete) {
        opt.complete({ errMsg: '' })
      }
      return {} as RequestTask<any>
    })
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'localhost')
    const req = new Promise<XMLHttpRequestEvent>((resolve, reject) => {
      xhr.addEventListener('load', resolve)
      xhr.addEventListener('error', reject)
    })
    xhr.send('')
    await req
    // 检查是否能成功读取小写的header
    expect(xhr.status).toBe(200)
    expect(xhr.responseText).toBe(data)
    expect(xhr.getResponseHeader('Content-length')).toBe(data.length.toString())
    expect(xhr.getResponseHeader('content-length')).toBe(data.length.toString())
    expect(xhr.getResponseHeader('Content-Length')).toBe(data.length.toString())
  })

  it('set-cookie', async () => {
    const data = 'success'
    // 模拟实现 request 函数
    requestMock.mockImplementation((opt) => {
      if (opt.success) {
        const header = { 'set-cookie': 'aaa=bbb; domain=taro.com' }
        opt.success({ data: data as any, header, statusCode: 200, errMsg: '' })
      }
      if (opt.complete) {
        opt.complete({ errMsg: '' })
      }
      return {} as RequestTask<any>
    })
    // 发送一个请求
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'localhost')
    const req = new Promise<XMLHttpRequestEvent>((resolve, reject) => {
      xhr.addEventListener('load', resolve)
      xhr.addEventListener('error', reject)
    })
    // 在发送请求之前cookie为空
    expect(window.document.cookie.length).toBe(0)
    xhr.send('')
    // 等待请求加载完成
    await req
    // 检查是否能读取set-cookie
    expect(window.document.cookie.length).not.toBe(0)
  })

  describe('响应体为空', () => {
    function mockResponse (data: any, statusCode = 200) {
      requestMock.mockImplementation((opt) => {
        opt.success?.({ data, header: {}, statusCode, errMsg: '' })
        opt.complete?.({ errMsg: '' })
        return {} as RequestTask<any>
      })
    }

    function send (method: string, responseType = '') {
      const xhr = new XMLHttpRequest()
      const events: string[] = []
      const responses: any[] = []
      xhr.responseType = responseType
      xhr.open(method, 'localhost')
      xhr.onreadystatechange = () => events.push(`readystatechange:${xhr.readyState}`)
      xhr.onloadstart = () => events.push('loadstart')
      xhr.onload = () => {
        events.push('load')
        responses.push(xhr.response)
      }
      xhr.onloadend = () => events.push('loadend')
      xhr.addEventListener('load', () => events.push('load listener'))
      xhr.send('')
      return { xhr, events, responses }
    }

    it.each([
      ['DELETE', 204, ''],
      ['HEAD', 200, undefined],
      ['POST', 500, null],
    ])('%s %i 仍触发 load，且不进入 LOADING', (method, statusCode, data) => {
      mockResponse(data, statusCode)
      const { xhr, events, responses } = send(method)

      expect(events).toEqual([
        'readystatechange:2',
        'loadstart',
        'readystatechange:4',
        'load listener',
        'load',
        'loadend',
      ])
      expect(xhr.status).toBe(statusCode)
      expect(responses).toEqual([''])
      expect(xhr.responseText).toBe('')
    })

    it('非文本类型的 response 为 null', () => {
      mockResponse('', 204)
      expect(send('GET', 'json').responses).toEqual([null])
    })

    it.each([0, false])('JSON 响应 %s 不视为空', (data) => {
      mockResponse(data)
      const { events, responses } = send('GET', 'json')
      expect(events).toContain('readystatechange:3')
      expect(responses).toEqual([data])
    })
  })

  it('HEAD 响应的 loaded 为 0，total 取自 content-length', () => {
    requestMock.mockImplementation((opt) => {
      opt.success?.({ data: '' as any, header: { 'Content-Length': '1024' }, statusCode: 200, errMsg: '' })
      opt.complete?.({ errMsg: '' })
      return {} as RequestTask<any>
    })
    const progress: Record<string, number[]> = {}
    const xhr = new XMLHttpRequest()
    xhr.open('HEAD', 'localhost')
    xhr.onloadstart = (e) => { progress.loadstart = [e.loaded, e.total] }
    xhr.onload = (e) => { progress.load = [e.loaded, e.total] }
    xhr.onloadend = (e) => { progress.loadend = [e.loaded, e.total] }
    xhr.send('')

    expect(progress).toEqual({ loadstart: [0, 0], load: [0, 1024], loadend: [0, 1024] })
  })

  it.each([[204, ''], [200, 'success']])('%i 响应的 onload 中复用实例，abort 能取消新请求', (statusCode, data) => {
    const requests: any[] = []
    requestMock.mockImplementation((opt) => {
      const task = { abort: jest.fn() }
      requests.push({ opt, task })
      return task as any
    })
    const xhr = new XMLHttpRequest()
    const onloadend = jest.fn()
    xhr.onloadend = onloadend
    xhr.onload = () => {
      xhr.onload = null
      xhr.open('GET', 'localhost/second')
      xhr.send('')
    }
    xhr.open('GET', 'localhost/first')
    xhr.send('')
    requests[0].opt.success({ data, header: {}, statusCode, errMsg: '' })
    requests[0].opt.complete({ errMsg: '' })

    expect(requests).toHaveLength(2)
    expect(onloadend).toHaveBeenCalledTimes(1)
    expect(xhr.readyState).toBe(XMLHttpRequest.OPENED)
    xhr.abort()
    expect(requests[1].task.abort).toHaveBeenCalledTimes(1)
  })

  it.each([[204, ''], [200, 'first']])('%i 响应的 readystatechange 中复用实例，新请求的 load、loadend 只触发一次', (statusCode, data) => {
    const requests: any[] = []
    requestMock.mockImplementation((opt) => {
      requests.push(opt)
      return {} as RequestTask<any>
    })
    const xhr = new XMLHttpRequest()
    const events: any[] = []
    xhr.onreadystatechange = () => {
      if (xhr.readyState !== XMLHttpRequest.DONE) return
      xhr.onreadystatechange = null
      xhr.open('GET', 'localhost/second')
      xhr.onload = () => events.push(['load', xhr.status, xhr.response])
      xhr.onloadend = () => events.push(['loadend', xhr.status, xhr.response])
      xhr.send('')
    }
    xhr.open('GET', 'localhost/first')
    xhr.send('')
    requests[0].success({ data, header: {}, statusCode, errMsg: '' })
    requests[0].complete({ errMsg: '' })
    expect(requests).toHaveLength(2)
    expect(events).toEqual([])

    requests[1].success({ data: 'second', header: {}, statusCode: 200, errMsg: '' })
    requests[1].complete({ errMsg: '' })
    expect(events).toEqual([['load', 200, 'second'], ['loadend', 200, 'second']])
  })

  it('已完成请求的超时定时器不影响 onload 中发起的新请求', () => {
    jest.useFakeTimers()
    try {
      const requests: any[] = []
      requestMock.mockImplementation((opt) => {
        const task = { abort: jest.fn() }
        requests.push({ opt, task })
        return task as any
      })
      const xhr = new XMLHttpRequest()
      const ontimeout = jest.fn()
      xhr.timeout = 100
      xhr.ontimeout = ontimeout
      xhr.onload = () => {
        xhr.onload = null
        xhr.timeout = 200
        xhr.open('GET', 'localhost/second')
        xhr.send('')
      }
      xhr.open('GET', 'localhost/first')
      xhr.send('')
      jest.advanceTimersByTime(20)
      requests[0].opt.success({ data: 'success', header: {}, statusCode: 200, errMsg: '' })
      requests[0].opt.complete({ errMsg: '' })

      jest.advanceTimersByTime(199)
      expect(requests[1].task.abort).not.toHaveBeenCalled()
      expect(ontimeout).not.toHaveBeenCalled()
      jest.advanceTimersByTime(1)
      expect(requests[1].task.abort).toHaveBeenCalledTimes(1)
      expect(ontimeout).toHaveBeenCalledTimes(1)
    } finally {
      jest.useRealTimers()
    }
  })
})
