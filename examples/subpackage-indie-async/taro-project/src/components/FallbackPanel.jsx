import { View, Text } from '@tarojs/components'
import './FallbackPanel.scss'

export default function FallbackPanel () {
  return (
    <View className="fallback-panel">
      <Text className="fallback-title">FallbackPanel 组件（minChunks: 1 兜底）</Text>
      <Text className="fallback-desc">
        未配置任何 test 规则且仅由 Sub1 动态引入，由 minChunks: 1 自动兜底到 pages/fallback-async，避免漏回主包。
      </Text>
    </View>
  )
}
