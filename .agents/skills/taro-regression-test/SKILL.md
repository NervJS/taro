---
name: taro-regression-test
description: Turn a known Taro failure into a focused regression test or assess whether a fix is protected. Use when adding coverage for a reported bug, a missing negative case or a previously broken build.
---

# Guard a Taro fix

If the failing input is still unknown, start with
[issue reproduction](../taro-issue-reproduction/SKILL.md). Once isolated,
identify the smallest public observation that distinguishes broken and
working behavior. Preserve one nearby case that must continue to work.

## Pick the boundary that can fail

- CLI option rejected too late. Extend the table in
  [shared-runtime-build.spec.ts](../../../packages/taro-cli/src/__tests__/shared-runtime-build.spec.ts).
  Check the diagnostic and whether platform dispatch ran. Cover the
  string and object forms when normalization matters.
- Wrong file or stale output. Use a [runner fixture](../../../packages/taro-rspack-runner/tests/mini-e2e.spec.ts).
  Check the emitted reference and its destination. For watch failures,
  wait for build completion, edit the same file twice and verify each new
  value. Close watchers and remove only the fixture created by the test.
- Listener called twice. Use the [runtime tests](../../../packages/taro-runtime/tests/event-dispatch-mutation.spec.ts).
  Assert call order during removal and dispatch again to verify retained
  listeners. Avoid coupling the assertion to the listener array layout.
- Host behavior differs. Use the [API audit](../taro-platform-api-audit/SKILL.md)
  to distinguish a wrapper error from a missing native capability.

## Establish that the test detects the bug

Run the new assertion before the fix when possible. Confirm the expected
failure and the passing control. For compiled consumers check
[artifact provenance](../../ARTIFACTS.md) and rebuild after the fix.
Repeat the same command, then run the owning suite. Example focused cases
from the repository root follow.

```sh
pnpm --filter @tarojs/cli test --runInBand shared-runtime-build.spec.ts
pnpm --filter @tarojs/runtime test tests/event-dispatch-mutation.spec.ts
```

If only the fixed version is available, preserve the working tree and
report that the failing baseline was unavailable. A collection error cannot
establish the regression. Record the trigger, assertion, control, commands
and before/after outcomes. Mention any untested platform or build mode.
