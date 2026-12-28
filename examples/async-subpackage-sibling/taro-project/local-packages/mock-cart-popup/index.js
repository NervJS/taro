import React from 'react'
import { View, Text } from '@tarojs/components'
import { SharedCheckbox } from 'mock-shared-ui'
import './index.css'

export default function MockCartPopup () {
  return React.createElement(
    View,
    { className: 'mock-cart-popup' },
    React.createElement(Text, { className: 'mock-cart-popup-title' }, '跨团队 npm 异步弹窗（node_modules）'),
    React.createElement(SharedCheckbox, { label: 'npm 异步弹窗内复用的双侧共享三方库' })
  )
}
