---
applyTo: 'packages/taro-rn/**,packages/taro-rn-*/**,packages/taro-runtime-rn/**,packages/taro-components-rn/**,packages/taro-router-rn/**,packages/css-to-react-native/**,packages/babel-plugin-transform-react-jsx-to-rn-stylesheet/**'
---

# Taro React Native

- For a resolution failure, trace the RN runner options through
  `taro-rn-supporter` to the resolved file. Compare a platform-specific
  module with the fallback and check which transformer receives it.
- For styles, follow the JSX binding and converted declarations through to
  the native style value. Test units, overrides and an unsupported property.
- For a native API, check availability and rejection as well as the result.
  For navigation, check listeners and cleanup after returning to the screen.
  Record iOS and Android evidence separately, including any mocked bridge.
