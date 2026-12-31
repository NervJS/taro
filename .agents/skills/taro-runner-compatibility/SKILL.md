---
name: taro-runner-compatibility
description: Compare Webpack 5, Vite and Rspack behavior in Taro. Use to investigate compiler differences, audit a shared change or update a runner compatibility tracker with reproducible evidence.
---

# Compare Taro runners

## Define the case

Start with one observable contract, such as the emitted Weapp page paths
for an independent subpackage. Record the revision, Taro and bundler versions,
fixture, framework, target and build mode. Use the same input while changing
`compiler` between `webpack5`, `vite` and `rspack`. Use separate output
directories or capture each result before the next build cleans it.

Check the effective config after hooks. An explicit `compiler.runner` can load
a different module from the one implied by `compiler.type`. Record that as a
separate case. Trace selection through `packages/taro-service/src/platform-plugin-base`
and check CLI guards before attributing a difference to a bundler.

## Collect evidence

Run from the repository root. On a fresh checkout use the
[workspace build](../../DEVELOPMENT.md#install-and-build) for all three runners.
The [Rspack setup](../taro-rspack-validation/SKILL.md) alone omits Vite,
Webpack 5 and the Jest helper.

For test commands, fixture setup, peer requirements and interpreting
skipped builds, see [comparison checks](references/comparison.md).
Use the same fixture and watch edits across implementations. Verify the
runner each case actually loads. Keep generated files out of the diff.

## Track the result

Use one row per feature, target, framework and mode. Record the revision
and exact commands alongside the table. Link each result to a test assertion,
observed output or explicit support restriction.

Use `verified`, `reproduced gap`, `unsupported by design`, `missing test`
or `unverified` per cell. Note any setup blocker. Track proposed extensions
separately from regressions. Mark a gap resolved only after rerunning the
original case and a previously working control.

Start with the [runner matrix](../../RUNNER_COMPATIBILITY.md). Keep mocked
module selection, CLI restrictions, emitted files and host execution in
separate rows. A successful guard check cannot verify a custom runner.

When updating an existing tracker, match its case keys, retain unrelated
entries and cite the new evidence for changed results. Return the proposed
update locally unless publication was requested.
