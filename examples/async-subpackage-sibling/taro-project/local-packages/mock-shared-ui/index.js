import React from 'react'
import { View, Text } from '@tarojs/components'

export function SharedCheckbox ({ label }) {
  return React.createElement(
    View,
    { style: { padding: '8px 12px', background: '#f0f7ff', borderRadius: '6px', marginTop: '8px' } },
    React.createElement(Text, { style: { fontSize: '13px', color: '#1677ff' } }, `[SharedUI] ${label}`)
  )
}
