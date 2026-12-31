# Local release notes draft

Run at the repository root with a redacted export of NervJS/taro PRs.
Read the [release notes guide](../../roles/release-notes.md) and inspect
the [release range](planning.md#release), final diff and tests first.

```sh
node .agents/maintenance/src/report.ts release-draft - <<'JSON'
{
  "branch": "4.x",
  "previous": "v4.1.0",
  "candidate": "v4.1.1",
  "prs": [
    { "number": 101, "base": "4.x", "merged": true, "inRange": true, "reverted": false, "title": "fix(h5): Restore scrolling after navigation" },
    { "number": 102, "base": "4.x", "merged": true, "inRange": true, "reverted": false, "title": "Change the default runner", "labels": ["breaking change"], "migration": "Set the runner explicitly" }
  ]
}
JSON
```

The example lists the migration before the fix. `draft` contains Markdown
with links generated from PR numbers. `included` follows draft order.
Check every item in `review` and `excluded` before editing the draft.
The report uses only the supplied records. It cannot establish completeness
(`completenessVerified` stays false), fetch data, tag or publish.

- Supply distinct revisions and one record per PR. Verify `merged`, exact
  `base`, inclusion in `previous..candidate` (`inRange`) and final
  `reverted` status. Missing evidence needs review. Explicit exclusions
  cover other branches, unmerged, out-of-range and fully reverted changes.
- Use `reverts` for the number of a PR fully undone by an effective revert
  and `backportOf` for the original PR number of an equivalent backport.
  Matching notes share a bullet. Conflicting entries need review.
  Resolve partial reverts and replacement chains manually before export.
- Use a short, redacted, plain-text title in the maintainer's language.
  Include the affected target or runner. `feat`, `fix` and `perf` prefixes
  or matching labels select sections. Labels also accept `feature`,
  `enhancement`, `bug` and `performance`. A `!` marker or `breaking`
  or `breaking change` label requires a plain-text `migration` step.
  Internal chores, tests, docs, CI, builds, style and refactors are omitted
  unless marked breaking. Conflicting labels, unknown categories, unsafe
  text and performance summaries with digits need manual checks.
- Verify opt-in settings, numerical claims and target coverage against
  [migration evidence](planning.md#migration) and comparable measurements.
  Translate the fixed English headings and edit the result locally.
