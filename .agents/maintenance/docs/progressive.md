# Load guidance as a task develops

Use the [root instructions](../../../AGENTS.md) throughout the task. Run local
reports only from a trusted checkout with the [workspace dependencies](../../DEVELOPMENT.md).
For a review, use the base revision's tools and rules. The host enforces
permissions regardless of the selected role, step or context budget.

## Discovery

```sh
node .agents/maintenance/src/report.ts discover
```

This lists skill names and triggers plus role, task, report and workflow
names. Use [catalog](../../README.md#discovery) when you need the entire index.
All examples also accept the [versioned interface](../../README.md#report-interface).

## Details

```sh
printf '%s\n' '{"task":"review","detail":"summary","files":["packages/taro-h5/src/api/payment/index.ts"]}' |
  node .agents/maintenance/src/report.ts route -
printf '%s\n' '{"kind":"rule","name":"h5"}' | node .agents/maintenance/src/report.ts describe -
printf '%s\n' '{"kind":"skill","name":"taro-platform-api-audit"}' | node .agents/maintenance/src/report.ts describe -
printf '%s\n' '{"kind":"report","name":"api"}' | node .agents/maintenance/src/report.ts describe -
```

Start with the summary. It retains checks, paths, suggested skills and
unmatched files. For each applicable rule, use its area as the lookup name.
The default full route still includes the rule bodies. `describe` accepts
`rule`, `role`, `skill`, `task` or `report` and an exact registered name.
Report entries link to the input guide. Resolve a skill's links relative
to its entry file. Open a reference only for the indicated subtask.

For repeated routes, pass `seen: []` on the first call to request content
IDs. Save an ID only after reading the corresponding body. Later calls
with those IDs in `seen` retain the checks and flag reused rules, omitting
only cached bodies. A summary can list IDs for material you have yet to
read. Invalidate your list when the host drops the corresponding text.
Content changes produce new IDs. The scripts keep no session state.

Use [context](planning.md#context) for targeted decision notes and a byte
budget. Check the full [validation plan](../README.md#plan) before concluding
a review. A short response cannot establish complete coverage.

## Workflows

```sh
printf '%s\n' '{}' | node .agents/maintenance/src/report.ts workflow -
printf '%s\n' '{"name":"issue"}' | node .agents/maintenance/src/report.ts workflow -
```

The first call checks every [definition](../../workflows/maintenance.yml).
The second returns one ordered checklist after validation. To read just
one step and its neighboring IDs, supply a query such as
`{"name":"issue","step":"fix"}`. Check the preceding evidence before
continuing. Validation rejects edits without tests before and after them.

Choose `issue`
for a bug fix, `review` for a patch, `api` for platform support, `compiler`
for runner parity, `performance` for measurements, `build` for failure
diagnosis or `release` for a local release draft.

Each step uses the preceding evidence. Record the observation or the
blocker and missing prerequisite before handing off. If a prerequisite
is missing, stop dependent steps. A role applies only to its own stage.
An authorized maintainer takes over unassigned stages. A read-only
triager cannot execute a reproduction or make a fix. Respect explicit
role selection. Use a separate operator for checks outside the role's
permissions.

- `read` uses supplied evidence and repository sources. Listed reports
  are inputs an operator can prepare separately.
- `test` calls for authorized local checks against trusted fixtures.
- `edit` requires a request to modify the affected source or test.

The checklist never executes a step, grants permission, persists progress
or publishes results. Use the separate [session command](sessions.md)
to record evidence and resume a stage. Run the maintenance tests after
editing definitions.

## Test results

Use a redacted Jest or Vitest JSON reporter object, or complete, sequential
Rust libtest output. Supply the actual process exit code separately. For
example, the following reads an existing local Vitest report.

```sh
node -e 'const data = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  console.log(JSON.stringify({ runner: "vitest", data, exitCode: Number(process.argv[1]) }))' \
  "${test_exit_code:?Supply the recorded exit code}" < "$inputs/results.json" |
  node .agents/maintenance/src/report.ts test-summary -
```

Use `jest` or `vitest` with the complete JSON object in `data`. For `rust`,
supply the log as a string. Exclude concurrent or mixed runs. The result
counts passed, failed and skipped cases, separating suite failures and
Rust filtered cases. Inspect `status`. Passing requires an exit code of
zero, consistent completed results and at least one passed case. Missing
completion evidence is inconclusive unless a failure was observed.

Up to three failure locations are included by default. Set `limit` from
1 to 20. JS suite and assertion indexes are zero-based in `testResults`
and `assertionResults`. Rust line numbers are one-based and point to suite
summaries. Open only the relevant original entry to inspect details.
Categories are diagnostic hints. Raw names, paths and stacks stay out of
the result. Use [tests](../README.md#test-review) separately to assess assertions.
