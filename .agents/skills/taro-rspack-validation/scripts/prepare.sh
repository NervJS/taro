#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../../../.."

# CI skips the helper's postbuild copy. Preserve plugins built locally from Rust.
mkdir -p packages/taro-helper/swc
for plugin in packages/taro-helper/swc-backup/*.wasm; do
  destination="packages/taro-helper/swc/${plugin##*/}"
  if [[ ! -s "$destination" ]]; then
    cp "$plugin" "$destination"
  fi
done

# The suites import framework and platform builds directly and invoke the CLI.
# Only the CLI's production dependencies are needed for these builds.
CI=true pnpm -r --aggregate-output \
  --filter '@tarojs/rspack-runner...' \
  --filter-prod '@tarojs/cli...' \
  --filter '@tarojs/react...' \
  --filter '@tarojs/plugin-framework-react...' \
  --filter '@tarojs/plugin-framework-vue3...' \
  --filter '@tarojs/plugin-platform-weapp...' \
  --filter '@tarojs/plugin-platform-alipay...' \
  --filter '@tarojs/plugin-platform-jd...' \
  --filter '@tarojs/plugin-platform-qq...' \
  --filter '@tarojs/plugin-platform-swan...' \
  --filter '@tarojs/plugin-platform-tt...' \
  --filter 'babel-plugin-transform-solid-jsx' \
  run prod
