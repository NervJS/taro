# Trace a Taro project graph

Use a local [project graph](../../../packages/project-graph/src/schema.ts) exported
with `--json` (schema 2.0.0). The [fixture example](../../skills/taro-issue-reproduction/SKILL.md#trace-a-page-or-component)
shows how to prepare a disposable app. The graph CLI writes a cache in the
app. The report only reads JSON and never opens project paths or runs app code.

With the fixture still present, run from the Taro root in a shell that
supports pipelines. The following queries use the React common-style app.

```sh
node packages/project-graph/dist/cli.js --root="${fixture:?Set fixture to the disposable app root}" --json |
  node -e 'const graph = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
    console.log(JSON.stringify({ graph, component: "Title", limit: 10 }))' |
  node .agents/maintenance/src/report.ts graph -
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
