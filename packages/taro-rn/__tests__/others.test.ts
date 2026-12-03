import { arrayBufferToBase64 } from '../src/lib/arrayBufferToBase64'
import { base64ToArrayBuffer } from '../src/lib/base64ToArrayBuffer'

const Taro = { base64ToArrayBuffer, arrayBufferToBase64 }

describe('base64 and arrayBuffer', () => {
  describe('arrayBufferToBase64', () => {
    test('能正常转换为base64', () => {
      const expectBase64 = 'CxZY'
      const arrayBuffer = new Uint8Array([11, 22, 88])
      const base64 = Taro.arrayBufferToBase64(arrayBuffer)
      expect(base64).toBe(expectBase64)
    })

    test('能正常转换 ArrayBuffer 为base64', () => {
      const arrayBuffer = new Uint8Array([65, 66, 67]).buffer
      expect(Taro.arrayBufferToBase64(arrayBuffer)).toBe('QUJD')
    })

    test('能按字节范围转换 DataView 为base64', () => {
      const bytes = new Uint8Array([0, 65, 66, 67, 0])
      const view = new DataView(bytes.buffer, 1, 3)
      expect(Taro.arrayBufferToBase64(view)).toBe('QUJD')
    })

    test('能按原始字节转换非字节类型化数组为base64', () => {
      const view = new Uint16Array([0x4141, 0x4242])
      expect(Taro.arrayBufferToBase64(view)).toBe('QUFCQg==')
    })
  })

  describe('base64ToArrayBuffer', () => {
    test('能正常转换为ArrayBuffer', () => {
      const base64 = 'CxZY'
      const arrayBuffer = Taro.base64ToArrayBuffer(base64)
      expect(arrayBuffer[0]).toBe(11)
      expect(arrayBuffer[1]).toBe(22)
      expect(arrayBuffer[2]).toBe(88)
    })
  })
})
