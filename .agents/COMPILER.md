# Compiler selection and build paths

## Resolve the module before debugging a bundler

The [public compiler type](../packages/taro/types/compile/compiler.d.ts)
accepts a string or an object. The [platform base](../packages/taro-service/src/platform-plugin-base/platform.ts)
normalizes the type, falling back to Webpack 5 for an unrecognized or
omitted value. Earlier CLI checks can reject a configuration before this step.

[Mini](../packages/taro-service/src/platform-plugin-base/mini.ts) and
[web](../packages/taro-service/src/platform-plugin-base/web.ts) choose a
default module, apply `resolveRunnerPkg` and load the result from the app
path. An explicit `compiler.runner` overrides that module. An empty string
or one with surrounding whitespace is rejected. Record both the normalized
type and resolved module. A type-based hook can still run when a different
implementation is loaded.

For example, the [shared runtime guard](../packages/taro-cli/src/presets/commands/build.ts)
checks the effective compiler type. The supported case requires React,
Weapp and Webpack 5, with further constraints on plugin builds, prerendering
and independent subpackages. Passing this guard alone says nothing about
support in a custom runner.

## Follow the selected implementation

- [Webpack 5 mini](../packages/taro-webpack5-runner/src/index.mini.ts) builds
  a combination, attempts dependency prebundling and calls `runMiniBuild`.
  A prebundle warning can explain a slow successful build.
- [Rspack mini](../packages/taro-rspack-runner/src/index.mini.ts) supplies
  its own combination and compiler factory to the same
  [runner utilities](../packages/taro-runner-utils/src/bundler/runner.ts).
  For asset hook differences on [Rspack H5](../packages/taro-rspack-runner/src/index.h5.ts),
  check `wrapAssetsForModifyHook` and the dev server adapter.
- [Vite mini](../packages/taro-vite-runner/src/index.mini.ts) builds a
  `TaroCompilerContext`, installs the mini preset and user plugins, and
  applies `modifyViteConfig`. Check plugin order and resolved IDs there.

For an unexpected H5 or mini entry, inspect the package entry points for
[Webpack 5](../packages/taro-webpack5-runner/index.js),
[Rspack](../packages/taro-rspack-runner/index.js) and
[Vite](../packages/taro-vite-runner/index.js). The first two use
`TARO_PLATFORM=web` for H5. Vite's [web check](../packages/shared/src/is.ts)
also accepts `TARO_ENV=h5`. Use a fresh process when changing targets to
avoid reusing a cached entry module.

Check the [runner matrix](RUNNER_COMPATIBILITY.md) for existing evidence
and use the [comparison skill](skills/taro-runner-compatibility/SKILL.md)
for shared changes. Compare emitted files and a running fixture separately from
the mocked selection tests. For rebuilds include the exact edit and verify
that obsolete assets or references disappear.
