import TaroRemoteRuntimeModule from '../src/webpack/TaroRemoteRuntimeModule'

// 模拟同一依赖图在两次编译中的不同分块和模块遍历顺序。
function getDepsMap (platform: string, watchMode: boolean, reverse = false) {
  const runtime = new TaroRemoteRuntimeModule(platform)
  const chunks = [
    { id: 'page-b', modules: ['z', 'a'] },
    { id: 'page-a', modules: [7, 'a'] }
  ]
  if (reverse) {
    chunks.reverse().forEach(chunk => chunk.modules.reverse())
  }
  Object.assign(runtime, {
    compilation: {
      compiler: { watchMode },
      chunks,
      moduleGraph: { getModule: dep => dep }
    },
    chunkGraph: {
      getChunkModulesIterableBySourceType: chunk => chunk.modules.map(id => ({
        id, internalRequest: `./${id}`, shareScope: 'default', dependencies: [{ id: 'external' }]
      })),
      getModuleId: module => module.id
    }
  })
  return runtime.getDepsMap()
}

it('emits stable remote mappings across mini watch builds', () => {
  const initial = getDepsMap('mini', true)
  expect(JSON.stringify(getDepsMap('mini', true, true))).toBe(JSON.stringify(initial))
  expect(initial.chunkToRemotesMapping).toEqual({ 'page-a': [7, 'a'], 'page-b': ['a', 'z'] })
  expect(initial.idToExternalAndNameMapping).toEqual({
    7: ['default', './7', 'external'],
    a: ['default', './a', 'external'],
    z: ['default', './z', 'external']
  })
})

it.each([['web', true], ['mini', false]] as const)('preserves traversal order for %s with watchMode=%s', (platform, watchMode) => {
  const mapping = getDepsMap(platform, watchMode)
  expect(Object.keys(mapping.chunkToRemotesMapping)).toEqual(['page-b', 'page-a'])
  expect(mapping.chunkToRemotesMapping['page-b']).toEqual(['z', 'a'])
  expect(Object.keys(mapping.idToExternalAndNameMapping)).toEqual(['7', 'z', 'a'])
})
