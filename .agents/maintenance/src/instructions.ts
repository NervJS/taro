import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { impact } from './impact.ts'

const root = new URL('../../../', import.meta.url)
const directory = '.github/instructions/'

// Use content IDs so edits invalidate a caller's cached copy without any persistent state.
export function contentId (key, body) {
  return createHash('sha256').update(key + '\n' + body).digest('hex')
}

export function knownIds (seen) {
  assert.ok(Array.isArray(seen) && seen.every(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)), 'Invalid content IDs')
  return new Set(seen)
}

export function parseGuide (source, file) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source)
  assert.ok(match && source.slice(match[0].length).trim(), file + ' needs frontmatter and a body')
  const yaml = createRequire(new URL('packages/project-graph/package.json', root))('js-yaml')
  return { metadata: yaml.load(match[1], { filename: file }), body: source.slice(match[0].length).trim() }
}

export function frontmatter (source, file) {
  return parseGuide(source, file).metadata
}

export function instructionSets () {
  const picomatch = createRequire(new URL('packages/taro-runner-utils/package.json', root))('picomatch')
  const suffix = '.instructions.md'
  return readdirSync(new URL(directory, root)).filter(name => name.endsWith(suffix)).sort().map(name => {
    const file = directory + name
    const { metadata: { applyTo }, body } = parseGuide(readFileSync(new URL(file, root), 'utf8'), file)
    assert.equal(typeof applyTo, 'string', file + ' needs an applyTo string')
    const patterns = applyTo.split(',').map(pattern => pattern.trim())
    assert.ok(patterns.every(Boolean), file + ' has an empty glob')
    return { area: name.slice(0, -suffix.length), file, patterns, body, matches: picomatch(patterns) }
  })
}

const checks = {
  agents: 'node --test .agents/maintenance/*.test.mjs',
  cli: 'Check the changed command and the options received by the platform, including invalid input.',
  compiler: 'Run the affected runner suite. Compare the same fixture on a second runner for shared changes.',
  components: 'Check controlled updates, event payloads and remounts in the selected renderer.',
  conversion: 'Check converted templates, relative paths and runtime behavior in a temporary project.',
  framework: 'Exercise mount, update and cleanup with the affected framework and target.',
  h5: 'Test the affected browser API, route or emitted asset URL in the owning package.',
  lint: 'Run the affected rule with valid and invalid inputs and check the diagnostic location.',
  platform: 'Verify the affected adapter and compare a second host for shared API changes.',
  plugins: 'Compare enabled and disabled hooks. Use local doubles for external effects.',
  'project-graph': 'Compare fresh and cached queries, including a missing or ambiguous selector.',
  'react-native': 'Check RN resolution and native behavior. Separate mock, iOS and Android evidence.',
  runtime: 'Run the relevant runtime case and check the host update through a framework adapter.',
  rust: 'Rebuild the changed binding or WASM and verify which artifact the consumer loaded.',
  shared: 'Trace the exported value to two consumers and rebuild compiled dependencies.',
  testing: 'Run the changed case and a neighboring control. Check for mock and snapshot drift.',
  transforms: 'Check transformed output and an unchanged control with the same plugin options.',
  types: 'pnpm exec tsc -p tests/types'
}

