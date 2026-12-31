// 默认并发上限：控制 fd 压力；超大入口规模的项目需要更高并发才能避免死锁，可显式配置。
const MAX_MAX_PARALLEL_FILE_OPS = 1024

// 嵌套依赖加载的余量：全部入口模块等待时仍需空闲槽位让 collectedDeps 的 this.load() 流动。
const NESTED_LOAD_SLACK = 24

export function getMaxParallelFileOps (configured?: number, entryCount?: number): number {
  if (typeof configured === 'number') {
    return configured
  }

  return Math.min(MAX_MAX_PARALLEL_FILE_OPS, (entryCount ?? 0) + NESTED_LOAD_SLACK)
}

// 构建入口数量：组件构建模式（isBuildNativeComp）下 getPages() 返回空数组，入口来自 components；
// 原生页面只 emitFile 不会等待嵌套 this.load()，不计入。
export function getBuildEntryCount (viteCompilerContext: {
  taroConfig?: { isBuildNativeComp?: boolean }
  pages?: ReadonlyArray<{ isNative: boolean }> | undefined
  components?: { length: number } | undefined
}): number {
  if (viteCompilerContext.taroConfig?.isBuildNativeComp) {
    return viteCompilerContext.components?.length ?? 0
  }

  return viteCompilerContext.pages?.filter(page => !page.isNative).length ?? 0
}

// 默认并发必须在所有用户插件的 options hook 之后填充：先写入 maxParallelFileOps 会让 Rollup
// 忽略后续插件对旧字段 maxParallelFileReads 的配置。该插件以 enforce: 'post' 注册、由
// index.harmony.ts 追加到插件数组末尾，且 hook 声明为 order: 'post'（Rollup 会按 hook 的
// order 再排序，仅靠插件顺序拦不住用户的后置 hook），仅在两个字段均未配置时生效。
export function defaultMaxParallelFileOpsPlugin (viteCompilerContext: Parameters<typeof getBuildEntryCount>[0]): {
  name: string
  enforce: 'post'
  options: {
    order: 'post'
    handler: (opt: { maxParallelFileOps?: number, maxParallelFileReads?: number }) => void
  }
} {
  return {
    name: 'taro:vite-harmony-default-max-parallel-file-ops',
    enforce: 'post',
    options: {
      order: 'post',
      handler (opt) {
        if (opt.maxParallelFileOps === undefined && opt.maxParallelFileReads === undefined) {
          opt.maxParallelFileOps = getMaxParallelFileOps(undefined, getBuildEntryCount(viteCompilerContext))
        }
      },
    },
  }
}
