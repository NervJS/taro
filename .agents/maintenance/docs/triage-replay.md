# Offline issue replay

Use a redacted export of one repository and one observation window.
Run from a trusted checkout with workspace dependencies. The report
recomputes the current rules locally. It never fetches issues, requests
inference or posts results.

```sh
node .agents/maintenance/src/report.ts triage-replay - <<'JSON'
{
  "cases": [
    {
      "repo": "NervJS/taro",
      "issue": {
        "number": 42,
        "title": "Navigation fails",
        "body": "### 使用框架\nReact\n### 问题描述\nSee #8 and #9",
        "labels": ["bug"]
      },
      "candidates": [
        { "repo": "NervJS/taro", "number": 8, "type": "Issue", "title": "Previous report" },
        { "repo": "NervJS/taro", "number": 9, "type": "PR", "title": "Proposed fix" }
      ],
      "confirmedLabels": ["F-react"],
      "confirmedRelated": [9],
      "provenance": { "ruleVersion": 2, "ruleOrder": [8, 9], "modelStatus": "applied", "ranking": "model", "search": "available" },
      "aiOrder": [9, 8]
    }
  ]
}
JSON
```

- Capture one [issue plan input](triage.md#issue-plan) per issue, using the
  labels and candidates available at decision time. Keep later corrections,
  references and model results out of this snapshot. Compare one model
  configuration at a time and retain the same cohort across comparisons.
- Add independent [review judgments](triage.md#feedback) as
  `confirmedLabels` for labels to add and `confirmedRelated` for all relevant
  references, including missed items. Omit unknown judgments. An empty
  array means the reviewer confirmed no items. `metrics` covers the full
  rule cohort. `results` returns rule suggestions, missing field codes and
  counts of accepted suggestions per issue. Unknown counts stay null.
  Read `reviewCoverage` and `unreviewedEmpty` alongside recall.
- Copy the original adapter's `provenance` and the applied `result.related`
  as `aiOrder`. Never reconstruct the original order from the current rules.
  Pairing requires the same rule version and ordered shortlist, a recorded
  model application, a permutation of two or three suggestions and an
  independent judgment. Unchanged orders count.
- Records without provenance still contribute to rule metrics. Inspect
  `unverified`, `baseline-drift`, `not-applied`, `ineligible`, `no-order`,
  `invalid-order` and `unreviewed` to see why cases were excluded from pairing.
- In the example the rules place 8 first. The recorded order moves 9 first,
  so `comparison.improved` and `netHits` are both one. A lost first hit
  counts as `regressed`. Both-hit and both-missed cases count towards
  `paired` and leave `netHits` unchanged. Both first-hit rates use that same
  denominator and stay null if no case qualifies. Reordering cannot add
  valid references to the full candidate set or increase its recall.
