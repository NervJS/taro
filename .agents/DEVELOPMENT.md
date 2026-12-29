# Taro development commands

Use Node.js 24 and the pnpm version pinned in the root
[`package.json`](../package.json). Keep changes compatible with the full
`engines.node` range. Run commands from the workspace root.

## Install and build

For the Rspack suites, use the same preparation as the
[Copilot setup workflow](../.github/workflows/copilot-setup-steps.yml).
The install skips lifecycle hooks, including the CLI's global plugin
installation. The script builds the workspace packages needed by the tests.

```sh
pnpm -r install --frozen-lockfile --ignore-scripts
bash .agents/skills/taro-rspack-validation/scripts/prepare.sh
```

For general development, use `pnpm -r install --frozen-lockfile` and
`pnpm build`. Use `pnpm build:serial` on memory-constrained machines.
The full build can regenerate tracked H5 and Harmony API definitions.
Inspect `git status --short` before and after the build.

## Choose checks by change

Start with the [local validation plan](maintenance/README.md#plan) for a
mixed diff. Run focused checks before broad suites and record any gaps.

- **Public declarations** — Run `pnpm exec tsc -p tests/types` to check
  [consumer fixtures](../tests/types) without emitting JS. Add a rejected
  input alongside accepted calls. This skips declaration internals.
- **Agent configuration** — Run `node --test .agents/maintenance/tests/*.test.ts` and `pnpm exec tsc -p .agents/maintenance/tsconfig.json --noEmit`
  for path matching, metadata, links, documented scripts and report logic.
- **Rspack runner** — Follow the [Rspack skill](skills/taro-rspack-validation/SKILL.md)
  for incremental builds and Vitest.
- **CLI** — Build dependencies with `pnpm --filter-prod '@tarojs/service...' run build`,
  then run `pnpm --filter @tarojs/cli build`. For Node version handling, run
  `pnpm --filter @tarojs/cli test --runInBand node-version.spec.ts`.
- **Project generator or native binding** — With Rust installed, run
  `cargo test -p taro_init`, `pnpm build:binding:debug` and `pnpm test:binding`.
  Check generated projects when editing templates.
- **SWC plugin source** — Run `cargo test-swc-plugins`, then follow the WASM
  steps below before exercising a consumer.
- **Other packages** — Run the affected package's `build` and `test:ci` scripts
  where available, then `pnpm lint` for package source changes.

## Test local SWC changes

The helper reads WASM files from `packages/taro-helper/swc`. After building
the JS packages, compile and install the plugins from this checkout.
The Rust toolchain needs the `wasm32-wasip1` target.

```sh
cargo build-swc-plugins
cp target/wasm32-wasip1/release/swc_plugin_*.wasm packages/taro-helper/swc/
```

Reapply the copy after a regular local helper build, which restores the
checked-in plugin backups. The Rspack preparation script preserves installed plugins.
