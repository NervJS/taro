# Local operations

Use the root checkout and sanitized inputs. Run a report with
`node .agents/maintenance/src/report.ts NAME - < input.json` or the
[versioned interface](../README.md). Inputs below are JSON objects.
Reports analyze supplied observations. They cannot grant access, authenticate
actors, run a payment, establish device support or change CI.

## Handoff checks

Start a [session](sessions.md) and export a [packet](improvement.md#portable-handoff).
Validate its [public schema](../../schemas/packet.schema.json) independently.
Run `privacy` on the packet before sharing. Findings identify *zero-based*
object entry or array positions, with a final `key` for a property name.
Review the values locally. Pattern checks can miss secrets. Recreate a
sanitized session if necessary. Digests detect changes, so editing an exported
packet invalidates it. The digest does not establish sender identity.

The recipient prepares their own policy file with repository-relative files
in packet order and a subset of `read`, `test`, `edit`. Never take that policy
from the sender. For example, use
`{"files":["packages/taro-h5/src/api/payment/index.ts"],"capabilities":["read"]}`.

```sh
node .agents/maintenance/src/run.ts inspect < packet.json
node .agents/maintenance/src/run.ts receive policy.json < packet.json
printf '{}\n' | node .agents/maintenance/src/run.ts archive
```

Only `receive` writes a version receipt under the local Git directory.
It leaves active sessions untouched. Check `scope` in file order for
`same`, `missing` or `drift`. Missing or different files block acceptance.
Legacy packets without hashes remain inspectable. Repeating a receipt
checks the files again. Delegate steps in `handoffs` to an authorized host.
Archive summaries suppress invalidated evidence. Use JSON or a single compact
JSON line for transport.

- `recovery` takes `current` file hashes and ordered `checks`. Give each
  check an `id`, previous `inputs` hash map, `passed` boolean and earlier
  check IDs in `requires`. When a check runs, save each prerequisite's
  current `binding` in its `dependencies` map keyed by check ID. Run the
  unblocked checks in `resume` first and recompute after each batch.
  Missing or changed bindings appear in `stale`. Update saved bindings
  only after actually rerunning that downstream check. For builds whose
  output can vary with identical inputs, supply a fresh `attempt` ID on
  every run to invalidate prior dependents.
- `acceptance` takes a patch digest, `assertion`, `control`, distinct `editor`
  and `verifier` IDs, `passed` and `controlPassed`. Use the field `patch` for
  the digest. Save a valid `binding` and pass it as `previous` to recheck the
  same evidence. Use lowercase SHA-256 hashes throughout.
- `conflicts` takes `tasks` with `id`, `files`, `outputs` and shared `entries`.
  Use concrete paths. Input order determines the suggested execution order.

## Test selection

- `select-tests` includes package chains for direct and indirect suites, even
  when deferred. [File selection](improvement.md#test-selection) and
  `recall` share the same ranker. Run each sample separately.
- `unresolvedFailures` counts all failed JS assertions, suite errors and
  failed Rust suites without a tracked stack frame or suite path. Lowering
  the failure detail limit does not change this count.
- A failed Jest or Vitest suite must resolve to a tracked test. If the
  suite name is missing or invalid, selection uses the first recognized
  test in the stack and keeps the first source frame for diagnosis.

```sh
printf '%s\n' '{"limit":5}' | node .agents/maintenance/src/report.ts recall -
printf '%s\n' '{"limit":5,"sample":"recent"}' | node .agents/maintenance/src/report.ts recall -
printf '%s\n' '{"limit":5,"sample":"holdout"}' | node .agents/maintenance/src/report.ts recall -
printf '%s\n' '{"limit":5,"sample":"validation"}' | node .agents/maintenance/src/report.ts recall -
```

The default sample uses the curated cases. The optional recent sample
examines up to 500 local non-merge fix candidates, taking up to 50 patches
of at most 30 files that modify package source and existing tests. Stable
patch IDs exclude backports and curated fixes after checking the exact
added and removed lines, including whitespace. It samples different patches
but can include overlapping packages and defects.

The selection samples are separate from the skill benchmark.

- `holdout` retains its original name for comparison. Its eight fixes came
  from the next 500 matching commits after the recent window at `6f2832c2ac`.
  They informed ranking changes and now serve as regression cases.
- `validation` freezes 30 further fixes before scoring. They were selected
  from up to 1,500 matching fixes on locally available branches and tags
  outside the ancestry of `f4ad5c68bd`. Selection excluded patch and source
  overlap with the previous samples and 12 supplemental feature and refactor
  cases. These fixes informed the workspace and assertion heuristics and
  now serve as regression cases. Use the default limit of five for comparison.
  For an independent estimate, freeze new patches and exclude previously
  sampled patches and source paths before tuning.

Both samples use the recent patch shape rules. Replays exclude duplicate
stable patches and overlapping input source paths from the curated and recent
sets. Validation also checks against the original holdout. Check `excluded`
and `unavailable` before comparing results. Missing local commits are never
fetched or replaced. Historical samples can still share packages and defects.

Each replay gives the same source paths and parent revision to each strategy.
Only scoring sees the expected test paths. The limit is 1–10 files per fix.
The default `focused` strategy reports its first pass alongside two comparisons.

- `ranked` is the previous fixed window. `saved` counts file recommendations
  deferred from that window. `lostHits` counts expected files among them.
  Check per-case `deferred` against `missed` before accepting the tradeoff.
  Use `"strategy":"ranked"` to replay the full window.
- `baseline` uses only historical co-change frequency. The existing `gained`
  and `lost` fields continue to compare against this older baseline.

The misses split into `lostHits` deferred inside the window, `belowLimit`
outside the requested window and `notRecommended` absent from the ranker's
top ten. Compare the corresponding paths in each row before changing limits.

File counts measure first-pass workload. To measure elapsed time, alternate
the two strategies on the same host after warmup and compare matching commands
with only the file list changed. See the [measurement guide](../../skills/taro-performance/SKILL.md).

Recall counts existing test files modified by each fix. Newly added tests,
package commands and page checks stay outside the denominator. A co-change
is a proxy for relevance. Shallow history limits the available evidence.
After tuning on missed cases, treat results on those patches as regression
checks. Use fresh, unseen fixes to estimate how well the rules generalize.

### Review recall labels

`labelAudit` adds two supplementary scores after selection. The original
rows, recall and review decisions stay unchanged.

- `deduplicated` counts the first scored case per stable patch in the
  sample after ignoring the root `pnpm-lock.yaml`. Check `duplicates` for
  the retained case ID.
- `adjusted` also removes likely incidental JS and TS test edits from both
  hits and misses. Inspect `weak` for changes limited to blank lines outside
  literals and JSX text or numeric timeouts on inline `test` or `it` calls.
  Rust tests and unparseable files retain their labels. A zero
  denominator gives null recall. Review these hints against the patch
  before drawing conclusions about coverage.

### Review possible false positives

`audit.proxyPrecision` is the fraction of scored recommendations modified by
the fix. Cases without existing test labels contribute only to `unlabelled`.
Inspect `audit.candidates` against the historical parent and the patch.
For example, a modified snapshot may justify a test whose own file did not
change. Each reason in `byReason` receives a count, so totals can overlap.

To record a decision, repeat the same query with `reviews` containing
`{ "id": "<case ID>", "path": "<candidate path>", "verdict": "relevant" }`
or use `"irrelevant"` for a confirmed false positive. Omit uncertain pairs.
Duplicate or unmatched review keys fail validation. Reviews affect the audit
only. Keep decision notes outside Git. Unreviewed files remain unknown.

### Budget and stability

Use the [Vitest timing script](../../skills/taro-performance/SKILL.md#measure-selected-tests)
to collect real durations for [file budgets](improvement.md#test-selection).

- `test-budget` accepts `{"seconds":20,"tests":[{"id":"api","required":true,"seconds":12}]}`.
  Preserve priority order within each class. Resolve `requiredGaps` before
  claiming coverage. Unknown durations stay separate.
- `stability` takes `runs` of [test results](progressive.md#test-results)
  plus `test`, `target`, `revision` and `environment` including version and
  configuration. Use a single focused command per test ID. At least three
  comparable completed runs are needed.
- `loaded-artifacts` accepts `{"loads":[{"consumer":"h5","entry":"packages/shared/dist/index.cjs.js"}]}`.
  Supply observed resolved paths. A newer source timestamp flags a possible
  stale build. Unrecognized outputs remain unknown.

## Platform evidence

`native-trace` accepts `{"apis":["getNetworkType","getRenderer","lanDebug","login","confirm","getStorage","getStorageSync","requestPayment","arrayBufferToBase64","showToast"]}`.
Inspect the returned lines on Weapp, Alipay, Harmony and RN. Unlisted APIs
remain untraced. Use `api` to inspect conflicting support tags and the
declaration locations. The H5 payment stub has no dedicated cancellation
test in this checkout. Record that gap separately from general H5 results.

`device-evidence` takes `expected` strings for `version`, `target`,
`baseLibrary`, `build` and `api`. Each item in `observations` repeats them
and adds `outcome` of `passed` or `failed`. Only matching records count.
Keep simulated results out of the device input.

## Build evidence

Supply `runner-matrix` with two [run lists](runners.md) including the actual
loaded package in `module`, or two objects named `baseline` and `candidate`
with `revision`, `environment` and `log` from compare-mini. The local fixture
logs `LOADED` from the CLI module cache. Older logs retain unknown module
identity. A changed override prevents a like-for-like comparison.

- `build-diff` takes two snapshots in `baseline` and `candidate`, each with
  `root`, ordered `entries`, `components` mapping names to paths and
  `subpackages` with `root`, `independent`, `entries` and `dependencies`.
  Resolve dependencies relative to the output root before reporting.
- `watch-assets` takes `theme` and `icon` arrays of `source` and `emitted`
  fingerprints, initial copy first, then two or more edits. Supply null for
  a missing output. Compare byte-preserving copies only.
- `routes` takes `runs` with `mode` of `multi`, `hash` or `browser`, expected
  `pathname` including any HTML suffix, `query` including ?, `anchor` including
  # and `observed` without origin. The hash fixture uses the root base.
- `lifecycle` takes `react` and `vue3` event arrays. Record the fixture actions
  `mount`, `unmount`, `mount`, `hot-update` in observed order.

For a [minimal reproduction](repro.md), review the preview and export with
`repro.ts --export`. The isolated build uses the same allowlisted sources and
workspace dependencies. It never executes a supplied project. For watch
reports this checks the initial build only. Replay subsequent edits separately.

```sh
printf '%s\n' '{"framework":"react","compiler":"rspack","target":"weapp","symptom":"subpackages"}' |
  node .agents/skills/taro-runner-compatibility/scripts/compare-mini.ts weapp --repro
```

## Quality and cost

Use `node .agents/maintenance/src/report.ts monthly - < cohort.json > month.json`
for a local export. Supply the source snapshot ID as `revision`. For example,

```json
{
  "month": "2026-01", "asOf": "2026-02-10", "days": 30, "revision": "sample-1",
  "fixes": [{"pr": 1, "merged": "2026-01-02", "source": "assisted", "outcome": "regression", "regressedOn": "2026-01-10", "targets": {"h5": "passed"}}],
  "evaluations": [{"id": "trial-1", "pr": 1, "task": "api", "score": 0.9}],
  "findings": [{"id": "a", "pr": 1, "file": "src/a.ts", "line": 2, "outcome": "falsePositive", "reason": "guarded"}],
  "sessions": [{"id": "run-1", "skill": "taro-platform-api-audit", "seconds": 10}],
  "log": "run-1 build 4.2\nrun-1 test 5.8"
}
```

Group only self-reported `human`, `assisted` or `unknown` contributions.
Use the [quality inputs](planning.md#contribution-quality) with UTC merge
dates. Include only completed windows in the regression rate.
Earlier failures in pending windows appear in `earlyRegressions`. Mark `clear` only after
following a fix for the full window. A missing follow-up remains unknown.
Scores use 0–1 and default to a high-score threshold of 0.8. Unlinked
evaluations and unknown target outcomes stay visible.

- `findings` accepts the same findings array. Manually link a `duplicate`
  via `duplicateOf` to the original ID within a PR. Classify false positives
  as missing `context`, wrong `platform`, already `guarded` or `unrelated`
  to the patch. Other outcomes are `useful`, `dismissed` and `pending`.
- `skill-costs` accepts the sessions array. Include [reads](trials.md#read-evidence)
  to measure bytes and repeated content. Missing measurements stay null.
- `phase-times` takes a redacted `log` with one sample ID, phase and seconds
  per line. Use install, build, test or wait once per sample.
- For a separate archive that includes a `package/skills/index.json` catalog, run
  `node .agents/maintenance/src/package-audit.ts < taro.tgz`. It reads skill
  resources via system tar to stdout, checks links and ranges, and applies
  a 64 KiB limit per resource. No registry access is needed.
