---
applyTo: 'packages/project-graph/**'
---

# Taro project graph

- Trace one route or component from a fixture through the parser and resolver
  into the query result. Distinguish missing, ambiguous and unresolved inputs.
  Check analyzer status before drawing conclusions from an empty result.
- For cache changes compare a fresh graph, a cache hit and the graph after
  editing or removing a dependency. Isolate the fixture and close watchers.
- Compare affected CLI, JSON and MCP results with the same query inputs.
  Keep schema and snapshot metadata consistent. Test tool handlers locally
  with synthetic data and check what paths or source details they expose.
- Run `pnpm --filter @tarojs/project-graph run test:ci`. For the built CLI
  follow the [fixture example](../../.agents/skills/taro-issue-reproduction/SKILL.md#trace-a-page-or-component).
