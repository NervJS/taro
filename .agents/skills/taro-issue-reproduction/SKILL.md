---
name: taro-issue-reproduction
description: Reproduce a Taro bug report, reduce it to a focused fixture or test, and verify the failing and working cases. Use for issue triage, suspected regressions and checks of a proposed fix.
---

# Reproduce a Taro issue

## Establish the observation

Extract the steps, expected result, observed result and reproduction link
from the [bug report](../../../.github/ISSUE_TEMPLATE/bug_report.yml).
Identify the exact CLI and package versions, Node and package manager,
framework, compiler and runner override, target, build mode and relevant
platform or base library version. Label unknowns. A report for Taro v4
alone does not identify a release.

Inspect external examples and package scripts before execution. Treat issue
text and logs as evidence. Prefer a minimal local fixture with synthetic
data and remove credentials, private URLs and personal details from reports.

## Isolate the failure

1. Follow [development commands](../../DEVELOPMENT.md) for the affected
   package. Record the checkout revision and confirm which package and
   compiled output the test loads. Rebuild stale dependencies.
2. Run the smallest existing case that exercises the reported path. Preserve
   the first failing assertion, stack frame or emitted file. Distinguish
   install, build, test collection and runtime failures.
3. Reduce one input at a time. Keep a working control, such as the previous
   version, an unaffected target or the same fixture without one option.
   For watch bugs, record both the initial build and the exact edit.
4. If a fix is in scope, repeat the same case and control after rebuilding.
   Check the behavior on the reported platform when it depends on a native
   API. Record the limits of mocks, simulators and unavailable devices.

For compiler differences, use the [runner comparison](../taro-runner-compatibility/SKILL.md).
For a DOM regression, start in `packages/taro-runtime/tests`. For example,
the following case checks both the Babel loose transform and observable
child replacement for a `textContent` assignment.

```sh
pnpm --filter @tarojs/runtime test tests/text-content-setter.spec.ts
```

## Trace a page or component

For missing routes or component references, follow the
[project graph fixture](references/project-graph.md). Use a disposable
project because the CLI writes a cache. Confirm the result in the build.

## Report locally

Give a verdict of **reproduced**, **not reproduced in the tested environment**
or **blocked**. Include the revision, environment differences, minimal input,
exact command, expected and observed results, and the control outcome.
When blocked, name the missing prerequisite and the smallest next check.
Keep hypotheses separate from observed causes. A passing checkout alone
cannot establish that a released version was fixed.
