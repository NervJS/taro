---
applyTo: 'packages/taro-cli/**,packages/taro-service/**,packages/create-app/**'
---

# Taro CLI and service changes

- Trace a command from `packages/taro-cli/src/cli.ts` through the service
  kernel and the registered command in `src/presets/commands`. Check both
  the initial project config and the values supplied by plugins at dispatch.
- For build options, cover omitted, explicit and invalid values. Verify what
  the platform receives. When rejecting a build, check the diagnostic,
  exit status and whether output directories or files have already changed.
- For project creation, follow the [binding path](../../.agents/BINDING.md)
  into `crates/taro_init`. Generate into a temporary directory and inspect
  the resulting scripts, dependencies and platform files.
- Run a focused CLI test after [building its dependencies](../../.agents/DEVELOPMENT.md).
  Exercise the compiled CLI too when the change affects startup or resolution.
