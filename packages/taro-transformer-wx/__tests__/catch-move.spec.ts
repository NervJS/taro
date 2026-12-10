import transform from '../src'
import { baseOptions, removeBackslashesSerializer } from './utils'

expect.addSnapshotSerializer(removeBackslashesSerializer)

jest.mock('node:fs', () => ({
  ...jest.requireActual('node:fs'), // 保留原始的其他函数
  appendFile: jest.fn(),
}))

describe('catchMove', () => {
  test('onTouchMove 与 catchMove={true} 同时使用时编译为 catchtouchmove（包括非内置组件）', () => {
    const originCode = `
      import Taro, { Component } from '@tarojs/taro'
      import { View, ScrollView } from '@tarojs/components'

      export default class Index extends Component {
        render () {
          return (
            <View>
              <Container catchMove={true} onTouchMove={() => {}}>a</Container>
              <View catchMove={true} onTouchMove={() => {}}>b</View>
              <View onTouchMove={() => {}}>c</View>
              <ScrollView catchMove={true} onTouchMove={() => {}}>d</ScrollView>
            </View>
          )
        }
      }
    `
    const { compressedTemplate } = transform({
      ...baseOptions,
      isNormal: false,
      code: originCode,
    })
    expect(compressedTemplate).toContain('catchtouchmove')
    // catchMove 仅作用于 View：ScrollView 不应因 catchMove 改变事件绑定名
    expect(compressedTemplate).toContain('<scroll-view catch-move="true" bindtouchmove=')
    // 未设置 catchMove 的 View 仍保持 bindtouchmove
    expect(compressedTemplate).toContain('<view bindtouchmove=')
  })
})
