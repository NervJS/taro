---
applyTo: 'packages/*/types/**/*.d.ts,packages/*/src/types/**/*.d.ts,tests/types/**'
---

# Taro TypeScript declarations

- Trace the public import to its declaration entry. Check references and
  module augmentation in `packages/taro/types/index.d.ts` and the relevant
  API, component or compiler declarations. Edit the source of generated types.
- Match optional fields, overloads, callback arguments and promise results
  to the implementation. Verify target-specific availability through the
  [API audit](../../.agents/skills/taro-platform-api-audit/SKILL.md).
- Add a consumer in [tests/types](../../tests/types) and run
  `pnpm exec tsc -p .agents/maintenance/tsconfig.types.json`. This checks consumer calls with strict
  types and skips declaration internals. Check the owning package separately.
  Include a previously valid call and the new case. Use `@ts-expect-error`
  for a rejected input and verify that the directive guards the intended error.
- For compiler options, compare the declaration with normalization and
  [runner selection](../../.agents/COMPILER.md). Type acceptance alone
  cannot establish support in a particular runner.
