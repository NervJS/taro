# Context for changing tasks

Use the [local report interface](../../README.md#discovery) from a trusted checkout.
Keep material and snapshots local. Use redacted labels and logs. Supplying a
path to a router does not authorize a source read.

## Scope changes

Pass `previous` from [delta](sessions.md#incremental-context) or a
[brief](improvement.md#budgeted-brief) with the new file list. Start with
a fresh snapshot when upgrading from path-dependent source IDs.

- `added` and `removed` describe changes to the task. A path leaving the
  task may still exist in the checkout.
- `moves` pairs an absent tracked source with a newly selected tracked
  source only when the content fingerprints match uniquely. Inspect
  `rename`, `move` and `move-and-rename` separately. Rules are matched
  again against the new paths. A shared rule can reuse its body.
- `deleted` lists previously fingerprinted sources that left the tracked
  set or are missing on disk and have no unique match. Edited moves and
  identical copies need manual review. Untracked destinations stay
  unverified. Use both sides of a rename for patch review.

To compare an explicit task description with changed paths, add
`description` to [route](../../README.md#routing) or `brief`.

```sh
printf '%s\n' '{"description":"仅修改文档","detail":"summary","files":["README.md","packages/taro-runtime/src/utils/router.ts"]}' |
  node .agents/maintenance/src/report.ts route -
```

The optional `conflicts` list contains out-of-scope paths and their checks.
This recognizes common English and Chinese docs-only and tests-only
phrases. Inspect the actual diff even if the list is empty. The hint
cannot remove any path checks or grant permission to edit files.

## Focused declarations

Use [symbols](sessions.md#source-references) first. Copy a reference's
one-based file, line and starting column into `at`. Use the identifier
as spelled at the call site. Include the original declaration and any
barrel modules in the trusted input list.

```sh
printf '%s\n' '{"files":["packages/taro-runtime/src/utils/router.ts","packages/taro-runtime/src/bom/window.ts"],"symbol":"location","at":{"file":"packages/taro-runtime/src/utils/router.ts","line":28,"column":7}}' |
  node .agents/maintenance/src/report.ts symbols -
```

The focused response includes a single declaration excerpt and references
to its TypeScript symbol, including resolved aliases. A stale position,
missing declaration or excerpt over 32 KiB fails closed. Refresh the
reference list when source lines move.

## Failure windows

Run `node .agents/maintenance/src/report.ts failure-context "$inputs/window.json"`.
Provide `failure` with the [test summary input](progressive.md#test-results)
and `files` with an explicit list of approved tracked sources. Only those
sources can be read. Use the [locations](sessions.md#failure-locations)
report for initial triage. Check the revision that produced the failure
before matching its line numbers to the working tree.

Each recognized center takes priority over surrounding lines. Set `radius`
between 0 and 20 (default 2). Overlapping and adjacent ranges merge.
`maxBytes` limits the combined UTF-8 source text, including internal
newlines, to 1–65536 bytes (default 4096). Metadata is separate. If the
first approved line alone exceeds the limit, its window starts at the
reported column and retains only complete characters. Check `first`,
`truncated`, `unresolved` and `deferred` before interpreting a partial
result. Failure indices are zero-based within the bounded report.

## Phase budgets

```sh
printf '%s\n' '{"task":"api","files":["packages/taro-h5/src/api/payment/index.ts"],"phase":"research","maxBytes":3600,"reserveBytes":1000}' |
  node .agents/maintenance/src/report.ts brief -
```

For each request, research may use at most `maxBytes - reserveBytes`.
The default reserve is zero. Set `phase` to `verify` to release the reserve.
Pass the remaining allowance on each call when managing a session-wide
budget. Both CLI formats include framing and the final newline.

If the required index cannot fit, check `minimumBytes` and `shortfall`.
An allowance too small even for this notice fails. Retry with the last
valid snapshot. The snapshot's `waiting` counts apply only to unsent
content IDs. A relevant item deferred three times moves ahead of fresh
material on the fourth call. If still blocked, `priority` names the first
such item and the minimum total budget for its turn, including the reserve.
Retain only snapshots whose delivered material is still available.

## Shared paragraphs

```sh
printf '%s\n' '{"guides":[{"kind":"role","name":"compiler-expert"},{"kind":"profile","name":"compiler-expert"},{"kind":"rule","name":"compiler"}]}' |
  node .agents/maintenance/src/report.ts guide-bundle -
```

Select 1–30 named skills, roles, corresponding host profiles or path rules.
`documents` keeps ordered paragraph IDs, file names and activation metadata.
`blocks` includes each distinct paragraph once with zero-based document
and position references. Resolve relative links against each originating
file. Preserve the applicable file patterns and tool limits independently.
Fenced examples stay together. Pass retained paragraph IDs in `seen` to
reuse their text. Recheck [freshness](improvement.md#freshness) on upgrades.

## Language variants

Run `printf '%s\n' '{}' | node .agents/maintenance/src/report.ts trigger-languages -`.
Present each prompt with its files and the same catalog descriptions in
separate sessions. Use the exported `suite` and an `observations` array to
run the report again. Each observation has `id`, `language` (`en`, `zh` or
`short`) and `skills`. Use an empty list for a deliberate negative choice.
Omit unanswered cases. Inspect each language's [selection scores](experiments.md#skill-selection)
and `differences` for observed choices that disagree. Local routing based
on a task hint cannot measure comprehension of a prompt.

## Runner topics

```sh
printf '%s\n' '{"version":"4.3.3","runner":"@tarojs/rspack-runner"}' |
  node .agents/maintenance/src/report.ts app-skills -
```

Use the actual resolved module name alone with the app version and optional
`seen` IDs. A package index (`packages/taro/skills/index.json`)
maps exact names to individual references. An unknown module returns the
selection checklist and `unknown-runner`. Unsupported versions receive no
guide. The report never imports the supplied module.

## Read costs

Run `node .agents/maintenance/src/report.ts context-replay "$inputs/reads.json"`.
Supply `baseline` and `candidate` with the same nonempty `task` label and
their actual [read lists](trials.md#read-evidence). Include a failure
window as a material read using the file as `source` and the delivered
window text as `text`. Record wrappers separately if they were also read.

Each side preserves read order, source, content IDs, repeat counts and
paragraph bytes. The report omits text. Paragraph costs include blank
separators. Changes group repeated reads by kind, source and paragraph
fingerprint. `largestIncrease` identifies the largest positive contribution
and its first one-based step and paragraph. Inspect removed paragraphs
alongside new ones when text changed. Sum signed deltas to reconcile
`byteDelta`. Use [paired trials](trials.md#acceptance) to assess quality.
