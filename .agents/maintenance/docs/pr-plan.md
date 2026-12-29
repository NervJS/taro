# Local PR plan

Run this advisory report from the repository root. It reads the local checkout
and Git history. It never calls a model, runs the suggested tests, contacts
GitHub, requests reviewers or changes a PR.

```sh
node .agents/maintenance/src/report.ts pr-plan "$inputs/pr.json"
```

Use the [review input](../README.md#review) with optional
[regression evidence](../README.md#regression-evidence) in `pr.evidence`.
Supply `pr.renames` to distinguish previous paths from files that can still be
tested. Both paths count for risk, overlap and ownership. Use repository paths
with letters, digits, spaces, dots, underscores, hyphens and forward slashes.

```json
{
  "pr": {
    "number": 101,
    "base": "main",
    "title": "fix(runtime): preserve class updates",
    "files": ["packages/taro-runtime/src/dom/class-list.ts"],
    "issues": [42],
    "body": "- **验证范围** React Weapp",
    "author": "@author",
    "renames": [
      {
        "from": "packages/taro-runtime/tests/previous.spec.ts",
        "to": "packages/taro-runtime/tests/class.spec.ts"
      }
    ]
  },
  "codeowners": "/packages/taro-runtime/ @org/runtime",
  "contributions": [
    { "author": "@alias", "files": ["packages/taro-runtime/src/dom/class-list.ts"] }
  ]
}
```

## Reading the plan

- `risk.level` is high for a public API or package contract, a native change
  or more than one direct consumer. Other production changes or outstanding
  review questions are medium. Remaining changes are low. Check `risk.reasons`
  and the suggested `checks` with a maintainer. These are path heuristics.
- `missing` lists empty template fields. `evidence` lists gaps in supplied
  before and after records. A production fix with no record is flagged even
  with a complete description. `overlaps` only compares supplied PRs.
- `untested` lists packages and crates with changed sources or types and no
  changed test in that owner. A test change alone cannot confirm coverage.
  Inspect the assertions and neighboring controls.
- Use [test selection](improvement.md#test-selection) for the full plan.
  Review `tests.requiredGaps` and check `tests.shallow` before relying on local
  history. When `tests.split` is true, request test selections for groups of
  at most 50 non-Markdown files. Risk still covers all paths.

## Reviewer suggestions

Supply only sanitized paths and public or anonymized handles. Local
`CODEOWNERS` in `.github/`, the root or `docs/` takes priority in that order.
The optional `codeowners` text is a fallback. The last matching supported
rule wins. Use plain paths, directory prefixes, `*`, `?` and `**` globs.
Rules with no owners clear earlier matches. Verify complex patterns manually.

Optional `contributions` count distinct overlapping paths per alias.
The report suggests up to five handles, ordered by owned paths then by
historical path overlap. It excludes the supplied PR author. The output
includes handles, package directories and proposed tests. Keep it local.
It omits PR text, email addresses, evidence contents and contributor records.
