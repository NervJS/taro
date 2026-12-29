# Compare runner outputs

Pick the checks that exercise the contract.

```sh
TS_NODE_PROJECT=tsconfig.test.json pnpm --filter @tarojs/tests test --ci --runInBand --runTestsByPath __tests__/web-runner.spec.ts
pnpm --filter @tarojs/cli test --runInBand shared-runtime-build.spec.ts
pnpm --filter @tarojs/webpack5-runner test
pnpm --filter @tarojs/vite-runner test
pnpm --filter @tarojs/rspack-runner run test:ci
node .agents/skills/taro-runner-compatibility/scripts/compare-mini.ts
```

- The first command checks H5 and mini program module selection with mocked
  package loading. It pins the test project's TypeScript config so Jest
  cannot pick up a parent workspace's target. Its setup regenerates
  `tests/__tests__/bundled/globby/index.js`.
  Check for local work there before running and keep incidental output out of the patch.
- The CLI suite checks restrictions such as Weapp `--shared-runtime`. Verify
  which compiler each assertion covers. An explicit rejection can be intentional.
- Runner suites cover different cases. For a parity claim, run the same
  fixture through each implementation. The shared `tests/__tests__/utils/compiler.ts`
  helper imports Webpack 5 directly. Verify actual runner resolution before
  reusing a fixture. Compare emitted paths, config and runtime behavior.
  For watch mode, make the same edit after each initial build.
- The [comparison script](../scripts/compare-mini.ts) builds the React and
  Vue 3 fixtures with each compiler in a fresh CLI process. It checks the
  loaded runner and manifest page list, then checks that the app script,
  page script and page template are nonempty. Subpackage reproductions also
  check the group and its scripts. Inspect base template references and
  platform loop directives separately. Pass an adapter
  such as `qq` or `swan` to change the default `weapp` target. For Vite, make
  `@vitejs/plugin-react` or both `@vitejs/plugin-vue` and
  `@vitejs/plugin-vue-jsx` resolvable from the framework plugin. A missing
  plugin prints `SKIP`. Count only `PASS` lines as verified builds.
  Capture both output streams and use the [local report](../../../maintenance/README.md#compatibility)
  to summarize existing logs without rerunning the builds.
