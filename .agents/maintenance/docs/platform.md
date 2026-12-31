# Platform build inputs

```sh
node .agents/maintenance/src/report.ts platforms
```

Run from the trusted repository root. Each profile checks its package
launcher, compiled entry, selected additional files and key dependencies.
Paths in `entries` are relative to `directory`. The report uses Node module
resolution from the consuming package without loading the target modules.
`withGaps` counts profiles with missing or empty files or unresolved modules.

- H5 checks the browser runtime and API entry. Mini program profiles check
  their individual runtime and dependencies, including the Weapp adapter
  used by QQ. Follow [platform registration](../../PLATFORM.md) to check the
  actual target chosen by an app.
- React Native checks the runner's Metro templates and supporting modules.
  The tracked empty entry marker is intentional. The [RN resolver](../../../packages/taro-rn-supporter/src/taroResolver.ts)
  matches it by path. Verify Metro configuration and app peers in the
  consuming app separately.
- Harmony checks ArkTS, C++ and hybrid packages separately. Inspect the
  actual host project and compiler choice before testing a HAP. A working
  hybrid package alone says nothing about the C++ path.

Use [artifacts](../README.md#artifacts) separately for shared compiler outputs,
timestamps, Vite peer visibility and native binaries. A profile with zero
gaps only establishes that the listed inputs were visible. This command
does not build anything or probe apps, SDKs, signing, devices or services.
