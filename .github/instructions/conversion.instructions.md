---
applyTo: 'packages/taro-cli-convertor/**,packages/taroize/**,packages/taro-with-weapp/**'
---

# Taro mini program conversion

- Trace the original WXML, WXSS, script and JSON through the converter
  into generated imports, event handlers and component registration.
  Keep test input intact by writing to a temporary destination.
- Pair a nested template or relative component reference with a simple
  control. Check generated paths and behavior alongside snapshot changes.
- For the Weapp adapter, verify props, setData and lifecycle order on a
  second instance. Check that state and callbacks stay instance-local.
