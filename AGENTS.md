# Working on Taro

Run workspace commands from the repository root. Use the toolchain and
build order in [Development](.agents/DEVELOPMENT.md). See
[CONTRIBUTING.md](CONTRIBUTING.md) for contribution conventions.
Use the [agent guide](.agents/README.md) to select roles, skills and local
reports for a task or changed paths. See the [Copilot guide](.agents/COPILOT.md)
for GitHub review settings and maintenance prompts.

## Find the owning package

- Start with the [architecture](.agents/ARCHITECTURE.md) for the command-to-page
  flow. Follow [compiler selection](.agents/COMPILER.md), [platform APIs](.agents/PLATFORM.md)
  or [runtime updates](.agents/RUNTIME.md) for the affected layer.
- For native code, distinguish the [Node binding and SWC plugins](.agents/BINDING.md).
  Check [build artifacts](.agents/ARTIFACTS.md) when tests load stale or missing files.
- Project commands and templates live in `packages/taro-cli`. For project
  generation, trace the call through `crates/native_binding` to `crates/taro_init`.
- `packages/taro-service/src/platform-plugin-base` selects the H5 or mini
  program runner. Preserve explicit `compiler.runner` overrides when changing
  defaults. Check the other runners when editing shared behavior in
  `packages/taro-runner-utils`, `packages/taro-helper` or `packages/taro-loader`.
- Check `packages/taro-framework-*` for React or Vue integration and
  `packages/taro-platform-*` for target-specific behavior. Shared DOM and
  event behavior lives in `packages/taro-runtime`.

## Validate the change

- For a bug report, use the [issue reproduction skill](.agents/skills/taro-issue-reproduction/SKILL.md).
  For compiler differences, use the [runner comparison skill](.agents/skills/taro-runner-compatibility/SKILL.md).
- Protect a fix with a [regression test](.agents/skills/taro-regression-test/SKILL.md).
  For recurring failures, inspect [defect history](.agents/skills/taro-defect-hotspots/SKILL.md).
- For cross-platform API claims, [audit the implementation](.agents/skills/taro-platform-api-audit/SKILL.md).
  For speed, size or memory claims, [measure the workload](.agents/skills/taro-performance/SKILL.md).
- Build the packages consumed by the affected tests. For Rspack, follow the
  [validation skill](.agents/skills/taro-rspack-validation/SKILL.md).
- Reproduce fixes on the affected framework and target. For shared changes,
  check a second consumer and explain any coverage gaps.
- Edit sources and review the diff after building. Keep generated bundles,
  native binaries and incidental API definition changes out of patches.
  Update the lockfile with pnpm when dependencies change.
- Use the [PR template](.github/PULL_REQUEST_TEMPLATE.md). Include the cause
  of a regression, affected targets, commands run and observed results.
