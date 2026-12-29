# Local issue triage

## Issue plan

Run from a trusted checkout with workspace dependencies. The local reports
read supplied, redacted exports only. They require no model, network or
credentials and never post comments or assign labels.

```sh
node .agents/maintenance/src/report.ts issue-plan - <<'JSON'
{
  "repo": "NervJS/taro",
  "issue": {
    "number": 42,
    "title": "useDidShow retains stale state",
    "body": "### Taro 版本\nv4\n### 使用框架\nReact\n### 编译器\nVite\n### 相关平台\n- [x] 微信小程序",
    "labels": ["bug", "F-react"]
  },
  "candidates": [
    { "repo": "NervJS/taro", "number": 8, "type": "Issue", "title": "useDidShow retains stale state" },
    { "repo": "NervJS/taro", "number": 9, "type": "PR", "title": "fix stale state", "commits": ["Fixes #42"] }
  ]
}
JSON
```

- Supply the rendered form, label names and optionally candidate issues and PRs
  from the same repository. Candidates can include a redacted `body`. Only
  supplied PRs can include `commits` as subject lines. The report considers up
  to ten per PR. It never looks up a referenced number. Keep search order.
  All paths rank the first eight distinct, eligible candidates. To simulate
  a partial, failed or skipped search, set `search` to `incomplete`,
  `unavailable` or `skipped`. These states discard candidates and preserve
  the previous comment. A complete search with no hits can still update it.
- An existing `bug` or `enhancement` label selects a
  [label policy](../../../.github/advanced-issue-labeler.yml). The preview
  omits existing labels and flags conflicting single-choice fields. Both
  type labels together require manual resolution. Multiple targets can apply.
  `platforms.selected` contains matching policy names. `unmapped` identifies
  ASCF and Alipay IOT when no corresponding rule exists. Package hints and
  compiler mentions are advisory and cannot override an explicit selection.
- Inspect `checks` alongside the [bug intake](../README.md#issue-intake).
  Only labeled bugs receive prompts for a missing exact version, reproduction
  link, steps or target. The checks assume the repository's form headings.
- `matches` includes evidence codes and heuristic scores. References in either
  direction, distinctive title overlap, diagnostic codes and stack paths
  help rank candidates. Conflicting platform or compiler selections suppress
  title evidence. Explicit references still count. Review `possibleDuplicate` manually. The comment
  contains only fixed prompts and up to three high-confidence references.
  How many relevant results were absent from search is unknown.
  Weak matches, raw inputs and reasons stay out of the comment.

Use [offline previews](preview.md) to see the exact proposed comment and
the policy revision. [Replay historical snapshots](triage-replay.md)
to compare first-result accuracy with recorded model orders.

The GitHub adapter uses the same ranking and prompts with a bounded search
instead of supplied candidates. See [publication boundaries](../../DEVELOPMENT.md#issue-triage-boundaries)
before enabling any optional service.

## Feedback

```sh
node .agents/maintenance/src/report.ts triage-metrics - <<'JSON'
{
  "observations": [
    {
      "number": 42,
      "labels": ["F-react", "T-h5"],
      "confirmedLabels": ["F-react", "T-weapp"],
      "related": [8, 9],
      "confirmedRelated": [9],
      "prompts": ["useful", "pending"]
    }
  ]
}
JSON
```

Use one row per issue over a fixed observation window. Collect proposed labels
and related numbers before review. Compare them with a maintainer's complete
set for the same scope, including relevant items that were missed. An empty
confirmed list explicitly rejects all suggestions. Omit an unreviewed list
to keep its proposals pending. Each proposal counts at most once per issue.

For labels and references separately, `reviewCoverage` is the fraction of
issues with a confirmed list, including an empty list. `unreviewedIssues`
includes `unreviewedEmpty`, the issues with neither a judgment nor a proposal.
`pending` counts proposals only. Review silent cases when measuring recall.

`precision` is the accepted share of reviewed proposals. `recall` is the
accepted share of the confirmed set. `labels.correctionRate` is the rejected
share of reviewed label proposals. Judge each prompt as `useful`,
`falsePositive` or `pending`. The prompt false positive share uses only
judged prompts. Rates with an empty denominator are null. Keep the cohort
and raw feedback local. The report returns aggregates only.
