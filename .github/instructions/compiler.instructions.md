---
applyTo: 'packages/taro-webpack5-runner/**,packages/taro-vite-runner/**,packages/taro-rspack-runner/**,packages/taro-webpack5-prebundle/**,packages/taro-runner-utils/**,packages/taro-loader/**,packages/taro-helper/**,packages/taro-service/src/platform-plugin-base/**,packages/taro-cli/src/presets/commands/build.ts,packages/taro/types/compile/**,tests/__tests__/*runner*.spec.ts,tests/__tests__/mini-*.spec.ts,tests/__tests__/utils/compiler.ts'
---

# Taro compiler changes

- Trace the final config through CLI and framework hooks into the service.
  Cover string and object compiler forms, the default Webpack 5 fallback
  and explicit `compiler.runner` resolution. Keep public options in sync
  with `packages/taro/types/compile`.
- Keep bundler-specific APIs in their owning runner. When changing shared
  code, use the [runner comparison skill](../../.agents/skills/taro-runner-compatibility/SKILL.md)
  to verify another consumer with the same input.
- Check emitted assets for the affected target. For mini programs, resolve
  page and component references relative to their package roots. For H5,
  verify HTML entry links and script or style URLs. For watch changes, test
  two successive edits after the initial build. Check emitted contents
  and removal of stale references after a rename or deletion.
- Rebuild changed dependencies before testing compiled consumers. For Rspack,
  use the [validation skill](../../.agents/skills/taro-rspack-validation/SKILL.md).
  Inspect snapshot differences against the intended behavior before updating them.
