# Diagnose missing or stale workspace artifacts

Start at the failing import. Record the package resolved from the consumer,
the checkout revision and the first missing path. Run `git status --short`
before and after a rebuild. Keep existing local work intact.

Run the [local artifact report](maintenance/README.md#artifacts) to screen
for missing files, newer inputs and mismatched copies before rebuilding.

## Match the symptom to its producer

- [CLI launcher](../packages/taro-cli/bin/taro) fails before plugin loading.
  Check `packages/taro-cli/dist/cli.js` and the compiled service dependencies.
  Use the CLI sequence in [Development](DEVELOPMENT.md#choose-checks-by-change).
- [Rspack mini tests](../packages/taro-rspack-runner/tests/mini-e2e.spec.ts)
  fail during collection. They directly import compiled runner, framework
  and platform files. Follow the [Rspack setup](skills/taro-rspack-validation/SKILL.md)
  for missing dependencies. Check `dist/index.mini.js` or `dist/index.h5.js`
  under the runner. There is no common `dist/index.js` entry there.
- A generated component is missing. The runner's [postbuild step](../packages/taro-rspack-runner/mv-comp.js)
  copies templates to `dist/template` including `custom-wrapper.js`.
  Use the package build script rather than invoking TypeScript alone.
- H5 feature detection disagrees with exports. Check the
  [definition generator](../packages/taro-platform-h5/build/definition-json/parser.ts)
  and `packages/taro-platform-h5/dist/definition.json`. The
  [postbuild script](../packages/taro-platform-h5/scripts/post-build.mjs)
  also writes a tracked Babel test fixture. Review incidental changes separately.
- A generator cannot load a `.node` file. Check the selected OS, architecture,
  platform package and [binding loader](BINDING.md). JS package builds alone
  do not establish that the local native module is installed.

## Check SWC plugin provenance

The [helper backup script](../packages/taro-helper/scripts/backup.js) normally
copies checked-in WASM into `packages/taro-helper/swc` after a helper build.
It skips this under `CI=true`. The [Rspack preparation script](skills/taro-rspack-validation/scripts/prepare.sh)
fills missing or empty plugins and preserves existing nonempty ones, including
stale copies. After a [local WASM build](DEVELOPMENT.md#test-local-swc-changes)
compare all three installed files with the corresponding build outputs.

```sh
(
  for plugin in compile_mode compile_mode_pre_process define_config; do
    file="swc_plugin_${plugin}.wasm"
    cmp "target/wasm32-wasip1/release/$file" "packages/taro-helper/swc/$file" || exit 1
  done
)
```

A match establishes which bytes are installed. Also exercise the affected
transform in a consumer. For a fresh JS-only checkout the bundled copies
are enough for unchanged plugins. Avoid deleting all workspace outputs
to diagnose a single missing file.
