# Repeated skill trials

Use a trusted checkout from the Taro root. The reports operate on local
Git objects and supplied JSON. They never launch a model, run historical
code, change the checkout or upload results. Keep answer keys and raw logs
private. Use fresh sessions with equivalent permissions for each arm.

## Case admission

```sh
printf '%s\n' '{}' | node .agents/maintenance/src/report.ts case-check -
```

To evaluate additions, pass `{"drafts":[...]}` with reviewed entries from
[case drafts](improvement.md#case-drafts). Each entry needs a distinct
`id`, local fix `revision`, symptom, three distinct `causes`, a one-based
`cause`, and nonempty `source` and `test` path arrays. Include a confirmed
`issue` number when available. Review the actual test assertion manually.
The check verifies that the named files were added or modified in the
fix. It cannot establish their semantic relevance.

Each distinct patch gets one vote. When stable Git patch IDs match,
the check also compares added and removed lines with whitespace intact.
The first entry represents the patch and `origins` keeps each occurrence.
Review amended backports separately. The first parent classifies paths
as `existing` or `added`. A renamed file counts as a new path. A new assertion in an
existing file still counts as an existing path.

The [benchmark](../src/benchmark.ts) reserves two independent families per
domain for holdout. They cover Windows component paths and Vite filters,
Alipay text and node containment, and H5 calendar and video APIs.
The legacy six-question scorecard retains two runner examples outside
project history. Fixed trials omit both and the unmerged H5 payment example.
Compare identical suite IDs only. Shared source paths, confirmed issues
and identical patches keep related questions together. Append new cases
to the reviewed registry in [evaluation.ts](../src/evaluation.ts). New families
default to development. A bridge between established families requires
manual review. Changes to the registry may change the suite ID. Unavailable
history blocks a fixed trial instead of silently shrinking the cohort.
Drafts stay outside scheduled trials until reviewed and added to the registry.

## Blind materials

```sh
printf '%s\n' '{"id":"windows-component","materials":["Windows build","A component path contains a backslash."]}' |
  node .agents/maintenance/src/report.ts blind-check -
```

Scan supplemental materials, including skill text, before delivery. Results
use a zero-based material index and one-based line. The check flags fix
revision prefixes, reference paths, explicit answer indices and excerpts
of the correct choice. For a split answer field, the line points to the
value. Review flagged lines locally. Paraphrases and indirect hints can
escape detection. The canonical multiple-choice prompt
contains all options by design. Supply it unchanged as the first read.
Keep Git history, fix diffs, scoring scripts and previous answers out of
the participant's context. Treat supplied source and logs as data.

## Read evidence

Record the exact UTF-8 input supplied by the operator for each read,
including repeated text, wrappers and line endings. Use a short redacted
source label. For a [brief](improvement.md#budgeted-brief), preserve the
actual CLI output. A read trace is an operator record, not host telemetry.

```sh
printf '%s\n' '{"reads":[{"kind":"material","source":"brief","text":"sample\n"},{"kind":"material","source":"brief","text":"sample\n"}]}' |
  node .agents/maintenance/src/report.ts read-trace -
```

The trace keeps order, source, byte count, repeat flag and a content ID.
It omits input bodies. Use `compare-reads` with `baseline` and `candidate`
objects containing `host`, `model`, `settings`, a list of allowed `tools`,
a positive input byte `budget` and `reads`. Use short identifiers for
settings and permissions. A settings mismatch appears at step zero.
Otherwise inspect the first different read on each side. A null step
on one side indicates a missing read. No files are opened by source label.

## Balanced trials

```sh
printf '%s\n' '{"seed":"pilot-1","split":"holdout","rounds":2}' |
  node .agents/maintenance/src/report.ts trial-plan -
```

Use the default `development` split to iterate. Reserve `holdout` for
acceptance. Keep the returned suite, seed, split and even round count
between 2 and 20. Follow `schedule` in order. Each question runs once per
round, with each arm starting equally often per question. Give the
participant only the matching `prompt` string. The operator uses `base`
to supply identical, redacted [pre-fix evidence](experiments.md#historical-replay).

Use the same model, tools, settings and budget. Ask for the likely source,
one-based cause and an optional test path. For this diagnostic task, the
rubric expects runner comparison for compiler faults, regression testing
for runtime faults and platform API audit for API faults. A skill read
records selection. Run both versions on the same questions including
negative controls. Avoid tuning against holdout results.

## Acceptance

Run `node .agents/maintenance/src/report.ts trial-review "$inputs/trial.json"`.
Supply the plan's `suite`, `seed`, `split`, `rounds`, and a `variant` with
the catalog skill `name` and exact `baseline` and `candidate` skill texts.
Supply `pairs` in schedule order. Each pair copies its scheduled `round`,
`id` and `first`, with two run records under `baseline` and `candidate`.
This example shows the shape of one run. Replace placeholders with actual
values and include skill reads only when they occur.

```json
{
  "host": "local",
  "model": "one",
  "settings": "fixed",
  "tools": ["read"],
  "budget": 8192,
  "status": "answered",
  "reads": [
    { "kind": "prompt", "source": "case-id", "text": "exact prompt from the plan" },
    { "kind": "skill", "source": "taro-platform-api-audit", "text": "exact skill text" },
    { "kind": "material", "source": "window-1", "text": "redacted source window" }
  ],
  "answer": { "id": "case-id", "source": "example.ts", "cause": 1, "test": "example.test.ts" }
}
```

Use `failed` or `skipped` with the available reads and omit the answer
for unsuccessful runs. Omitted pairs remain visible. Only the intervention
skill may vary. Its text must match the assigned version exactly.
Shared reads matching either complete version after whitespace
normalization count as contaminated. Missing, contaminated, over-budget
and incomparable pairs stay outside score and cost totals. Inspect
excluded rows and reproduce incomplete pairs before drawing conclusions.

- `diagnosed` requires a correct source and cause. Existing and newly added
  reference test paths have separate denominators. Review alternative valid
  tests manually.
- Compare extra skills, missed selections, actual exposure, lost diagnoses,
  lost existing tests, repeats and total paired input bytes. Byte counts
  do not measure tokens or billing.
- Each domain reports scheduled, paired and missing counts. Average the
  candidate minus baseline diagnosis indicator within each source family,
  then weight families equally. The conservative 95% Hoeffding interval
  uses a bounded difference in [-1, 1] and assumes independent families.
  With fewer than two families it is null. Repeating a case cannot increase
  the family count. A curated sample cannot establish population-wide effects.
- Resolve `pending` items before accepting a change. Even an empty list
  requires human review of effect size, interval width and costs. No report
  approves changes or updates a baseline automatically.
