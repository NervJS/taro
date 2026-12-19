/**
 * [rspack-compat] 补全 `@tarojs/runtime` / `@tarojs/shared` 别名
 *
 * 原因：runner-utils 的 `getMiniResolveConfig` / `getH5ResolveConfig` 以项目根目录（appPath）为
 * basedir 解析这两个包，用户项目未直接依赖它们时（如 pnpm 严格模式下只装了 @tarojs/rspack-runner）
 * 会解析出 `null`，别名失效。原 PR 在共享层加了 `fallbackResolve` 参数处理这种情况，现收回到 Rspack 侧。
 *
 * 处理：解析失败时回退到 rspack-runner 自身依赖里的包路径。
 * 移除条件：共享层解析不到时不再产出 `null` 别名，或确认 rspack-runner 的使用场景下不会出现该情况。
 */
const RUNTIME_PACKAGES = ['@tarojs/runtime', '@tarojs/shared'] as const

export function fillMissingRuntimeAlias<T extends { alias: Record<string, any> }> (resolve: T): T {
  for (const name of RUNTIME_PACKAGES) {
    if (!resolve.alias[name]) {
      resolve.alias[name] = require.resolve(name)
    }
  }
  return resolve
}
