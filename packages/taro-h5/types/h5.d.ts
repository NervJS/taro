import Taro from '@tarojs/taro'

import type { H5OffscreenCanvas } from './canvas'

/** Opt in through the H5 tsconfig's types or a triple-slash reference. */
declare module '@tarojs/taro' {
  interface TaroStatic {
    createOffscreenCanvas(options: Taro.createOffscreenCanvas.Option): H5OffscreenCanvas
  }
}
