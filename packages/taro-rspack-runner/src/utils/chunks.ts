/**
 * Rspack 下的 chunk 工具函数。
 *
 * webpack5-runner 在 `src/utils/webpack.ts` 里有同名实现；这里单独实现是因为 Rspack 2.x 的
 * chunk 对象与 webpack 不同：chunk.id 不稳定（优先用 name）、chunkGraph 上的部分 API 缺失，
 * 需要结合 compilation.assets 判断 chunk 是否产出了 JS。
 */
export function getChunkIdOrName (chunk: any): string {
  if (chunk?.name) {
    return chunk.name
  }
  if (typeof chunk?.id === 'string') {
    return chunk.id
  }
  return String(chunk?.id ?? '')
}

export function chunkHasJs (chunk: any, chunkGraphOrCompilation: any): boolean {
  if (!chunk) return false
  if (chunk.files) {
    for (const file of chunk.files) {
      if (typeof file === 'string' && file.endsWith('.js')) return true
    }
  }
  const compilation = chunkGraphOrCompilation?.chunkGraph ? chunkGraphOrCompilation : undefined
  const chunkGraph = compilation ? compilation.chunkGraph : chunkGraphOrCompilation
  if (chunk.name && compilation?.assets?.[`${chunk.name}.js`]) {
    return true
  }
  if (chunk.name) {
    if (chunk.name === chunk.runtime) return true
    if (typeof chunk.runtime?.has === 'function' && chunk.runtime.has(chunk.name)) return true
  }
  if (typeof chunkGraph?.getNumberOfEntryModules === 'function' && chunkGraph.getNumberOfEntryModules(chunk) > 0) {
    return true
  }
  if (typeof chunkGraph?.getChunkModulesIterableBySourceType === 'function') {
    const jsModules = chunkGraph.getChunkModulesIterableBySourceType(chunk, 'javascript')
    const iterator = jsModules?.[Symbol.iterator]?.()
    if (iterator && !iterator.next().done) {
      return true
    }
  }
  return false
}

export function collectChunkGroupDeps (
  chunks: Iterable<any>,
  commonChunks: string[],
  getChunkId: (chunk: any) => string = getChunkIdOrName
): Map<string, { name: string }[]> {
  const fileChunks = new Map<string, { name: string }[]>()
  for (const chunk of chunks) {
    const id = getChunkId(chunk)
    if (commonChunks.includes(id)) continue

    const deps: { name: string }[] = []
    for (const group of chunk.groupsIterable || []) {
      group.chunks.forEach((c: any) => {
        const currentChunkId = getChunkId(c)
        if (id === currentChunkId) return
        deps.push({ name: currentChunkId })
      })
    }
    fileChunks.set(id, deps)
  }
  return fileChunks
}
