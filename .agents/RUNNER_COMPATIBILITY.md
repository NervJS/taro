# Runner compatibility evidence

Local baseline on 2026-12-26 at `39756e6717` with the selection and CLI
tests in this change. Taro 4.3.3, Node 24.15.0, pnpm 10.0.0, macOS arm64.
The runners resolved Webpack 5.104.1, Vite 4.5.12 and
`@rspack/core` 2.3.8-canary-afd9ccae-20261209174440.

**Verified** applies only to the assertion in the row. **Blocked** means
unverified due to a missing prerequisite. **Open** means unverified in this
run. **Rejected** means unsupported by design and covered by a negative
test. Keep a missing test or a reproduced gap distinct from a restriction
when [updating the matrix](skills/taro-runner-compatibility/SKILL.md).

## Module selection and CLI guards

| Case                                  | Webpack 5 | Vite     | Rspack   | Evidence               |
| ------------------------------------- | --------- | -------- | -------- | ---------------------- |
| H5 default module by compiler type    | Verified  | Verified | Verified | [Selection][selection] |
| Weapp default module by compiler type | Verified  | Verified | Verified | [Selection][selection] |
| H5 explicit `compiler.runner`         | Verified  | Verified | Verified | [Selection][selection] |
| Weapp explicit `compiler.runner`      | Verified  | Verified | Verified | [Selection][selection] |
| Weapp React `--shared-runtime`        | Verified  | Rejected | Rejected | [Guard][guard]         |

[Selection][selection] mocks module loading. Omitting the compiler selects
Webpack 5 on both targets. An explicit module receives the app path and
build options. The [CLI guard][guard] checks both string and object forms
before platform dispatch. It accepts the default and Webpack 5, rejects
Vite and Rspack, and allows either when the flag is off. The
[implementation](../packages/taro-cli/src/presets/commands/build.ts) checks
the compiler type even when another module is configured.

## Mini program production builds

The CLI builds use the same [React](../tests/__tests__/fixtures/react)
and [Vue 3](../tests/__tests__/fixtures/vue3) inputs across runners. The
[CLI comparison][compare] checks `app.json` for exactly `pages/index/index`
and checks that `app.js`, the page script and the target template are nonempty.
Each compiler runs in a fresh process with an isolated output directory.

| Target | Template | React Webpack 5 | React Vite | React Rspack | Vue 3 Webpack 5 | Vue 3 Vite | Vue 3 Rspack |
| ------ | -------- | --------------- | ---------- | ------------ | --------------- | ---------- | ------------ |
| Weapp  | .wxml    | Verified        | Verified   | Verified     | Verified        | Blocked    | Verified     |
| QQ     | .qml     | Verified        | Verified   | Verified     | Verified        | Blocked    | Verified     |
| Swan   | .swan    | Verified        | Verified   | Verified     | Verified        | Blocked    | Verified     |
| Alipay | .axml    | Verified        | Verified   | Verified     | Verified        | Blocked    | Verified     |
| JD     | .jxml    | Verified        | Verified   | Verified     | Verified        | Blocked    | Verified     |
| TT     | .ttml    | Verified        | Verified   | Verified     | Verified        | Blocked    | Verified     |

Use the CLI results for QQ and Swan. Their [shared tests][platforms] omit
`platformType: 'mini'`, so the [helper](../tests/__tests__/utils/compiler.ts)
defaults to web. The [snapshots](../tests/__tests__/__snapshots__/mini-platform.spec.ts.snap)
contain `index.html` for these cases.

## Additional runner checks

These rows use the linked suites with their own fixtures and mocks.

| Case                                                  | Webpack 5 | Vite | Rspack   | Evidence                                     |
| ----------------------------------------------------- | --------- | ---- | -------- | -------------------------------------------- |
| Weapp React state update in simulated wx              | Open      | Open | Verified | [Mini E2E][mini]                             |
| Weapp Vue 3 execution in simulated wx                 | Open      | Open | Verified | [Mini E2E][mini]                             |
| H5 React build output                                 | Verified  | Open | Verified | [Framework][framework], [Rspack][rspack]     |
| H5 Vue 3 SFC build output                             | Verified  | Open | Verified | [Framework][framework], [H5][h5]             |
| Weapp React subpackage page chunks                    | Verified  | Open | Verified | [Subpackages][subpackages], [Rspack][rspack] |
| Weapp React independent package runtime and templates | Open      | Open | Verified | [Mini E2E][mini]                             |
| Weapp React hybrid native page output                 | Verified  | Open | Verified | [Hybrid][hybrid], [Mini E2E][mini]           |
| Weapp React shared JS chunk paths resolve             | Verified  | Open | Verified | [Split chunks][chunks], [Rspack][rspack]     |
| Weapp React prerender selection and transforms        | Verified  | Open | Verified | [Prerender][prerender], [Mini modes][modes]  |

