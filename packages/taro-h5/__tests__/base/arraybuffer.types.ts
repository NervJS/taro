import Taro from '@tarojs/taro'

const bytes = new Uint8Array([65, 66, 67])
Taro.arrayBufferToBase64(bytes.buffer)

const view = new DataView(bytes.buffer, 1, 2)
// @ts-expect-error The shared mini-program API accepts ArrayBuffer only.
Taro.arrayBufferToBase64(view)
