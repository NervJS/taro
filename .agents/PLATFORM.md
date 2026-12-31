# Platform registration and API exposure

## Build-time registration

Compare [Weapp](../packages/taro-platform-weapp/src/index.ts) and
[H5](../packages/taro-platform-h5/src/index.ts). Both register a platform
and start a program. Their configuration sections are `mini` and `h5`
respectively. Trace the selected plugin before changing shared defaults.

- The [Weapp program](../packages/taro-platform-weapp/src/program.ts) supplies
  `wx`, file extensions, a [template](../packages/taro-platform-weapp/src/template.ts)
  and runtime paths. For a property that disappears, compare the source
  component, emitted WXML and serialized page update. Check the renderer
  too. Weapp adjusts the input cursor color for Skyline during app config
  processing.
- The [H5 program](../packages/taro-platform-h5/src/program.ts) resolves an
  API library, component aliases and bundler hooks. When an import works
  with just one compiler, compare the transformed import and final alias
  before changing the browser implementation.

## Runtime API exposure

1. Start with [public declarations](../packages/taro/types/api) and the
   [shared API object](../packages/taro-api/src/index.ts). The
   [Taro entry](../packages/taro/index.js) calls `initNativeApi` when
   registered. Check the platform and framework runtime imports if methods
   are missing. Both [React](../packages/taro-framework-react/src/runtime/index.ts)
   and [Vue 3](../packages/taro-framework-vue3/src/runtime/index.ts) register hooks.
2. On Weapp the [runtime](../packages/taro-platform-weapp/src/runtime.ts)
   merges the host configuration. [initNativeApi](../packages/taro-platform-weapp/src/apis.ts)
   passes `wx` and platform overrides to [processApis](../packages/shared/src/native-apis.ts).
   Trace the API list, promise handling and option translation. For example,
   `showShareMenu` translates `showShareItems` into host menu names.
3. On H5 trace the [API exports](../packages/taro-platform-h5/src/runtime/apis/index.ts)
   to the [browser implementations](../packages/taro-h5/src/api).
   Dynamic `canIUse` reads generated definitions. A method export, a positive
   capability check and working browser behavior are separate observations.

For a new method or a support discrepancy use the
[API audit](skills/taro-platform-api-audit/SKILL.md). Check each additional
target's own registration and host contract before sharing a fix.
