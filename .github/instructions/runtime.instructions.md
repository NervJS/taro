---
applyTo: 'packages/taro-extend/**,packages/taro-runtime/**,packages/taro-runtime-rn/**,packages/taro-platform-*/src/runtime.ts,packages/taro-platform-*/src/runtime/**,packages/taro-framework-*/src/runtime/**'
---

# Taro runtime changes

- Trace shared behavior from `packages/taro-runtime/src` to the affected
  framework or platform adapter. Keep platform globals behind the relevant
  environment checks. Verify the target where a native API is required.
- For DOM mutations, check parent and child links, text content and the
  updates observed by the rendering layer. For events, exercise removal
  during dispatch, propagation and cleanup across repeated mounts.
- The runtime Vitest config aliases workspace source and enables optional
  features. Check the consumer build separately when a change depends on
  feature flags, transpilation or the distributed module format.
- Run `pnpm --filter @tarojs/runtime test` with a relevant file such as
  `tests/event-dispatch-mutation.spec.ts`. For React Native changes, build
  `@tarojs/runtime-rn` and verify its React Native consumer separately.
- For the Zepto extension, check selector scope and delegated event
  removal against the Taro DOM. Use two independent element trees.
