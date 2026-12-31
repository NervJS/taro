# Diagnose local logs and compare build budgets

## Failure triage

Use one redacted log per job. Keep the failed step and the lines before it.
This command reads local text and returns a category, a one-based line
number and a suggested local check without copying log text or running
commands from it.

```sh
printf '%s\n' 'Error: Cannot find module "../dist/index.mini.js"' 'ELIFECYCLE' |
  node .agents/maintenance/src/report.ts diagnose -
```

Expect `compiled-output` at line 1. Start with the [artifact report](../README.md#artifacts)
and verify the [producer and consumer](../../ARTIFACTS.md). A candidate is
the first recognized signal in log order. Interleaved jobs, retries, quoted
errors and missing context can mislead the matcher. Inspect the original
log to confirm the cause. A bare exit code or a clean log yields `unknown`.
This report cannot establish success or change any CI setting.

## Build budgets

Use the [performance skill](../../skills/taro-performance/SKILL.md) to alternate
two revisions of the same workload. Pin the host, tools, cache state,
fixture, runner, flags, output checks and measurement boundaries. Separate
cold, warm and watch runs. Set each percentage threshold before measuring.

```sh
node .agents/maintenance/src/report.ts budgets "$inputs/builds.json"
```

Synthetic input for one workload follows. Record one sample per build.
Use `verified` only after checking the output. Keep failed attempts as
`{ "status": "failed" }`. Record time through usable output in milliseconds,
peak RSS in bytes with consistent worker coverage, and emitted bytes for
the same file set. Measure compressed assets and source maps separately.

```json
{
  "thresholdPercent": { "buildMs": 10, "peakRssBytes": 10, "outputBytes": 5 },
  "baseline": {
    "revision": "base",
    "workload": "Weapp React Rspack release, app only, no maps",
    "environment": "host A, Node 24, warm cache, RSS includes workers",
    "samples": [
      { "status": "verified", "buildMs": 100, "peakRssBytes": 50000000, "outputBytes": 9000 },
      { "status": "verified", "buildMs": 101, "peakRssBytes": 52000000, "outputBytes": 9000 },
      { "status": "verified", "buildMs": 102, "peakRssBytes": 51000000, "outputBytes": 9000 }
    ]
  },
  "candidate": {
    "revision": "head",
    "workload": "Weapp React Rspack release, app only, no maps",
    "environment": "host A, Node 24, warm cache, RSS includes workers",
    "samples": [
      { "status": "verified", "buildMs": 120, "peakRssBytes": 51000000, "outputBytes": 9100 },
      { "status": "verified", "buildMs": 121, "peakRssBytes": 50000000, "outputBytes": 9100 },
      { "status": "verified", "buildMs": 122, "peakRssBytes": 52000000, "outputBytes": 9100 }
    ]
  }
}
```

The example flags a possible time regression. RSS ranges overlap and
output stays within budget. Each complete metric uses the [single metric
comparison](../README.md#performance). Fewer than three verified samples,
overlapping ranges or a zero baseline median are inconclusive. An omitted
measurement on any verified build makes that metric missing. Failed builds
take priority in the overall result. Inspect individual metrics for other
issues even when a build failed. Repeat the workload and profile before
attributing a regression.
