import * as Taro from '@tarojs/taro-h5'

describe('base64 and arrayBuffer', () => {
  describe('arrayBufferToBase64', () => {
    test('should convert an ArrayBuffer to base64', () => {
      const arrayBuffer = new Uint8Array([65, 66, 67]).buffer
      const base64 = Taro.arrayBufferToBase64(arrayBuffer)
      expect(base64).toBe('QUJD')
    })

    test('should convert an empty ArrayBuffer to an empty string', () => {
      expect(Taro.arrayBufferToBase64(new ArrayBuffer(0))).toBe('')
    })

    test('should convert a typed array view using its byte range', () => {
      const bytes = new Uint8Array([0, 65, 66, 67, 0])
      const view = bytes.subarray(1, 4)
      expect(Taro.arrayBufferToBase64(view)).toBe('QUJD')
    })

    test('should convert a DataView using its byte range', () => {
      const bytes = new Uint8Array([0, 65, 66, 67, 0])
      const view = new DataView(bytes.buffer, 1, 3)
      expect(Taro.arrayBufferToBase64(view)).toBe('QUJD')
    })

    test('should convert a large ArrayBuffer', () => {
      const bytes = new Uint8Array(100000)
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = i % 256
      }

      const base64 = Taro.arrayBufferToBase64(bytes.buffer)
      expect(base64).toHaveLength(Math.ceil(bytes.length / 3) * 4)
      expect(new Uint8Array(Taro.base64ToArrayBuffer(base64))).toEqual(bytes)
    })
  })

  describe('base64ToArrayBuffer', () => {
    test('should convert base64 to arraybuffer', () => {
      const base64 = 'CxYh'
      const arrayBuffer = Taro.base64ToArrayBuffer(base64)
      const initBuffer = new Uint8Array(arrayBuffer)
      expect(initBuffer[0]).toBe(11)
      expect(initBuffer[1]).toBe(22)
      expect(initBuffer[2]).toBe(33)
    })

    test('should round-trip arraybuffer content', () => {
      const bytes = new Uint8Array([0, 1, 2, 127, 128, 255])
      const base64 = Taro.arrayBufferToBase64(bytes.buffer)
      const arrayBuffer = Taro.base64ToArrayBuffer(base64)
      expect(new Uint8Array(arrayBuffer)).toEqual(bytes)
    })
  })
})
