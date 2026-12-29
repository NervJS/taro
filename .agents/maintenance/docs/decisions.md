# Taro decisions and regression checks

These notes connect a design constraint to an observed failure or trade-off.
Use the cited revisions when available locally. Recheck the linked source
when changing the behavior. A section title is its key in the context report.

## Runner selection

The compiler type drives hooks and defaults while an explicit runner selects
the module. A custom runner can pass a type guard and load different code.
Trace both values through [the platform base](../../../packages/taro-service/src/platform-plugin-base)
and compare a default, an explicit override and an invalid override. See
`7f02179ecf` and [compiler selection](../../COMPILER.md).

## Watch dependencies

Theme files and tab icons can bypass the module graph. Register the absolute
source path in the existing or missing dependency set so creation and edits
reach the watcher. Verify two edits and a fresh build with the same input.
See `b2276e889f`, [the shared plugin](../../../packages/taro-runner-utils/src/bundler/miniPlugin.ts)
and [the Rspack mini E2E suite](../../../packages/taro-rspack-runner/tests/mini-e2e.spec.ts).

## Shared runtime

The split runtime uses Weapp asynchronous loading and a React-specific
entry. The child build cannot rely on the parent build's framework aliases.
Check the CLI rejection path as well as the actual runner. See `e4296978c8`,
[build guards](../../../packages/taro-cli/src/presets/commands/build.ts) and
[their tests](../../../packages/taro-cli/src/__tests__/shared-runtime-build.spec.ts).

## Event lifetime

A once listener must be consumed before reentrant dispatch. Repeating a
dispatch and removing a listener exercise different state transitions.
Check invocation order and identity across both. See `32ef70b2b7`,
[event dispatch](../../../packages/taro-runtime/src/dom/event-target.ts) and
[once tests](../../../packages/taro-runtime/tests/event-once.spec.ts).

## React hot reload

Page context must survive module replacement within one runtime. Putting
state on the global object risks sharing it between independent runtimes.
Exercise both replacements and isolated bundles. See `ddfeba214b`,
[React metadata](../../../packages/taro-framework-react/src/runtime/react-meta.ts)
and [the isolation test](../../../tests/__tests__/react-meta-isolation.spec.ts).

## Platform support

An H5 capability key may describe an unsupported stub. A Weapp method can
be supplied dynamically by the host. Check the [export and host paths](../../PLATFORM.md)
before changing support annotations. For storage, test callbacks and
promise failures, including errors after an earlier write. See `2b04520cd0`
and [batch tests](../../../packages/taro-h5/__tests__/storage/batch.test.ts).

## Generated projects

Template renaming can change dotfiles and extensions together. Check
collisions at final destinations and preserve pre-existing user files.
JS tests that mock the binding can miss generator behavior. Verify a
real generated tree. See `a8a0789620`, [the creator](../../../crates/taro_init/src/creator.rs)
and [the binding guide](../../BINDING.md).
