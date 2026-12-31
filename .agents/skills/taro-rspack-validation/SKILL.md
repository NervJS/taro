---
name: taro-rspack-validation
description: Build and validate Taro's Rspack runner for H5 and mini programs. Use for runner regressions, CLI integration tests, and missing workspace outputs or SWC plugins in the Rspack suites.
---

# Validate Taro Rspack changes

Run commands from the repository root. Tests import compiled files and
launch the workspace CLI for React and Vue 3 mini program builds.

## Prepare the workspace

- On first use or after a lockfile change, follow the
  [install and build steps](../../DEVELOPMENT.md#install-and-build).
- With dependencies installed, run
  `bash .agents/skills/taro-rspack-validation/scripts/prepare.sh` after
  changes to shared packages, CLI, framework or platform plugins. Use the same
  command if Vitest fails to collect suites due to missing workspace output.
- If only the runner changed and prerequisites are built, run
  `pnpm --filter @tarojs/rspack-runner run build`. Test-only edits can
  reuse current outputs.
- For SWC source changes, [build local WASM](../../DEVELOPMENT.md#test-local-swc-changes)
  before testing. The bundled backups cover unchanged plugins.

## Run and interpret the suites

```sh
pnpm --filter @tarojs/rspack-runner run test:ci
```

For a focused rerun, append a file such as `tests/h5.spec.ts` or
`tests/mini-e2e.spec.ts` to the command. Use `mini-modes.spec.ts` for
build modes and prerendering, `mini-features.spec.ts` for configuration,
and `rspack-runner.spec.ts` for behavior shared across targets.

Report the exact command, test files and cases passed, failed or skipped,
and the first actionable error for failures. Distinguish collection failures
from failed assertions. The Weapp end-to-end checks run built bundles in a
simulated environment. Report any device checks separately.
