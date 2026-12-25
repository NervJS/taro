import { Text, View } from '@tarojs/components'
import { SharedCheckbox } from 'mock-shared-ui'

import './PromoPopup.css'

export default function PromoPopup () {
  return (
    <View className="cart-promo-popup">
      <Text className="cart-promo-popup-title">业务源码异步弹窗（src/components/popups）</Text>
      <SharedCheckbox label="src 异步弹窗内复用的双侧共享三方库" />
    </View>
  )
}
