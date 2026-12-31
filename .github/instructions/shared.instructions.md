---
applyTo: 'packages/shared/**'
---

# Taro shared exports

- Follow the changed export through `packages/shared/src/index.ts` to its
  callers. Check two consumers when a constant or hook crosses build and
  runtime boundaries. Keep host globals out of shared module initialization.
- For component metadata or shortcuts, compare emitted template keys with
  the data the runtime sends. For hooks and events, check callback order,
  removal during dispatch and a second invocation.
- Run `pnpm --filter @tarojs/shared test` and rebuild the package before
  testing a consumer that resolves compiled output.
