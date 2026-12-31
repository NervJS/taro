// 默认并发下限：嵌套 load 死锁的临界点是「入口 + 全部入口模块」占满槽位，入口较少时取该值即可，
// 同时保证 fd 受限环境（如 ulimit -n 256）下批量文件打开不会耗尽文件描述符。
const MIN_MAX_PARALLEL_FILE_OPS = 64

// 默认并发上限：控制 fd 压力；超大入口规模的项目需要更高并发才能避免死锁，可显式配置。
const MAX_MAX_PARALLEL_FILE_OPS = 1024

// 嵌套依赖加载的余量：全部入口模块等待时仍需空闲槽位让 collectedDeps 的 this.load() 流动。
const NESTED_LOAD_SLACK = 24

export function getMaxParallelFileOps (configured?: number, entryCount?: number): number {
  if (typeof configured === 'number') {
    return configured
  }

  return Math.min(MAX_MAX_PARALLEL_FILE_OPS, Math.max(MIN_MAX_PARALLEL_FILE_OPS, (entryCount ?? 0) + NESTED_LOAD_SLACK))
}

// 构建入口数量：组件构建模式（isBuildNativeComp）下 getPages() 返回空数组，入口来自 components。
export function getBuildEntryCount (viteCompilerContext: {
  taroConfig?: { isBuildNativeComp?: boolean }
  pages?: { length: number } | undefined
  components?: { length: number } | undefined
}): number {
  if (viteCompilerContext.taroConfig?.isBuildNativeComp) {
    return viteCompilerContext.components?.length ?? 0
  }

  return viteCompilerContext.pages?.length ?? 0
}
