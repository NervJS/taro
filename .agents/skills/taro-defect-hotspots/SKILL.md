---
name: taro-defect-hotspots
description: Analyze local Taro Git history for repeated fixes, follow-up regressions and missing tests in a package or subsystem. Use for maintenance prioritization or investigating why a defect keeps returning.
---

# Find recurring defects in Taro

Choose the subsystem, revision and time window. Check history depth before
interpreting counts. For example, screen recent runtime DOM modifications
from the repository root.

```sh
git rev-parse --is-shallow-repository
git log --no-merges --since='180 days ago' --format= --name-only --diff-filter=M \
  -i --grep='^fix' HEAD -- packages/taro-runtime/src/dom/ |
  sed '/^$/d' | sort | uniq -c | sort -nr | head -10
git log --follow --format='%h %as %s' HEAD -- packages/taro-runtime/src/dom/class-list.ts
```

The first log counts modified paths in commits with a line starting with
`fix`. It misses other conventions, additions and some renames. In a shallow
clone, report the available window and treat boundary commits cautiously.
Use the second command for one candidate at a time. Compare with all
changes in the same period to account for heavily edited files.

## Verify a pattern

- Inspect patches with `git show`. Group changes by broken invariant and
  caller. Separate backports, generated snapshots, dependency updates and
  formatting from independent failures. Compare the tests added with each
  fix and check whether they still exist.
- For example, two fixes to [classList](../../../packages/taro-runtime/src/dom/class-list.ts)
  may concern different operations. Check the [class tests](../../../packages/taro-runtime/tests/class.spec.ts)
  for token preservation, duplicate prevention and attribute writes.
  The December 2026 fixes for zero-argument calls (`2639a8e56a`) and
  duplicate tokens on replacement (`f07a2b0500`) protect different cases.
  A repeated path alone does not establish that one fix caused the other.
- For a shared path, follow the [architecture](../../ARCHITECTURE.md)
  to the affected adapters. Compare impact across callers before prioritizing
  a frequent but isolated issue over a rare cross-platform regression.

Report candidate paths, revisions, evidence for recurrence, counterexamples
and confidence. Keep causes inferred from history separate from reproduced
failures. Propose one [regression case](../taro-regression-test/SKILL.md)
per demonstrated gap. If the evidence is sparse, say what is missing.
