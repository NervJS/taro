import { Server } from 'mock-socket'

import { connectSocket } from '../../src/api/network/websocket'

import type { SocketTask } from '../../src/api/network/websocket/socketTask'

describe('websocket connection cleanup', () => {
  let server: Server
  let tasks: SocketTask[]

  beforeEach(() => {
    tasks = []
    server = new Server('wss://localhost:8090')
  })

  afterEach(() => {
    tasks.forEach(task => task.close())
    server.stop()
  })

  const connect = async () => {
    const task = await connectSocket({ url: 'wss://localhost:8090' }) as SocketTask
    tasks.push(task)
    await new Promise(resolve => task.ws.addEventListener('open', resolve))
    return task
  }

  const closeFromServer = async (task: SocketTask) => {
    const closed = new Promise(resolve => task.ws.addEventListener('close', resolve))
    server.clients()[0].close()
    await closed
  }

  test.each([1000, 4001, 1006])('reports server close code %i and reason', async code => {
    const task = await connect()
    const closed = new Promise(resolve => task.onClose(resolve))
    server.close({ code, reason: 'done' })
    await expect(closed).resolves.toEqual({ code, reason: 'done' })
  })

  test('a rejected close keeps the connection active and reports failure once', async () => {
    for (let i = 0; i < 5; i++) await connect()
    const fail = jest.fn()
    const complete = jest.fn()
    const success = jest.fn()
    jest.spyOn(tasks[0].ws, 'close').mockImplementationOnce(() => {
      throw new DOMException('Invalid close code', 'InvalidAccessError')
    })
    const result = { errMsg: 'closeSocket:fail Invalid close code' }
    await expect(tasks[0].close({ code: 100, fail, complete, success })).rejects.toEqual(result)
    expect(fail).toHaveBeenCalledTimes(1)
    expect(fail).toHaveBeenCalledWith(result)
    expect(complete).toHaveBeenCalledTimes(1)
    expect(complete).toHaveBeenCalledWith(result)
    expect(success).not.toHaveBeenCalled()
    await expect(connectSocket({ url: 'wss://localhost:8090' })).rejects.toMatchObject({
      errMsg: expect.stringContaining('5')
    })
  })

  test('server closes release slots without a business onClose callback', async () => {
    for (let i = 0; i < 6; i++) {
      const task = await connect()
      await closeFromServer(task)
    }
    expect(tasks).toHaveLength(6)
  })

  test('registering an onClose callback preserves internal cleanup', async () => {
    const callback = jest.fn()
    for (let i = 0; i < 6; i++) {
      const task = await connect()
      task.onClose(callback)
      await closeFromServer(task)
    }
    expect(callback).toHaveBeenCalledTimes(6)
  })

  test('active connections still count towards the limit after a server close', async () => {
    for (let i = 0; i < 5; i++) await connect()
    await closeFromServer(tasks[0])
    await connect()
    await expect(connectSocket({ url: 'wss://localhost:8090' })).rejects.toMatchObject({
      errMsg: expect.stringContaining('5')
    })
  })
})
