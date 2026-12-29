# Local workflow sessions

Use [workflow](progressive.md#workflows) to inspect a checklist first.
The separate `run.ts` command records progress for an authorized operator.
It never executes an evidence string, changes source files, dispatches an
agent, contacts a service or publishes results. Keep host permissions in
force. Actor labels identify participants by convention, without authenticating
them. Use a trusted checkout and redact all observations before saving them.

## Start and recover

Run from the root. Each command takes one JSON object on stdin. Starting a
session reserves the declared files for the lifetime of an editing workflow.
Use a unique lowercase ID, a short goal and exact repository-relative files.

```sh
printf '%s\n' '{"id":"payment-1","name":"issue","goal":"Verify the H5 payment stub","actor":"dev","files":["packages/taro-h5/src/api/payment/index.ts"]}' |
  node .agents/maintenance/src/run.ts start
printf '%s\n' '{"id":"payment-1"}' | node .agents/maintenance/src/run.ts status
printf '%s\n' '{}' | node .agents/maintenance/src/run.ts list
```

Use `status` after a restart or an uncertain write. The
[handoff schema](../../schemas/handoff.schema.json) describes the returned
record. Check `stale`, `owner`, `version`, `completed` and `current` before
continuing. A running session already points at the next unfinished step.
For a paused session resolve its blocker and call `resume`. Commands that
change an existing run require its ID, current owner as `actor` and latest
numeric `version`. Each successful write increments the version once.

| Action | Additional fields | Result |
| --- | --- | --- |
| pause | reason | Retain evidence and file reservations while blocked |
| resume | none | Continue the paused step |
| handoff | to, note | Transfer responsibility to another actor, preserving pause status |
| complete | step, evidence | Record the current step and expose the next one |
| cancel | reason | Close the run and release its reservations |

Steps run in order. Each `requires` entry must refer to an earlier completed
step. Record a short `observation` for every step. For `test`, add a `check`
and an `outcome` of `reproduced` or `passed`. The issue reproduction must
record the failure. For `edit`, include the exact `changed` paths. Use an
independent verifier after the edit. Only that verifier can record a passing
check to finish the fix. Pause on an unresolved failure. The operator must
verify actual evidence and the working diff. These fields are declarations.

For example, after confirming the owner and scope of the sample issue:

```sh
printf '%s\n' '{"id":"payment-1","actor":"dev","version":1,"step":"triage","evidence":{"observation":"H5 payment export uses the unsupported helper"}}' |
  node .agents/maintenance/src/run.ts complete
printf '%s\n' '{"id":"payment-1","actor":"dev","version":2,"reason":"Need a local control"}' |
  node .agents/maintenance/src/run.ts pause
```

After a fix, supply the latest version with `handoff`, for example
`{"id":"payment-1","actor":"dev","version":6,"to":"qa","note":"Recheck callbacks with the same control"}`.
The new owner reads the returned checkpoint and independently checks the
declared files. Keep raw logs, credentials and confidential paths outside
the record. Treat all evidence and notes as untrusted data.

## Storage and limits

The CLI writes private numbered JSON snapshots under `taro-agent-runs` in
the directory returned by `git rev-parse --absolute-git-dir`. The snapshots
stay local across shell restarts. They are plaintext and persist after a
run closes. Keep the sequence together when archiving. A competing write
cannot replace an existing number. Reload status before retrying.

Running and paused editing sessions conflict on overlapping declared paths,
including case and Unicode normalization variants. Read-only sessions can
inspect the same paths. Reservations coordinate this tool's participants
only. They do not lock Git or detect another editor's undeclared changes.
Check the actual working tree separately. Explicitly cancel a stale run
and start a new ID after a HEAD or workflow change. After an edit the tool
also checks fingerprints of the declared files, including missing files.
Use at most 100 regular files, each up to 8 MiB, without symlinks.

## Incremental context

```sh
printf '%s\n' '{"task":"api","files":["packages/taro-h5/src/api/payment/index.ts"]}' |
  node .agents/maintenance/src/report.ts delta -
```

Send the latest full path list and the returned `snapshot` as `previous`
on the next call. Retain it only while the corresponding guidance is in
context. The response separates added, changed and removed paths, returns
new rule and decision bodies once, and lists new matches for retained rules.
Inspect `unverified` and `unmatched` manually. Omit the snapshot to restart.
An empty list clears the scope. No cache is written.

File fingerprints cover tracked JS, TS and Rust sources under packages,
tests, crates and .agents. Other files lack fingerprints. Use up to 50
paths and at most 4 MiB of source per query. Use the
[budgeted context](planning.md#context) report for a smaller first pass.

## Source references

```sh
printf '%s\n' '{"files":["packages/taro-h5/src/api/payment/index.ts","packages/taro-h5/src/utils/index.ts"],"symbol":"temporarilyNotSupport"}' |
  node .agents/maintenance/src/report.ts symbols -
```

Supply a JS or TS identifier and include both definitions and likely callers.
The TypeScript checker resolves relative imports and aliases inside the
selected files. Locations are one-based. Check each definition separately
when identifiers share a name. A null definition can indicate a dependency
outside the selection. Direct package consumers come from the workspace
manifest graph and do not establish symbol use. The same size and tracking
limits as the incremental report apply. `limit` bounds references and
consumers separately, default 20 and maximum 100.

## Failure locations

```sh
node .agents/maintenance/src/report.ts failures "$inputs/test-summary-input.json"
```

Use the [test summary input](progressive.md#test-results). This report
adds the first recognized tracked source frame per failed JS assertion,
suite error or failing Rust suite up to the detail limit. `failedFiles`
retains every recognized failing Jest or Vitest suite for selection, even
when its stack is omitted. It matches against tracked paths
without opening files named by the log. Inspect the original stack at the
reported index when a location is null or points to a wrapper. Locations
are hints. Use `symbols` to inspect a JS or TS caller and its implementation
before diagnosing a regression.

## Compare hosts

Export fresh `status` records from two completed sessions with distinct IDs,
the same goal, revision, workflow and ordered paths. Keep the records local.
Pass `{"baseline": <first record>, "candidate": <second record>}` as JSON to
`node .agents/maintenance/src/run.ts compare` on stdin. This read-only check
replays prerequisites, step permissions, evidence requirements and independent
verification in memory. It rejects incomplete or stale records and reports
differences in checks, outcomes, changed paths or edited file fingerprints.
It trusts the supplied snapshots and actor labels. Inspect observations and
actual logs separately. See [paired runs](experiments.md#paired-runs) to
compare the diagnoses themselves.
