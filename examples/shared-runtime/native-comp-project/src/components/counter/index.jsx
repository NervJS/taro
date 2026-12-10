import { View, Text, Button, CustomWrapper } from '@tarojs/components'
import { useState } from 'react'
import './index.scss'

// 深层嵌套节点（超过 weapp 默认 baseLevel=16 层），运行时触发 base.wxml 回落到 <comp> 递归组件（comp.js）
function DeepNested ({ depth, children }) {
  if (depth <= 0) return children
  return (
    <View>
      <DeepNested depth={depth - 1}>{children}</DeepNested>
    </View>
  )
}

export default function Counter (props) {
  const [count, setCount] = useState(0)
  const [wrapperCount, setWrapperCount] = useState(0)
  const [deepCount, setDeepCount] = useState(0)
  const initial = Number(props.initial) || 0

  return (
    <View className="counter">
      <View className="header">
        <Text className="title">共享运行时 · native-component 示例</Text>
      </View>
      <View className="desc">
        <Text>
          本组件被独立编译为微信原生自定义组件,不再打包 Taro / React 运行时,
          与 pages 模式业务包共享同一份 shared-async-v1 异步核分包。
          下面的计数器验证 useState / setState 走的是共享全局 react 单例。
        </Text>
      </View>
      <View className="count-row">
        <Text className="count">count: {count + initial}</Text>
        <Button size="mini" onClick={() => setCount(c => c + 1)}>+1</Button>
      </View>

      {/* native-components 冷启动 usingComponents（custom-wrapper.js）场景验证 */}
      <CustomWrapper>
        <View style={{ marginTop: 16, padding: 10, background: '#eef6ff' }}>
          <Text style={{ fontSize: 13, fontWeight: 'bold' }}>CustomWrapper 测试（custom-wrapper.js）:</Text>
          <View className="count-row" style={{ marginTop: 8 }}>
            <Text className="count">wrapperCount: {wrapperCount}</Text>
            <Button size="mini" onClick={() => setWrapperCount(c => c + 1)}>+1</Button>
          </View>
        </View>
      </CustomWrapper>

      {/* 深层嵌套（20 层 View > 默认 baseLevel 16），触发 <comp> 递归组件（comp.js）实例化 */}
      <View style={{ marginTop: 16, padding: 10, background: '#f5f0ff' }}>
        <Text style={{ fontSize: 13, fontWeight: 'bold' }}>深层嵌套测试（触发 comp.js 递归组件）:</Text>
        <DeepNested depth={20}>
          <View className="count-row" style={{ marginTop: 8 }}>
            <Text className="count">deepCount (depth=20): {deepCount}</Text>
            <Button size="mini" onClick={() => setDeepCount(c => c + 1)}>+1</Button>
          </View>
        </DeepNested>
      </View>
    </View>
  )
}
