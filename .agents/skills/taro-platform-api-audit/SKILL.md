---
name: taro-platform-api-audit
description: Audit support for a Taro API across platforms. Use to check a support annotation, missing export, callback or Promise mismatch, native adapter, or discrepancy between generated capabilities and actual behavior.
---

# Audit one API across targets

Record the method, import form, platform versions, framework and compiler.
Use the same input for each target. Distinguish the synchronous method,
async method and task object where applicable.

## Trace each claim

1. Check signatures, option defaults and `@supported` in the
   [public declarations](../../../packages/taro/types/api). Note version
   constraints and required permissions.
2. Follow the [platform path](../../PLATFORM.md). Check the built import
   and any compile-time replacements. For H5 inspect both the implementation
   and generated capability data. For mini programs inspect API enumeration,
   option translation, the promise list and host availability. A method
   delegated through `processApis` may have no named implementation.
3. Exercise success, invalid input and host failure. For async APIs capture
   callback order, completion count, rejection value and returned task
   methods. Check cleanup and partial effects for operations that mutate
   state. Use synthetic data, scoped fixtures and disposable storage.

## Example with batch storage

Compare [the contract](../../../packages/taro/types/api/storage/index.d.ts)
with [H5 storage](../../../packages/taro-h5/src/api/storage/index.ts).
Check what happens to an existing value when a later write fails. For
reads, preserve input order and distinguish zero from a missing value.

```sh
pnpm --filter @tarojs/taro-h5 test --runInBand --runTestsByPath __tests__/storage/batch.test.ts
```

The [H5 Jest setup](../../../packages/taro-h5/jest.config.ts) maps Taro
imports to source and uses jsdom. Check a built app separately for alias
or capability issues. Leave Weapp host behavior unverified until tested
with the relevant base library.

Return one row per method and target with declared support, resolved
implementation, observed result, environment and evidence. Mark gaps as
a declaration mismatch, export or adapter defect, host limitation or
unverified. State the narrowest next test for each unresolved gap.
