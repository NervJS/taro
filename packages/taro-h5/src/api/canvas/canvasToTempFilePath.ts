import Taro from '@tarojs/api'

import { findDOM } from '../../utils'
import { MethodHandler } from '../../utils/handler'

/**
 * 把当前画布指定区域的内容导出生成指定大小的图片。在 draw() 回调里调用该方法才能保证图片导出成功。
 */
export const canvasToTempFilePath: typeof Taro.canvasToTempFilePath = (options, inst) => {
  const { canvasId, fileType, quality, success, fail, complete } = options
  const handle = new MethodHandler({ name: 'canvasToTempFilePath', success, fail, complete })
  try {
    const el = findDOM(inst) as HTMLElement
    const canvas = el?.querySelector(`canvas[canvas-id="${canvasId}"]`) as HTMLCanvasElement
    if (!canvas) throw new Error(`canvas ${canvasId} is not available`)

    const output = getExportCanvas(canvas, options)
    const dataURL = output.toDataURL(`image/${(fileType === 'jpg' ? 'jpeg' : fileType) || 'png'}`, quality)
    return handle.success({
      tempFilePath: dataURL
    })
  } catch (e) {
    return handle.fail({
      errMsg: e.message
    })
  }
}

function getExportCanvas (canvas: HTMLCanvasElement, options: Taro.canvasToTempFilePath.Option) {
  const {
    x = 0, y = 0,
    width = canvas.width - x, height = canvas.height - y,
    destWidth = width, destHeight = height
  } = options

  if (![x, y].every(Number.isFinite) ||
      ![width, height, destWidth, destHeight].every(size => Number.isFinite(size) && size > 0)) {
    throw new Error('invalid canvas dimensions')
  }

  // Isolate the crop before scaling so interpolation cannot sample adjacent pixels.
  let source = canvas
  if (x !== 0 || y !== 0 || width !== canvas.width || height !== canvas.height) {
    const crop = createSurface(width, height)
    crop.ctx.drawImage(canvas, x, y, width, height, 0, 0, width, height)
    source = crop.canvas
  }
  if (destWidth === width && destHeight === height) return source

  const output = createSurface(destWidth, destHeight)
  output.ctx.drawImage(source, 0, 0, destWidth, destHeight)
  return output.canvas
}

function createSurface (width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  if (!canvas.width || !canvas.height) throw new Error('invalid canvas dimensions')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas context is not available')
  return { canvas, ctx }
}
