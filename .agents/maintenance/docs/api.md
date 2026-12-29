# Static API cross-check

Run from the repository root with up to 50 exact API identifiers. Use a
trusted checkout with the workspace dependencies installed.

```sh
printf '%s\n' '{"apis":["batchSetStorage","showShareMenu","getRenderer"]}' | node .agents/maintenance/src/report.ts api -
```

The report locates public `TaroStatic` members and their `@supported`
annotations in declarations reached from the [types entry](../../../packages/taro/types/index.d.ts).
Compare each row with the [platform paths](../../PLATFORM.md).

- **H5** follows named exports from the platform API entry, mapping the
  H5 dist barrels back to TypeScript source. Inspect `at` for the binding
  location. A direct function, factory call, other binding or unsupported
  stub each require a different follow-up. An unresolved export can reflect
  a dynamic assignment or an import outside the inspected modules.
  `capabilityKey` checks only the top-level generated API key. It is null
  without a local definition file, which can also be stale. For example,
  a key can exist for the `showShareMenu` stub.
- **Weapp** records explicit assignments, Promise lists, adapter conditions
  and exclusions. Follow the dispatch site in `weappSources` to the host.
  Empty lists cannot rule out dynamic host enumeration or native promises.
- **Review** entries flag potential discrepancies for inspection. Neither
  a support annotation nor a resolved export proves runtime support.

Use the [platform API audit](../../skills/taro-platform-api-audit/SKILL.md)
for a focused success and failure case. Capture the actual compiler,
framework, browser or device and base library version. Verify callback
order, Promise results and host permissions separately.

## Batch audit

```sh
node .agents/maintenance/src/report.ts api-audit
```

Scan the union of named `TaroStatic` members and named H5 exports in a
single TypeScript program. The scope includes the root declaration files
and API subdirectory reachable from the types entry. External platform
overlays and arbitrary app augmentations are outside this scan. A static
member may be a property rather than a method.

`declared` and `inspected` count distinct names across overloads. `h5Kinds`
partitions those names by export kind. `flagged` counts names that need
review. A name may appear in several groups. Each group shows up to five
examples with source locations. Replay a name using the focused command
above to see every declaration and the evidence for both platforms.

Start with a support claim paired with an explicit H5 stub or a Weapp
exclusion, then trace unresolved exports and missing support tags.
Treat generated capability keys on stubs as a separate signal. They can be
common even for intentionally unsupported methods. Check `capabilityData`
before interpreting an absent group. Confirm any suspected inconsistency
in the relevant host before changing a support annotation.
