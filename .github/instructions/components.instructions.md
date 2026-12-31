---
applyTo: 'packages/taro-components/**,packages/taro-components-react/**,packages/taro-components-advanced/**,packages/taro-components-rn/**,packages/taro-components-library-*/**'
---

# Taro components

- Identify the implementation selected by the target and framework. Trace
  a public prop through the wrapper to the rendered element or native view.
  Keep Stencil changes in source and inspect generated declarations separately.
- Check initial defaults, a controlled update and an explicit reset. For an
  event, assert its payload and dispatch count after unmount and remount.
- For virtual lists, scroll past a recycled row and change the data. Check
  visible keys, offsets and callbacks after the update.
- Report which renderer ran. Verify layout, focus and gestures on the
  relevant host when a DOM or React Native mock cannot exercise them.
