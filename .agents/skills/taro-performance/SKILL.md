---
name: taro-performance
description: Measure Taro build or runtime performance when investigating slow startup, watch rebuilds, bundle size, memory growth or excessive mini program updates. Use for controlled comparisons and profiling.
---

# Measure a Taro performance change

Select one user-visible workload. Record revision, machine, Node and bundler
versions, lockfile, [actual runner](../../COMPILER.md), framework, target,
fixture size and mode. Keep flags, source maps and minification identical.
Check output correctness before comparing speed.

## Define the measurement

- **Build** — Separate dependency installation and [workspace preparation](../../ARTIFACTS.md)
  from the application build. Measure process start to usable output.
  For a cold sample use a fresh fixture output and dedicated empty build
  cache. For a warm sample retain those caches and start a new process.
  Record any prebundle fallback. Do not clear shared caches.
- **Watch** — Use one live watcher. Wait for the initial build, then time
  the same edit through the rebuild callback and verify the emitted value.
  Repeat the edit to catch dropped dependencies. Close the watcher afterwards.
- **Bundle** — Compare emitted bytes by entry, shared chunk and subpackage.
  Account for duplicate modules and report maps and compressed sizes separately.
  For H5 check the files actually referenced by the entry HTML.
- **Runtime** — On the same page and input sequence count [setData](../../RUNTIME.md)
  calls, serialized bytes per context and time to the final callback.
  Compare repeated mount and unmount cycles for retained nodes. Distinguish
  host latency from JS work and report whether the host was simulated.

## Check the measurement boundary

After [Rspack preparation](../taro-rspack-validation/SKILL.md), this POSIX
smoke check times a real H5 fixture including test startup and teardown.

```sh
/usr/bin/time -p pnpm --filter @tarojs/rspack-runner run test:ci tests/h5.spec.ts -t 'router.mode=multi'
```

Use compiler start and finish timestamps inside the fixture for build-only
comparisons. For memory, specify whether the measurement is JS heap or
process RSS and whether it covers workers and the native bundler.

Alternate baseline and candidate samples under similar load. Separate
warmup, retain raw timings and compare medians and spread. If the difference
is within observed variation or only one revision is available, report the
measurements without claiming a speedup. Name the next trace to collect.

For a lower-is-better metric, use the [local performance report](../../maintenance/README.md#performance)
with the same workload and environment on both revisions. Choose the
threshold before measuring. Confirm any alert with a fresh run and a trace.

## Measure selected tests

From the repository root, explicitly choose 1–10 trusted, tracked test files
in packages using Vitest. This standalone command executes local test code and
package configuration. Never pipe report suggestions or untrusted paths into
it. Set `inputs` to an existing private directory outside the checkout.

```sh
node .agents/skills/taro-performance/scripts/measure-vitest.ts \
  packages/taro-runtime/tests/class.spec.ts packages/taro-runtime/tests/dom.spec.ts \
  > "$inputs/timings.json"
```

The script runs the workspace Vitest binary with the package as root and
JSON reporting. Each file runs in a fresh process once for warmup and three
more times for measurement. Wall time includes process startup and shutdown.
It stops on failure, timeout, mismatched files or inconsistent test counts.
Inspect `environment`, raw samples and spread before copying the `durations`
map of median seconds into [the planner budget](../../maintenance/docs/improvement.md#test-selection).
Remeasure after changes to the environment, tests or build inputs. These
numbers apply to individual runs without coverage or package script flags.
