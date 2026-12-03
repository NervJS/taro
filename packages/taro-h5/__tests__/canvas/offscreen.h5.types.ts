import Taro from '@tarojs/taro'

import type {} from '../../types/h5'

export async function drawWithPublicApi (url: string) {
  const canvas = Taro.createOffscreenCanvas({ type: '2d', width: 300, height: 150 })
  const context = canvas.getContext('2d')
  // @ts-expect-error H5 contexts can be unavailable.
  context.clearRect(0, 0, 300, 150)
  if (!context) return
  const image = canvas.createImage()
  image.onload = null
  image.onerror = null
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = reject
    image.src = url
  })
  context.clearRect(0, 0, 300, 150)
  context.drawImage(image, 0, 0)
  return context.getImageData(0, 0, 300, 150)
}
const gl = Taro.createOffscreenCanvas({ type: 'webgl' }).getContext('webgl')
if (gl) gl.clear(gl.COLOR_BUFFER_BIT)
