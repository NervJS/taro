// with-weapp runs unsuffixed JSX suites and excludes utils in its Jest config.
export const testFile = /(?:\.spec|[.-]test)\.[cm]?[jt]sx?$|\/tests\/.*\.rs$|^packages\/taro-components\/__tests__\/[^/]+\.e2e\.ts$|^packages\/taro-with-weapp\/__tests__\/(?![^/]*utils)[^/]+\.jsx$/

export type Grep = (files: string[], ...patterns: string[]) => string

export function getOrCreate<K, V> (map: Map<K, V>, key: NoInfer<K>, create: () => NoInfer<V>): V {
  const existing = map.get(key)
  if (existing !== undefined) return existing
  const value = create()
  map.set(key, value)
  return value
}

// Git grep -z separates file names from matching lines with NUL. Historical
// trees prefix paths with a revision. Keep indentation for callers that need it.
export function * grepRecords (lines: string): Generator<[string, string]> {
  for (const line of lines.split('\n')) {
    const [path, code] = line.split('\0')
    if (code) yield [path.replace(/^[a-f0-9]{40,64}:/, ''), code]
  }
}
