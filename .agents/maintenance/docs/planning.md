# Plan and evaluate maintenance work

Run from a trusted repository root. All examples use local input.
Remove secrets, private paths and user data before collecting evidence.

## Context

```sh
printf '%s\n' '{"files":["packages/taro-runner-utils/src/bundler/miniPlugin.ts"],"limit":1}' |
  node .agents/maintenance/src/report.ts context -
```

By default [decision notes](decisions.md) keep their original order.
For a registered `task`, matching task-specific topics come first, then
topics matching more distinct paths. Ties keep the original order.
Resolve links in selected text relative to the notes file. The limit controls note count (default 3, maximum 7). Read
`deferred` to see which topics were omitted. All matching instruction paths
remain visible. Inspect unmatched files manually and use the [plan](../README.md#plan)
to decide what to run. Treat the notes as repository context and check the
current source before applying an older fix.

```sh
printf '%s\n' '{"task":"api","maxBytes":1200,"files":["packages/taro-h5/src/api/payment/index.ts","packages/taro-runner-utils/src/bundler/miniPlugin.ts"]}' |
  node .agents/maintenance/src/report.ts context -
```

Optional `maxBytes` bounds successful UTF-8 output including formatting,
the final newline and any versioned envelope. Notes are included whole.
If the full index alone exceeds the budget the request fails. Increase the
budget or split the input. The limit applies to this report only.

Supplying `task`, `maxBytes` or `seen` enables note IDs. Pass IDs of retained
notes in `seen` to skip their bodies on the next call. Check `reused` for
cached headings and `deferred` for outstanding topics. Use the same paths
with a larger budget to load a long note. See [incremental routes](progressive.md#details)
for reuse of path rules.

## Release

```sh
git diff --name-only --no-renames -z HEAD~1 HEAD |
  node .agents/maintenance/src/report.ts release -
```

Replace the example range with the intended local base and candidate.
Include both paths for renames. The report groups production paths by
potential impact, with counts, sample paths, checks and consumer suites.
One change can affect several groups. Explicit targets come from package
names. Shared code can affect platforms outside that list. Review `inspect`
for uncategorized paths. Tests, Markdown and repository automation have
separate review needs and are excluded from this product assessment.
Inspect the actual diff, public contracts and migration steps before
drafting [release notes](../../roles/release-notes.md).

## Migration

```sh
node .agents/maintenance/src/report.ts migration "$inputs/migration.json"
```

```json
{
  "node": "20.18.0",
  "target": "weapp",
  "sharedRuntime": true,
  "config": { "framework": "react", "compiler": { "type": "rspack" }, "env": {} }
}
```

Supply an exact Node version and a minimal, resolved JSON configuration.
Represent a deprecated environment map with an empty object. Never copy
the values. The example flags the Node engine, environment configuration
and incompatible shared runtime. Optional build flags are `plugin`,
`sharedRuntime` and `sharedRuntimeMode`. Check the workspace
[engine requirement](../../../package.json), [deprecated options](../../../packages/taro/types/compile/config/project.d.ts)
and [compiler selection](../../COMPILER.md). The report never loads an app's
configuration or runner. Dynamic plugins, version-specific migrations,
host support and independent subpackage constraints require separate checks.

## Contribution quality

```sh
node .agents/maintenance/src/report.ts quality "$inputs/fixes.json"
```

```json
{
  "fixes": [
    { "pr": 101, "targets": { "react-weapp": "passed", "vue3-weapp": "skipped" }, "outcome": "clear" },
    { "pr": 102, "targets": { "h5": "unknown" } }
  ],
  "reviews": [{ "pr": 101, "id": "r1", "status": "completed", "outcomes": ["useful", "falsePositive", "pending"] }]
}
```

Select a comparable set of fixes over the same observation window. When
studying AI assistance, use voluntary disclosures. Never infer authorship
from style. Record each fix once, with each expected target marked
`passed`, `failed`, `skipped` or `unknown`. Include a
[regression record](../README.md#regression-evidence) as `evidence` when
available. Optionally include [review attempts](../README.md#metrics).

Use `regression` for a confirmed follow-up regression and `clear` after
checking the full window. Missing follow-up stays `unknown`. The regression
rate uses observed fixes only and is null without observations. The example
has one observed fix, two missing evidence records and one confirmed false
positive among two judged findings. Coverage counts target checks, not
lines of code. Inspect `followUp` before comparing groups. No score assigns
causality to a tool or person.
