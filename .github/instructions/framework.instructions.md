---
applyTo: 'packages/taro-framework-*/**,packages/taro-react/**,packages/taro-components-library-*/**'
---

# Taro framework adapters

- Follow framework registration into the selected compiler hooks and the
  runtime entry. Check generated imports and aliases for the affected
  target before changing the shared [runtime](../../.agents/RUNTIME.md).
- For React, distinguish React and Preact aliases and check the reconciler
  for renderer changes. For Vue 3, test an SFC through the template compiler.
  For Solid, check the JSX transform and component bindings.
- Keep each framework's mount, update and unmount behavior intact. Exercise
  a second mount when changing listeners, lifecycle hooks or app state.
- For shared build hooks, run the same target with a second framework.
  The [runner matrix](../../.agents/RUNNER_COMPATIBILITY.md) distinguishes
  emitted files from execution in a simulated host.
