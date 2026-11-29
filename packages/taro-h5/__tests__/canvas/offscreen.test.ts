import { createOffscreenCanvas } from '@tarojs/taro-h5'

describe('createOffscreenCanvas', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas')

  afterEach(() => {
    if (original) Object.defineProperty(globalThis, 'OffscreenCanvas', original)
    else Reflect.deleteProperty(globalThis, 'OffscreenCanvas')
    jest.restoreAllMocks()
  })

  it('keeps dimensions and context on the native canvas', () => {
    const context = {}
    const backing = { width: 0, height: 0, getContext: jest.fn().mockReturnValue(context) }
    const native = jest.fn().mockReturnValue(backing)
    Object.defineProperty(globalThis, 'OffscreenCanvas', { configurable: true, value: native })

    const canvas = createOffscreenCanvas({ type: '2d', width: 20, height: 10 })
    expect(native).toHaveBeenCalledWith(20, 10)
    expect(canvas.height).toBe(10)
    canvas.width = 30
    expect(backing.width).toBe(30)
    expect(canvas.getContext('webgl')).toBeNull()
    expect(canvas.getContext('2d')).toBe(context)
    expect(backing.getContext).toHaveBeenCalledTimes(2)
    expect(canvas.createImage()).toBeInstanceOf(HTMLImageElement)
  })

  it('falls back when the native canvas cannot provide the requested WebGL context', () => {
    const nativeContext = jest.fn().mockReturnValue(null)
    const native = jest.fn().mockImplementation(() => ({ getContext: nativeContext }))
    Object.defineProperty(globalThis, 'OffscreenCanvas', { configurable: true, value: native })
    const context = { clear: jest.fn() }
    const htmlContext = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as WebGLRenderingContext)
    const canvas = createOffscreenCanvas({ type: 'webgl', width: 40, height: 30 })
    expect(nativeContext).toHaveBeenCalledWith('webgl')
    expect(canvas.getContext('webgl')).toBe(context)
    expect(canvas.getContext('2d')).toBeNull()
    expect([canvas.width, canvas.height]).toEqual([40, 30])
    expect((htmlContext.mock.instances[0] as HTMLCanvasElement).isConnected).toBe(false)
  })

  it('falls back to a detached HTML canvas and defaults to WebGL', () => {
    Object.defineProperty(globalThis, 'OffscreenCanvas', { configurable: true, value: undefined })
    const getContext = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const canvas = createOffscreenCanvas({})
    expect([canvas.width, canvas.height]).toEqual([300, 150])
    expect(canvas.getContext('webgl')).toBeNull()
    expect(getContext).toHaveBeenCalledWith('webgl')
    expect((getContext.mock.instances[0] as HTMLCanvasElement).isConnected).toBe(false)
  })
})
