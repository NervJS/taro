---
applyTo: 'crates/**,Cargo.toml,Cargo.lock,.cargo/**'
---

# Taro Rust and native bindings

- For project generation, trace options from the CLI through
  `crates/native_binding` to `crates/taro_init`. Check defaults for omitted
  fields and keep JavaScript callers and binding declarations aligned.
- For template changes, check generated destinations, renamed configuration
  files and collisions before writing. Include a case that exercises an
  existing destination when changing overwrite behavior.
- Run `cargo test -p taro_init` for generator changes. Rebuild native code
  with `pnpm build:binding:debug` before `pnpm test:binding`. Verify that
  the local platform binary was loaded when validating a binding fix.
- For SWC changes, test the affected transform and load the newly compiled
  WASM in a consumer. Follow [the local plugin build](../../.agents/DEVELOPMENT.md#test-local-swc-changes)
  after building JS packages. Checked-in backups can hide a Rust change.
