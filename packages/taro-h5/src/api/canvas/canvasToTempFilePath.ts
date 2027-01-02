import Taro from '@tarojs/api'

import { findDOM } from '../../utils'
import { MethodHandler } from '../../utils/handler'

/**
 * 把当前画布指定区域的内容导出生成指定大小的图片。在 draw() 回调里调用该方法才能保证图片导出成功。
 * @todo 暂未支持尺寸相关功能
 */
export const canvasToTempFilePath: typeof Taro.canvasToTempFilePath = (options, inst) => {
  const { canvasId, fileType, quality, success, fail, complete } = options
  const handle = new MethodHandler({ name: 'canvasToTempFilePath', success, fail, complete })
  try {
    let canvas = options.canvas as unknown as HTMLCanvasElement | undefined
    if (canvas === undefined) {
      const el = findDOM(inst) as HTMLElement
      canvas = el?.querySelector<HTMLCanvasElement>(`canvas[canvas-id="${canvasId}"]`) ?? undefined
    } else if (typeof canvas?.toDataURL !== 'function') {
      throw new Error('invalid canvas')
    }
    if (!canvas) throw new Error(`canvas ${canvasId} is not available`)

    const dataURL = canvas.toDataURL(`image/${(fileType === 'jpg' ? 'jpeg' : fileType) || 'png'}`, quality)
    return handle.success({
      tempFilePath: dataURL
    })
  } catch (e) {
    return handle.fail({
      errMsg: e.message
    })
  }
}
