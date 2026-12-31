# Offline previews

Use redacted exports in a trusted checkout with installed workspace
dependencies. These commands need no credentials, make no network or model
requests and never execute a proposed write or test. They read no issue
links. The PR report also uses the local checkout and Git history.

## One interface for agents

Use `--dry-run REPORT FILE` with the original report input. Use `-` for
standard input. The same request can be sent using `--json` with
`dryRun: true`. Both commands below produce the same JSON.

```sh
node .agents/maintenance/src/report.ts --dry-run issue-plan - <<'JSON'
{
  "repo": "NervJS/taro",
  "issue": { "number": 42, "title": "Navigation fails", "body": "### 使用框架\nReact", "labels": ["bug"] }
}
JSON

node .agents/maintenance/src/report.ts --json <<'JSON'
{
  "version": 1,
  "dryRun": true,
  "report": "issue-plan",
  "input": {
    "repo": "NervJS/taro",
    "issue": { "number": 42, "title": "Navigation fails", "body": "### 使用框架\nReact", "labels": ["bug"] }
  }
}
JSON
```

Validate the [request](../../schemas/preview-request.schema.json) and
[response](../../schemas/preview-response.schema.json) with JSON Schema draft 7.
The CLI validates requests with the workspace's Ajv. Invalid inputs exit 1
and emit the fixed `report-failed` response. Use the original
[report interface](../../README.md#report-interface) for other reports.
Omitting `dryRun` preserves that interface. Passing false or a publication
command to the offline interface is an error.

| Report | Required evidence | Result |
| --- | --- | --- |
| [issue-plan](triage.md#issue-plan) | Snapshot with repository, issue number, title, body and labels | Label advice, matches, fixed prompts and a proposed comment |
| [pr-plan](pr-plan.md) | PR number, base, title, body, files and linked issue numbers | Risk, evidence gaps, suggested tests and reviewers |
| [test-summary](progressive.md#test-results) | Jest, Vitest or Rust result and runner name | Counts, failure locations and a status that considers exit evidence |
| [triage-replay](triage-replay.md) | Historical issue snapshots and optional independent judgments and model orders | Rule metrics and paired changes in first-result accuracy |

On success, inspect `result` even when `ok` is true. A failed test can
produce a successful report. Record `provenance.source` and
`provenance.ruleVersion` with the checkout revision. The version identifies
the report's rules independently of the JSON protocol. For issue reports,
`labelPolicyId` is the SHA-256 of the exact checked-in policy bytes used by
the process. Start a fresh process after a policy edit. Replays score recorded
orders separately and always compute the baseline from rules.

## Proposed writes

Inspect `publication.reason` and `publication.writes`. PR, test and replay
reports are read-only. For an open issue, the preview can contain one
`create-comment` or `update-comment` with the full fixed body. The hidden
marker fingerprints the rule output before any optional reordering.
Label suggestions belong to the labeler and are never comment-adapter writes.

With no previous comment in the snapshot the planner assumes none exists.
To preview a rerun, add `previousComment` to the issue plan input with the
positive `id` of the bot comment and its 64-character `digest` from the
previous preview or marker. An unchanged digest or an empty plan produces
no writes. A changed plan targets the existing comment. Use the same
candidate export for comparisons. GitHub search supplies up to eight
eligible candidates and may return a different set on another run.

These records are advisory. The [GitHub adapter](../../DEVELOPMENT.md#issue-triage-boundaries)
independently reads the issue and the bot's comment, checks the author and
marker, computes the action and uses its own permissions. It accepts no
serialized write plan. GitHub dry runs require a read credential. They can
also report an ineligible issue or unavailable search. Optional model
ranking on a live run can change the order of references only.
