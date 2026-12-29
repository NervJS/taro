---
applyTo: 'packages/jest-helper/**,tests/**,packages/*/__tests__/**,packages/*/src/**/__tests__/**,packages/*/test/**,packages/*/tests/**,packages/*/src/**/*.spec.*,packages/*/**/*.test.*,packages/*/integration/**,packages/*/vitest.config.ts,packages/*/jest.config.js,packages/*/jest.config.ts,crates/native_binding/__test__/**'
---

# Taro tests and fixtures

- Follow the [regression test guide](../../.agents/skills/taro-regression-test/SKILL.md).
  Reproduce the failure first and keep a working control. Assert the
  observable output or error that distinguishes the two cases.
- Use the owning package's runner and [build prerequisites](../../.agents/ARTIFACTS.md).
  Check aliases, mocks and imports from `dist`. The shared compiler helper
  under `tests/__tests__/utils` imports Webpack 5 directly.
- Use temporary paths for generated projects, close watchers and restore
  process state, spies and mocks. Run a neighboring case to detect leaks.
- Review snapshot changes against the intended behavior. Keep incidental
  bundles from Jest setup out of the patch. Report commands, case counts
  and any simulator, browser or device coverage gaps.
- For Jest helper changes, check resolver aliases from a consuming suite,
  deterministic sequencing and snapshot paths across operating systems.
