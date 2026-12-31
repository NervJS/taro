const DEFAULT_MAX_PARALLEL_FILE_OPS = 1000

export function getMaxParallelFileOps (configured?: number): number {
  if (typeof configured !== 'number') {
    return DEFAULT_MAX_PARALLEL_FILE_OPS
  }

  return configured <= 0 ? configured : Math.max(configured, DEFAULT_MAX_PARALLEL_FILE_OPS)
}
