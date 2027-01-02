import { canvasToTempFilePath } from '../../src/api/canvas/canvasToTempFilePath'
import * as utils from '../../src/utils'

import type Taro from '@tarojs/api'

describe('canvas instance export', () => {
  afterEach(() => jest.restoreAllMocks())

  test.each([undefined, 'other'])('uses the supplied canvas without looking up id %s', async canvasId => {
    const node = document.createElement('canvas')
    const canvas = node as unknown as Taro.Canvas
    const findDOM = jest.spyOn(utils, 'findDOM').mockReturnValue(undefined)
    const encode = jest.spyOn(node, 'toDataURL').mockReturnValue('data:image/jpeg;base64,test')
    const success = jest.fn()
    const complete = jest.fn()
    const result = await canvasToTempFilePath({ canvas, canvasId, fileType: 'jpg', quality: 0.8, success, complete })
    expect(result.tempFilePath).toBe('data:image/jpeg;base64,test')
    expect(findDOM).not.toHaveBeenCalled()
    expect(encode).toHaveBeenCalledWith('image/jpeg', 0.8)
    expect(success).toHaveBeenCalledWith(result)
    expect(complete).toHaveBeenCalledTimes(1)
  })

  test('reports an invalid canvas through fail and complete', async () => {
    const fail = jest.fn()
    const complete = jest.fn()
    await canvasToTempFilePath({ canvas: {} as Taro.Canvas, fail, complete })
    expect(fail).toHaveBeenCalledWith({ errMsg: 'canvasToTempFilePath:fail invalid canvas' })
    expect(complete).toHaveBeenCalledTimes(1)
  })
})
