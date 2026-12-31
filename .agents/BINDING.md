# Native project generation and SWC plugins

These paths produce different binaries. Check the consumer first.

## Node loads a platform-specific binding

1. Inspect the CLI's [project](../packages/taro-cli/src/create/project.ts),
   [page](../packages/taro-cli/src/create/page.ts) or
   [plugin](../packages/taro-cli/src/create/plugin.ts) arguments. Compare
   names and optional values with [binding.d.ts](../crates/native_binding/binding.d.ts).
2. Follow the exported N-API function in [native_binding](../crates/native_binding/src/lib.rs).
   For example, `create_project` passes fields into `Project::new` and
   forwards the callback map. Check which layer supplies defaults for omitted
   fields. Test a rejected call as well as successful generation.
3. Follow [Project::create](../crates/taro_init/src/project.rs) into the
   [creator](../crates/taro_init/src/creator.rs). Compare the input
   [template](../packages/taro-cli/templates/default), destination paths
   and rendered content. Use a disposable destination. Check collisions
   after renaming dotfiles and preserve pre-existing user files. For example,
   a TypeScript project can convert regular JS files to TS while retaining
   a JS ESLint config. Check both final paths before writing either file.

For Rust-only generator changes start with `cargo test -p taro_init`.
For the JS boundary use the [binding build and tests](DEVELOPMENT.md#choose-checks-by-change).
The [manifest suite](../crates/native_binding/__test__/default-template-dependencies.spec.mjs)
renders a real template. Some CLI tests [mock the binding](../packages/taro-cli/src/__tests__/project.spec.ts).

The [loader](../crates/native_binding/binding.js) can select a platform
package when a local binary is absent. To verify the path in a fresh Node
process after building, run from the repository root.

```sh
node -e "require('./crates/native_binding/binding.js'); console.log(Object.keys(require.cache).filter(f => f.endsWith('.node')))"
```

Check the path and rebuild time before attributing a passing test to local
Rust changes. Inspect any regenerated declarations against the intended API.

## SWC loads a WebAssembly transform

The [Cargo aliases](../.cargo/config.toml) select the three plugin crates.
The [helper](../packages/taro-helper/src/utils.ts) references the define
config transform. The [Webpack 5 mini loader](../packages/taro-webpack5-runner/src/loaders/miniCompilerLoader.ts)
references the compile mode transforms. Verify that the fixture enables
the specific transform and inspect its output.

Run `cargo test-swc-plugins` and follow the [local WASM steps](DEVELOPMENT.md#test-local-swc-changes).
Verify the installed bytes as described in [Artifacts](ARTIFACTS.md).
Rebuilding the Node binding does not replace the WASM files.
