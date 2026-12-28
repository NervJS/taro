---
applyTo: 'packages/rollup-plugin-copy/**,packages/taro-plugin-*/**'
---

# Taro plugins

- Identify the registered command, hook or runtime entry. Compare a project
  with the plugin disabled against one with explicit options. Check that a
  second build or registration does not duplicate injected code or listeners.
- For generated files, inspect the destination and preserve existing user
  content on failure. Exercise generators in a temporary project.
- Test uploads, requests and devtools connections with local doubles. Check
  error propagation and redact credentials and private URLs from diagnostics.
  Keep publishing and connections to external services out of validation.
- For the Rollup copy plugin, verify nested destinations and two watch
  edits. Check duplicate subscriptions and clean up fixture watchers.
