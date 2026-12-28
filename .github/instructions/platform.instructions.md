---
applyTo: 'packages/taro-platform-*/**,packages/taro-api/**,packages/shared/src/native-apis.ts,packages/taro/index.js'
---

# Taro platform plugins and native APIs

- Trace [platform registration](../../.agents/PLATFORM.md) through the
  program, template and runtime entry. Check the host global, file extensions
  and generated page or component references for the actual adapter.
- For an API change, follow the [platform audit](../../.agents/skills/taro-platform-api-audit/SKILL.md).
  Check public types, exposure, host option translation, callbacks, promises
  and errors. Record capability checks separately from successful calls.
- Keep host exceptions in the adapter. When changing shared wrappers,
  exercise a second host and include the missing-API path.
- Report whether the result came from emitted files, a mock, a simulator
  or a device. Check host-specific behavior on the target before claiming it.
