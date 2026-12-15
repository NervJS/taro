import { View, Text } from '@tarojs/components'
import sharedData from './data.json'
import './index.scss'

export default function AutoSharedBadge ({ consumer }) {
  return (
    <View className="auto-shared-badge">
      <Text className="auto-shared-badge-title">
        {sharedData.badge}（当前消费方：{consumer}）
      </Text>
      <Text className="auto-shared-badge-desc">{sharedData.desc}</Text>
    </View>
  )
}