The Webpack 5 [fixture helper](../tests/__tests__/utils/compiler.ts) aliases
frameworks and components to mocks. Snapshot tests passed with missing
export warnings for Vue helpers and `Button`. Webpack prerender uses a
mock VM. No browser or physical device was exercised. Vite's
[mini DOM test](../packages/taro-vite-runner/tests/mini/dom-globals.spec.ts)
runs a focused bundle in a VM and does not cover an entire page.

## Watch and prebundling

| Case                                                                            | Webpack 5 | Vite | Rspack   | Evidence                     |
| ------------------------------------------------------------------------------- | --------- | ---- | -------- | ---------------------------- |
| Mini prebundle remote mappings stable across reordered watch graphs             | Verified  | Open | Open     | [Graph unit test][prebundle] |
| Weapp React watch after two native component JS edits in an independent package | Open      | Open | Verified | [Mini E2E][mini]             |

The mapping test uses a synthetic graph. Cold and warm dependency
prebundling remain unverified. The watch case changes `CARD_V1` to
`CARD_V2` and then `CARD_V3` and checks the emitted component and runtime reference.

## Reproduce locally

To refresh only the mini program build table from existing logs, use the
[compatibility report](maintenance/README.md#compatibility). Keep the
tested revision and versions with each update. Verify failures and skips
against the logs before changing an existing result.

Follow the [workspace build](DEVELOPMENT.md#install-and-build) first.
The [comparison script][compare] needs compiled packages and the local
framework dependencies. For Vite, expose the matching framework plugins
to Node resolution, for example through `NODE_PATH`. This run used
`@vitejs/plugin-react` 4.7.0 from an offline cache and Vite from the runner.
`@vitejs/plugin-vue` and `@vitejs/plugin-vue-jsx` were unavailable. Check
each `PASS`, `FAIL` or `SKIP` line. A skipped case leaves the command successful.

```sh
for target in weapp qq swan alipay jd tt
do
  node .agents/skills/taro-runner-compatibility/scripts/compare-mini.mjs "$target" || break
done
pnpm --filter @tarojs/cli test --runInBand shared-runtime-build.spec.ts
TS_NODE_PROJECT=tsconfig.test.json pnpm --filter @tarojs/tests test --ci --runInBand --runTestsByPath \
  __tests__/web-runner.spec.ts __tests__/framework.spec.ts __tests__/prerender.spec.ts \
  __tests__/wx-hybrid.spec.ts __tests__/subpackages.spec.ts __tests__/mini-platform.spec.ts \
  __tests__/mini-split-chunks.spec.ts
pnpm --filter @tarojs/webpack5-prebundle test --runInBand TaroRemoteRuntimeModule.test.ts
pnpm --filter @tarojs/webpack5-runner test
pnpm --filter @tarojs/vite-runner test
pnpm --filter @tarojs/rspack-runner run test:ci
```

Check for local edits to `tests/__tests__/bundled/globby/index.js` before
running the shared suite. Its Jest setup regenerates that file.

[selection]: ../tests/__tests__/web-runner.spec.ts
[guard]: ../packages/taro-cli/src/__tests__/shared-runtime-build.spec.ts
[compare]: skills/taro-runner-compatibility/scripts/compare-mini.mjs
[mini]: ../packages/taro-rspack-runner/tests/mini-e2e.spec.ts
[framework]: ../tests/__tests__/framework.spec.ts
[rspack]: ../packages/taro-rspack-runner/tests/rspack-runner.spec.ts
[h5]: ../packages/taro-rspack-runner/tests/h5.spec.ts
[subpackages]: ../tests/__tests__/subpackages.spec.ts
[hybrid]: ../tests/__tests__/wx-hybrid.spec.ts
[chunks]: ../tests/__tests__/mini-split-chunks.spec.ts
[prerender]: ../tests/__tests__/prerender.spec.ts
[modes]: ../packages/taro-rspack-runner/tests/mini-modes.spec.ts
[platforms]: ../tests/__tests__/mini-platform.spec.ts
[prebundle]: ../packages/taro-webpack5-prebundle/__tests__/TaroRemoteRuntimeModule.test.ts
