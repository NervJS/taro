import { canvasToTempFilePath } from '../../src/api/canvas/canvasToTempFilePath'
import * as utils from '../../src/utils'

describe('canvas export dimensions', () => {
  let source: HTMLCanvasElement
  const drawImage = jest.fn()

  beforeEach(() => {
    const root = document.createElement('div')
    source = document.createElement('canvas')
    source.setAttribute('canvas-id', 'test')
    root.appendChild(source)
    jest.spyOn(utils, 'findDOM').mockReturnValue(root)
    jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
    jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,test')
  })

  afterEach(() => {
    jest.restoreAllMocks()
    drawImage.mockClear()
  })

  test('crops and scales into a separate canvas before encoding', async () => {
    await canvasToTempFilePath({
      canvasId: 'test',
      x: 10,
      y: 20,
      width: 30,
      height: 40,
      destWidth: 60,
      destHeight: 80,
      fileType: 'jpg',
      quality: 0.7
    })
    expect(drawImage).toHaveBeenCalledWith(source, 10, 20, 30, 40, 0, 0, 60, 80)
    const encode = jest.mocked(HTMLCanvasElement.prototype.toDataURL)
    expect(encode.mock.contexts[0]).toMatchObject({ width: 60, height: 80 })
    expect(encode).toHaveBeenCalledWith('image/jpeg', 0.7)
    expect(source.width).toBe(300)
    expect(source.height).toBe(150)
  })

  test('defaults to the remaining source area and keeps unspecified dimensions', async () => {
    await canvasToTempFilePath({ canvasId: 'test', x: 10, y: 20, destHeight: 65 })
    expect(drawImage).toHaveBeenCalledWith(source, 10, 20, 290, 130, 0, 0, 290, 65)
  })

  test('rejects an empty output instead of exporting the entire source', async () => {
    await expect(canvasToTempFilePath({ canvasId: 'test', destWidth: 0 })).rejects.toMatchObject({
      errMsg: expect.stringContaining('canvasToTempFilePath:fail')
    })
    expect(source.toDataURL).not.toHaveBeenCalled()
  })
})
