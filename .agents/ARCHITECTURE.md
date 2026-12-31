# Trace a Taro application

Start with the first observable difference. A project generator, a build
plugin and a runtime adapter can all affect the same generated page.

## From a command to a page

1. The [CLI](../packages/taro-cli/src/cli.ts) initializes project configuration,
   constructs the service kernel and selects command, platform and framework
   plugins. Check the project root, mode and environment here if the wrong
   configuration loads.
2. The [kernel](../packages/taro-service/src/Kernel.ts) resolves plugins and
   exposes registration and dispatch through the plugin context. Follow
   `applyPlugins` by hook name. The [build command](../packages/taro-cli/src/presets/commands/build.ts)
   checks options, calls the build start hook and dispatches to the platform.
   A rejected option can prevent runner creation altogether.
3. The [platform](PLATFORM.md) supplies the target's templates, file extensions
   and runtime entry. The framework plugin participates in compilation too.
   For example, the [React plugin](../packages/taro-framework-react/src/index.ts)
   modifies the build chain and runner options. Compare the effective options
   at dispatch with those received by the [runner](COMPILER.md).
4. Inspect the emitted app configuration, page entry, component references
   and runtime imports together. A missing reference can originate in page
   discovery, path rewriting or emission. Trace the first incorrect output
   back through its producer.
5. On a mini program, the [runtime](RUNTIME.md) connects application and
   page lifecycles to the framework, sends updates to the host and dispatches
   events back to the tree. For H5, inspect the browser entry and DOM instead.

## Choose a starting point

- A newly created project has the wrong files before its first build.
  Follow the [generator and native binding](BINDING.md).
- A source change has no effect. Check the [loaded artifacts](ARTIFACTS.md)
  and distinguish a workspace build from packages installed by the fixture.
- An API is typed but missing at runtime. Follow the
  [platform API audit](skills/taro-platform-api-audit/SKILL.md).
- A symptom returns after several fixes. Use the
  [defect history](skills/taro-defect-hotspots/SKILL.md) to find the shared
  invariant before adding a [regression test](skills/taro-regression-test/SKILL.md).
- A build or update becomes slower. Establish a
  [performance baseline](skills/taro-performance/SKILL.md) before changing code.
