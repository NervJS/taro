import { createRequire } from 'node:module'

// Resolve from the declaring workspace package under pnpm. Keep module names
// fixed and load tools only when the report that needs them runs.
const local = createRequire(import.meta.url)
const graph = createRequire(new URL('../../../packages/project-graph/package.json', import.meta.url))
const runner = createRequire(new URL('../../../packages/taro-runner-utils/package.json', import.meta.url))
const cli = createRequire(new URL('../../../packages/taro-cli/package.json', import.meta.url))

type GlobOptions = { cwd: string, followSymbolicLinks: boolean, ignore?: string[] }
type Picomatch = (patterns: string | string[], options?: { dot: boolean }) => (path: string) => boolean
type Semver = { valid (version: string): string | null, satisfies (version: string, range: string): boolean }
type Validate = ((value: unknown) => boolean) & { errors?: unknown }

export const loadFastGlob = (): { sync (patterns: string[], options: GlobOptions): string[] } => graph('fast-glob')
export const loadYaml = () => graph('js-yaml')
export const loadPicomatch = (): Picomatch => runner('picomatch')
export const loadSemver = (): Semver => cli('semver')
export const loadTypeScript = (): typeof import('typescript') => local('typescript')
export const loadGraphTypeScript = (): typeof import('typescript') => graph('typescript')

// ESLint supplies the draft-07 validator used for offline previews.
export function loadAjv (): new () => { compile (schema: object): Validate } {
  return createRequire(local.resolve('eslint'))('ajv')
}
