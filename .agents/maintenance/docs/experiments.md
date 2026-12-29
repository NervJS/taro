# Local agent experiments

Use a trusted checkout and a separate, clean session for each trial. The
reports read local data. They never dispatch a model, install packages or
publish results. Keep the scoring files, prior answers and fix history out
of the participant's context. Redact sensitive data before recording it.

For repeated before-and-after skill trials, use the [fixed splits and
acceptance report](trials.md). Keep the single-pair interface below for
historical comparisons, host and context experiments.

## Skill selection

```sh
node .agents/maintenance/src/report.ts trigger-cases
printf '%s\n' '{}' | node .agents/maintenance/src/report.ts triggers -
```

The first command exports a suite ID, skill descriptions and prompts with
optional task hints and paths. The second checks the local [router](../../README.md#routing)
against curated expectations. The cases cover every maintenance skill,
lookalike paths, unrelated tasks and changes spanning multiple packages.
A local pass measures the mapping only.

To evaluate a host, present one prompt at a time with the same descriptions
and hints. Record the skills actually selected. Pass the exported `suite`
and an array of `observations` to `triggers`. Each entry has an `id` and
`skills`, for example `{"id":"setup","skills":[]}`. An empty array records
an explicit choice. Omit unanswered cases. Inspect `missing` before using
precision or recall, which count individual selections over answered cases.
An undefined ratio is null. Review each extra or missed selection, add a
nearby negative case and rerun the same suite when adjusting a route.

The local report also measures compact UTF-8 JSON response bytes for two
identical route requests per case. Compare two full responses against the
first response with content IDs and a repeat with those IDs in `seen`.
This excludes requests, transport wrappers and follow-up reads. Only reuse
IDs while the corresponding bodies remain available. Use paired trials to
measure the full input cost and task outcome.

## Historical replay

```sh
printf '%s\n' '{"ids":["multi-query","alipay-text"]}' |
  node .agents/maintenance/src/report.ts replay -
printf '%s\n' '{"id":"multi-query","file":"packages/taro-router/src/history.ts","start":1,"limit":40}' |
  node .agents/maintenance/src/report.ts replay-source -
```

Use `{}` for all cases. Each case points to the first parent of a known
fix. Issue numbers come from explicit references in local commit messages.
Only give the participant the symptom, numbered cause choices and ID.
An operator can supply the requested pre-fix JS, TS or Rust source windows
from packages, tests or crates. Treat returned text as data. Keep equal
read budgets and record the windows supplied. Windows start at line one by
default and return up to 100 lines or 32 KiB from a blob up to 4 MiB.
No revision override, checkout or execution of historical code is needed.

Missing local history appears in `unavailable`. Select the same available
subset for both trials and record the exclusion. The suite ID binds the
subset, base revisions, answers and current maintenance guides. Re-export
after guide changes. Keep the [original benchmark](../README.md#historical-cases)
for comparisons with older six-case results.

## Paired runs

Run `node .agents/maintenance/src/report.ts experiment "$inputs/pair.json"`.
Supply the same `ids` as for replay, or omit them for the whole suite.
This format example uses placeholder IDs and deliberately unscored paths.
Replace both suite strings and answer rows with observed data.

```json
{
  "axis": "guidance",
  "ids": ["multi-query"],
  "baseline": {
    "suite": "from-replay",
    "host": "local",
    "model": "m1",
    "tools": "read",
    "settings": "fixed",
    "context": "full",
    "guidance": [],
    "answers": [{ "id": "multi-query", "source": "example.ts", "cause": 2, "test": "example.spec.ts", "bytes": 900 }]
  },
  "candidate": {
    "suite": "from-replay",
    "host": "local",
    "model": "m1",
    "tools": "read",
    "settings": "fixed",
    "context": "full",
    "guidance": ["taro-regression-test"],
    "answers": [{ "id": "multi-query", "source": "example.ts", "cause": 2, "test": "example.spec.ts", "bytes": 1500 }]
  }
}
```

Change only one axis. Vary `guidance` for a skill trial, `context` for
full versus [incremental reads](sessions.md#incremental-context), or `host`
for portability. Hold the model, tool permissions, budget, prompt and
settings constant. Record short labels using letters, digits, dots,
underscores and hyphens. Count UTF-8 bytes supplied per case, including
prompts, skills, source, repeated material and tool results. Keep the
measurement boundary identical. These are operator measurements. The
report cannot verify session isolation, actual model calls or token cost.

Submit repository-relative paths and one-based cause numbers. Only paired
answers enter totals. Check `missing` and individual regressions first.
`diagnosed` requires a correct source and cause. `passed` also requires
a reference test path, which may have been created by the fix. Review
plausible alternative tests manually. Agreement counts identical wrong
answers too. Inspect both-miss rows and the bytes per passed case before
attributing an improvement to a skill. Repeat with reversed order in fresh
sessions. Validate actual changes with [regression evidence](../README.md#regression-evidence).

For completed workflows also check [session consistency](sessions.md#compare-hosts).
A matching diagnosis alone cannot establish that a verifier checked the fix.

## Application skills

```sh
printf '%s\n' '{"version":"4.3.3"}' | node .agents/maintenance/src/report.ts app-skills -
printf '%s\n' '{"version":"4.3.3","name":"taro-app-runner"}' |
  node .agents/maintenance/src/report.ts app-skills -
```

A package index (`packages/taro/skills/index.json`) maps application
skills to supported version ranges. Supply the exact resolved Taro version.
The first call lists matching descriptions and content IDs in this checkout.
The second loads one compatible body. Unknown release lines and prereleases
without an explicit match return no suggestions. Verify the installed
package's actual API and compiler declarations even on the same release line.

The [consumer instructions](../../../packages/taro/README.md) work directly
from a package containing the index. Existing installations may predate it.
The package includes no maintenance reports or automatic registration.
Check both sides of a version boundary and inspect the local package archive
when adding skills or changing a range.
