import { useCallback, useState } from 'react'
import { Button, Text, View } from '@tarojs/components'
import { SharedCheckbox } from 'mock-shared-ui'

import './index.css'

export default function CartMain (props) {
  const [PromoPopup, setPromoPopup] = useState(null)
  const [NpmPopup, setNpmPopup] = useState(null)
  const [errorMsg, setErrorMsg] = useState('')

  const loadPromoPopup = useCallback(async () => {
    try {
      setErrorMsg('')
      const mod = await import('../../components/popups/PromoPopup')
      setPromoPopup(() => mod.default)
    } catch (err) {
      setErrorMsg(`加载 src 弹窗失败: ${(err && err.errMsg) || (err && err.message) || String(err)}`)
    }
  }, [])

  const loadNpmPopup = useCallback(async () => {
    try {
      setErrorMsg('')
      const mod = await import('mock-cart-popup')
      setNpmPopup(() => mod.default)
    } catch (err) {
      setErrorMsg(`加载 npm 弹窗失败: ${(err && err.errMsg) || (err && err.message) || String(err)}`)
    }
  }, [])

  return (
    <View className="cart-main-card">
      <Text className="cart-main-title">购物车 Taro 组件（场景：{props.scene || '默认'}）</Text>
      <SharedCheckbox label="购物车同步组件内使用的共享三方库" />
      <View className="cart-main-actions">
        <Button size="mini" type="primary" onClick={loadPromoPopup}>加载 src 异步弹窗</Button>
        <Button size="mini" onClick={loadNpmPopup}>加载 npm 异步弹窗</Button>
      </View>
      {errorMsg ? <Text className="cart-main-error">{errorMsg}</Text> : null}
      {PromoPopup ? <PromoPopup /> : null}
      {NpmPopup ? <NpmPopup /> : null}
    </View>
  )
}
