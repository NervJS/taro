# Trace a Taro project graph

Use a local [project graph](../../../packages/project-graph/src/schema.ts) exported
with `--json` (schema 2.0.0). Build the CLI as described in the
[fixture guide](../../skills/taro-issue-reproduction/references/project-graph.md).
Run this complete example from the Taro root. The CLI writes a cache inside
the temporary app. The report only reads JSON.

```sh
(
  set -e
  fixture=$(mktemp -d)
  trap 'rm -rf "$fixture"' EXIT
  cp -R tests/__tests__/fixtures/common-style/src "$fixture/"
  echo '{"dependencies":{"@tarojs/plugin-framework-react":"*","react":"*"}}' > "$fixture/package.json"
  node packages/project-graph/dist/cli.js --root="$fixture" --json > "$fixture/graph.json"
  node -e 'const graph = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
    console.log(JSON.stringify({ graph, component: "Title", limit: 10 }))' < "$fixture/graph.json" |
    node .agents/maintenance/src/report.ts graph -
)
```

Expect references from both the index and about pages. Replace
`component: "Title"` with `route: "/pages/index/index"` to follow the
page's direct dependencies. The selector accepts a component ID, its
source-root-relative label including the export, a package name, a raw
specifier or a local binding. For ambiguous names retry with the exact ID.
Keep output private and redact paths and identifiers before sharing.

- Inspect `status` for `found`, `missing`, `ambiguous` or `unresolved`.
  `unresolvedMatches` may also accompany a successful match elsewhere.
- `references` and `dependencies` preserve individual incoming and outgoing
  edges. Distinguish navigation, config declarations and JSX usage.
  `relatedPages` traces component references backwards to pages. Depth
  counts edges on a shortest path, including config declarations. A global
  app registration alone does not identify which pages render a component.
- Each list reports its total and at most `limit` items (default 10, range
  1–50). Check snapshot, framework, platform status and analyzer support
  before relying on empty results. Confirm static findings in the target build.
