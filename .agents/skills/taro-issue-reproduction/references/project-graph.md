# Trace a page or component

For a missing route or component, use the built project graph CLI on a
local fixture. It writes `.taro/graph.cache.json` under the project root.
Use a temporary example and keep real project metadata intact. Build with
`pnpm --filter @tarojs/project-graph build` if the CLI is missing or stale.

```sh
(
  set -e
  fixture=$(mktemp -d)
  trap 'rm -rf "$fixture"' EXIT
  cp -R tests/__tests__/fixtures/common-style/src "$fixture/"
  echo '{"dependencies":{"@tarojs/plugin-framework-react":"*","react":"*"}}' > "$fixture/package.json"
  node packages/project-graph/dist/cli.js --root="$fixture" --route=/pages/index/index
  node packages/project-graph/dist/cli.js --root="$fixture" \
    --component="file:$(realpath "$fixture/src/components/title/index.jsx")" --limit=5
)
```

Expect the index page and a dependency on `@tarojs/components` for Title.
Try `--route=/pages/missing` separately as a control (exit 1). With no
framework metadata, route lookup can succeed while JSX references are
missing. Check the framework and analyzer status with a separate `--json`
call. That option returns the whole graph even when a selector is supplied.
Keep absolute paths private. Confirm graph findings in the affected build.
