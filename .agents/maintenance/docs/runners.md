# Compare runner results

Run from the repository root with redacted local input. The command reads
JSON from a file or standard input and never launches a compiler.

```sh
node .agents/maintenance/src/report.ts runners "$inputs/runners.json"
```

## Compare existing mini program build logs

Supply a single [compare-mini run](../README.md#compatibility) from one revision
and environment. Keep stdout and stderr together. Use the [matrix](../../RUNNER_COMPATIBILITY.md)
to identify the covered assertions. This abbreviated example includes
a missing prerequisite.

```json
{
  "revision": "76f6ae2d41",
  "environment": "Taro 4.3.3, Node 24.15.0, macOS arm64",
  "log": "PASS weapp react webpack5\nSKIP weapp react vite missing plugin\nPASS weapp react rspack"
}
```

Expect one result per observed target and framework, with `Blocked` for
skipped builds and `Open` for missing runners. The example is
`inconclusive`. Use original logs to investigate the cause. A log contains
status evidence only. A match applies to the script's assertions.

## Compare specific observations

Alternatively, supply a `runs` array for one case. Identify the actual
runner loaded after hooks and overrides. Hold the fixture, revision,
framework, target, mode, check and environment constant. Include toolchain
versions and configuration in the shared environment. Use distinct checks
for mocked selection, emitted files, host execution and specific watch edits.

```json
{
  "runs": [
    {
      "revision": "76f6ae2d41",
      "fixture": "tests/__tests__/fixtures/react",
      "framework": "react",
      "target": "weapp",
      "mode": "production",
      "check": "app.json pages",
      "environment": "Taro 4.3.3, Node 24.15.0, macOS arm64",
      "runner": "webpack5",
      "status": "Verified",
      "outputs": { "pages": ["pages/index/index"] }
    },
    {
      "revision": "76f6ae2d41",
      "fixture": "tests/__tests__/fixtures/react",
      "framework": "react",
      "target": "weapp",
      "mode": "production",
      "check": "app.json pages",
      "environment": "Taro 4.3.3, Node 24.15.0, macOS arm64",
      "runner": "rspack",
      "status": "Verified",
      "outputs": { "pages": ["pages/index/index"] }
    }
  ]
}
```

Use `Verified` for a completed check, `Failed` for a failure, `Blocked`
for setup gaps and `Rejected` for a tested restriction. Only verified
checks can supply named outputs. Include at least one shared observation
for a custom comparison to match. Compare stable values after
removing machine paths and incidental hashes. Array order matters.
The report returns field names and groups of runners with equal values.
It omits raw output values and raw logs.

- `different-output` identifies unequal observations, even for two runners.
- `different-status` flags a failed check alongside a verified one. Confirm
  the failure stage before attributing a regression to a runner.
- `matched` requires all three checks verified with matching observations.
- `inconclusive` means insufficient evidence. The second example has no Vite
  result. Check `statuses` and `missing` for gaps even when differences exist.

These are comparisons of supplied evidence. Verify that the same test
and controls were used with the [runner skill](../../skills/taro-runner-compatibility/SKILL.md).
