---
applyTo: 'packages/stylelint-taro/**,packages/stylelint-taro-rn/**,packages/stylelint-config-taro-rn/**,packages/eslint-plugin-taro/**,packages/eslint-config-taro/**'
---

# Taro lint rules

- Trace registration and preset defaults through the public plugin entry.
  Confirm which targets enable a rule before changing its defaults.
- Pair rejected input with a nearby valid example. Assert the diagnostic
  location and message, including an option that disables the check.
- For styles, check vendor prefixes, interpolated values and platform units.
  For autofixes, run the rule again on the result and preserve comments.
