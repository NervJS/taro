---
applyTo: 'packages/babel-preset-taro/**,packages/babel-plugin-*/**,packages/postcss-*/**,packages/taro-transformer-wx/**'
---

# Taro source transforms

- Reproduce with a small input and the preset or plugin options selected
  by the consumer. Trace plugin order when another transform reads the output.
- For JS or JSX, check local bindings and renamed imports. Verify evaluation
  order and side effects when moving expressions or injecting helpers.
- For CSS, compare matching and excluded declarations, including values
  inside URLs or custom properties. Check units and platform options.
- Assert the emitted code or styles and include an input that should pass
  through unchanged. Verify the result in a consuming build for preset changes.