// Only suggest known, non-watch commands. Never interpolate PR paths into commands.
const suites = new Map([
  ['taro-rspack-runner', 'pnpm --filter @tarojs/rspack-runner run test:ci'],
  ['taro-webpack5-runner', 'pnpm --filter @tarojs/webpack5-runner test'],
  ['taro-vite-runner', 'pnpm --filter @tarojs/vite-runner test'],
  ['taro-runtime', 'pnpm --filter @tarojs/runtime test'],
  ['taro-cli', 'pnpm --filter @tarojs/cli test --runInBand'],
  ['taro-api', 'pnpm --filter @tarojs/api test --runInBand'],
  ['taro-h5', 'pnpm --filter @tarojs/taro-h5 test --runInBand'],
  ['stylelint-taro', 'pnpm --filter stylelint-taro test --runInBand'],
  ['stylelint-taro-rn', 'pnpm --filter stylelint-taro-rn test --runInBand'],
  ['stylelint-config-taro-rn', 'pnpm --filter stylelint-config-taro-rn test --runInBand'],
  ['eslint-plugin-taro', 'pnpm --filter eslint-plugin-taro test --runInBand'],
  ['taro-cli-convertor', 'pnpm --filter @tarojs/cli-convertor test --runInBand'],
  ['taroize', 'pnpm --filter @tarojs/taroize test --runInBand'],
  ['taro-with-weapp', 'pnpm --filter @tarojs/with-weapp test --runInBand'],
  ['taro-extend', 'pnpm --filter @tarojs/extend test'],
  ['project-graph', 'pnpm --filter @tarojs/project-graph run test:ci'],
  ['shared', 'pnpm --filter @tarojs/shared test'],
  ['taro-components-advanced', 'pnpm --filter @tarojs/components-advanced run test:ci'],
  ['taro-components-react', 'pnpm --filter @tarojs/components-react test --runInBand'],
  ['taro-components-rn', 'pnpm --filter @tarojs/components-rn test --runInBand'],
  ['taro-rn', 'pnpm --filter @tarojs/taro-rn test --runInBand'],
  ['taro-rn-runner', 'pnpm --filter @tarojs/rn-runner test'],
  ['taro-rn-style-transformer', 'pnpm --filter @tarojs/rn-style-transformer test'],
  ['taro-rn-transformer', 'pnpm --filter @tarojs/rn-transformer test --runInBand'],
  ['taro-plugin-http', 'pnpm --filter @tarojs/plugin-http test --runInBand'],
  ['taro-plugin-mini-ci', 'pnpm --filter @tarojs/plugin-mini-ci run test:ci'],
  ['taro-router', 'pnpm --filter @tarojs/router run test:ci'],
  ['taro-loader', 'pnpm --filter @tarojs/taro-loader test --runInBand'],
  ['taro-transformer-wx', 'pnpm --filter @tarojs/transformer-wx test --runInBand'],
  ['babel-preset-taro', 'pnpm --filter babel-preset-taro test'],
  ['babel-plugin-transform-taroapi', 'pnpm --filter babel-plugin-transform-taroapi test'],
  ['postcss-pxtransform', 'pnpm --filter postcss-pxtransform test --runInBand'],
  ['postcss-unit-transform', 'pnpm --filter postcss-taro-unit-transform run test:ci']
])

function suggestedSuites (files) {
  const commands = []
  const sharedWatch = files.includes('packages/taro-runner-utils/src/bundler/miniPlugin.ts') ||
    files.includes('tests/__tests__/utils/watch-chunk-pages.ts')
  if (sharedWatch || files.includes('tests/__tests__/add-chunk-pages-watch.spec.ts')) {
    commands.push('TS_NODE_PROJECT=tsconfig.test.json pnpm --filter @tarojs/tests test --ci --runInBand --runTestsByPath __tests__/add-chunk-pages-watch.spec.ts')
  }
  for (const [directory, command] of suites) {
    if (files.some(path => path.startsWith('packages/' + directory + '/'))) commands.push(command)
  }
  if (sharedWatch && !commands.includes(suites.get('taro-rspack-runner'))) {
    commands.push(suites.get('taro-rspack-runner') + ' tests/mini-e2e.spec.ts')
  }
  return commands
}

export function consumerSuites (consumers) {
  return consumers
    .filter(({ directory }) => /^packages\/[^/]+$/.test(directory))
    .map(({ directory }) => suites.get(directory.slice('packages/'.length))).filter(Boolean)
}

export function downstreamPlan (files) {
  const result = impact(files)
  return { ...result, packageSuites: consumerSuites(result.consumers) }
}

export function matchingInstructions (files, includeBody = false) {
  assert.ok(files.every(path =>
    typeof path === 'string' && path.trim() && !/^(?:[a-z]:|\/)|[\\\0]/i.test(path) && !path.split('/').includes('..')),
  'Expected repository-relative paths')
  const covered = new Set()
  const steps = []
  for (const { area, file, matches, body } of instructionSets()) {
    const paths = files.filter(path => matches(path))
    if (!paths.length) continue
    for (const path of paths) covered.add(path)
    steps.push({ area, instructions: file, check: checks[area], paths, ...(includeBody && { body }) })
  }
  return { steps, unmatched: files.filter(path => !covered.has(path)) }
}

export function validationPlan (files) {
  const { steps, unmatched } = matchingInstructions(files)
  const { consumers } = impact(files)
  const direct = consumers.filter(item => item.depth === 1)
  const downstream = {
    total: consumers.length,
    direct: direct.map(item => item.name),
    packageSuites: consumerSuites(direct)
  }
  return { steps, packageSuites: suggestedSuites(files), unmatched, downstream }
}

export function instructionCoverage (files) {
  const sources = [...new Set(files)].filter((path: any) => /^packages\/[^/]+\/src\/.*\.(tsx?|jsx?|vue)$/.test(path))
  const { unmatched } = matchingInstructions(sources)
  const gaps = new Map()
  for (const path of unmatched.sort()) {
    const directory = path.split('/')[1]
    if (!gaps.has(directory)) gaps.set(directory, { directory, count: 0, example: path })
    gaps.get(directory).count++
  }
  return {
    total: sources.length,
    matched: sources.length - unmatched.length,
    unmatched: unmatched.length,
    gaps: [...gaps.values()].sort((a, b) => b.count - a.count)
  }
}
