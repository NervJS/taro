import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { frontmatter, instructionCoverage, instructionSets, validationPlan } from '../src/instructions.ts'
import { reportIndex } from '../src/report.ts'
import { loadPicomatch, loadTypeScript, loadYaml } from '../src/workspace-deps.ts'

import type { Workflow } from '../src/automation-audit.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const read = (file: string) => readFileSync(resolve(root, file), 'utf8')
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
  cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024
}).split('\0').filter(file => file && existsSync(resolve(root, file)))
const guides = files.filter(file =>
  /^(?:\.agents\/|\.github\/(?:agents|instructions)\/).+\.md$/.test(file) ||
  ['AGENTS.md', '.github/copilot-instructions.md'].includes(file)
)

test('agent profiles declare their roles and keep write tools opt-in', () => {
  const agents = guides.filter(file => file.startsWith('.github/agents/'))
  assert.ok(agents.length)
  for (const file of agents) {
    assert.ok(file.endsWith('.agent.md'), file)
    const meta = frontmatter(read(file), file)
    assert.equal(meta.name, basename(file, '.agent.md'), file)
    assert.ok(meta.description?.trim() && Array.isArray(meta.tools) && meta.tools.length, file)
    const readOnly = ['read', 'search', 'github/issue_read', 'github/pull_request_read']
    const privileged = meta.tools.filter(tool => !readOnly.includes(tool))
    if (privileged.length) {
      assert.equal(meta.name, 'compiler-expert', file)
      assert.equal(meta['disable-model-invocation'], true, file)
      assert.ok(privileged.every(tool => ['edit', 'execute'].includes(tool)), file)
    }
  }
})

test('review template is opt-in and setup uses read-only repository access', () => {
  type ReviewRule = { type: string, parameters?: Record<string, unknown> }
  const template: { enforcement: string, rules: ReviewRule[] } = JSON.parse(read('.github/rulesets/copilot-review.json'))
  assert.equal(template.enforcement, 'disabled')
  const rule = template.rules.find(rule => rule.type === 'copilot_code_review')
  assert.ok(rule?.parameters)
  assert.equal(rule.parameters.review_draft_pull_requests, false)
  assert.equal(rule.parameters.review_on_push, false)

  const yaml = loadYaml()
  const workflow: Workflow = yaml.load(read('.github/workflows/copilot-setup-steps.yml'))
  const setup = workflow.jobs['copilot-setup-steps']
  assert.deepEqual(setup.permissions, { contents: 'read' })
  const checkout = setup.steps?.find(step => step.uses?.startsWith('actions/checkout@'))
  assert.ok(checkout?.with)
  assert.equal(checkout.with['persist-credentials'], false)
})

test('skill metadata matches its directory and every skill has an entry point', () => {
  for (const entry of readdirSync(resolve(root, '.agents/skills'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const file = '.agents/skills/' + entry.name + '/SKILL.md'
    const meta = frontmatter(read(file), file)
    assert.equal(meta.name, entry.name, file)
    assert.match(meta.name, /^taro-[a-z0-9]+(?:-[a-z0-9]+)*$/)
    assert.ok(meta.description?.trim(), file)
  }
  assert.throws(() => frontmatter('---\nname: empty\n---\n', 'empty'), /body/)
  assert.throws(() => frontmatter('---\n# comment only\n---\nTask', 'empty'), /frontmatter mapping/)
  for (const field of ['capabilities: execute', 'tools: [read, 1]', 'selection: true', 'disable-model-invocation: "false"']) {
    assert.throws(() => frontmatter('---\n' + field + '\n---\nTask', 'profile'), /profile needs/)
  }
  assert.throws(() => frontmatter('---\nname: [\n---\nTask', 'invalid'), /invalid/)
})

test('each instruction glob matches workspace files and has a suggested check', () => {
  const picomatch = loadPicomatch()
  const sample = new Set<string>()
  for (const { file, patterns } of instructionSets()) {
    for (const pattern of patterns) {
      const match = picomatch(pattern)
      const path = files.find(path => match(path))
      assert.ok(path, file + ' has no match for ' + pattern)
      sample.add(path)
    }
  }
  const plan = validationPlan([...sample])
  assert.equal(plan.steps.length, instructionSets().length)
  for (const step of plan.steps) assert.ok(step.check?.trim(), step.area)
})

test('plans keep overlapping rules, group shared cases and surface unmatched paths', () => {
  const paths = ['packages/taro/types/compile/compiler.d.ts', 'tests/types/setStorage-result.ts', 'README.md']
  const { steps, unmatched } = validationPlan(paths)
  assert.deepEqual(steps.map(step => step.area), ['compiler', 'testing', 'types'])
  assert.deepEqual(steps.at(-1)?.paths, paths.slice(0, 2))
  assert.deepEqual(unmatched, ['README.md'])
  assert.throws(() => validationPlan(['../outside']))
})

test('the recommended type check includes the public consumer without emitting files', () => {
  const file = 'tests/types/setStorage-result.ts'
  const check = validationPlan([file]).steps.find(step => step.area === 'types')?.check
  assert.ok(check)
  const project = /^pnpm exec tsc -p (\S+)$/.exec(check)?.[1]
  assert.ok(project, check)
  const ts = loadTypeScript()
  const config = ts.getParsedCommandLineOfConfigFile(resolve(root, project), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: error => assert.fail(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
  })
  assert.ok(config)
  assert.deepEqual(config.errors, [])
  assert.ok(config.fileNames.includes(resolve(root, file).replaceAll('\\', '/')))
  assert.equal(config.options.noEmit, true)
  assert.equal(config.options.strict, true)
  for (const guide of ['.agents/DEVELOPMENT.md', '.github/instructions/types.instructions.md']) {
    assert.ok(read(guide).includes(check), guide)
  }
})

test('suggest known package suites once without turning input paths into shell commands', () => {
  const { packageSuites } = validationPlan([
    'packages/taro-rspack-runner/tests/h5.spec.ts',
    'packages/taro-rspack-runner/src/index.mini.ts',
    'packages/taro-runtime-rn/src/index.ts',
    'packages/not-a-package/$(echo unsafe)'
  ])
  assert.deepEqual(packageSuites, ['pnpm --filter @tarojs/rspack-runner run test:ci'])
})

test('route real sources to all relevant checks without leaking into neighboring packages', () => {
  const cases: [string, string[]][] = [
    ['packages/stylelint-taro-rn/src/rules/css-property-no-unknown/__tests__/index.spec.js', ['lint', 'testing']],
    ['packages/stylelint-taro/src/config.ts', ['lint']],
    ['packages/taroize/src/wxml.ts', ['conversion']],
    ['packages/taro-cli-convertor/src/index.ts', ['conversion']],
    ['packages/taro-with-weapp/src/lifecycle.ts', ['conversion']],
    ['packages/taro-extend/src/jquery/event.js', ['runtime']],
    ['packages/jest-helper/src/resolver.ts', ['testing']],
    ['packages/rollup-plugin-copy/src/index.ts', ['plugins']],
    ['packages/taro-components-react/src/components/button/index.tsx', ['components']],
    ['packages/taro-components-rn/src/components/Button/index.tsx', ['components', 'react-native']],
    ['packages/taro-rn/src/api/index.ts', ['react-native']],
    ['packages/project-graph/src/__tests__/cli.spec.ts', ['project-graph', 'testing']],
    ['packages/shared/src/native-apis.ts', ['platform', 'shared']],
    ['packages/taro-plugin-inject/src/index.ts', ['plugins']],
    ['packages/postcss-pxtransform/index.js', ['transforms']],
    ['packages/taro-runtime/src/index.ts', ['runtime']],
    ['tests/__tests__/utils/compiler.ts', ['compiler', 'testing']],
    ['tests/__tests__/parse-html.spec.ts', ['testing']]
  ]
  for (const [path, expected] of cases) {
    assert.ok(files.includes(path), path)
    assert.deepEqual(validationPlan([path]).steps.map(step => step.area), expected, path)
  }
})

test('shared mini changes suggest existing suites without redundant Rspack runs', () => {
  const plugin = 'packages/taro-runner-utils/src/bundler/miniPlugin.ts'
  const webpack = 'tests/__tests__/using-components-npm-path.spec.ts'
  const rspack = 'packages/taro-rspack-runner/tests/mini-e2e.spec.ts'
  const [jest, vitest] = validationPlan([plugin]).packageSuites
  assert.match(jest, /@tarojs\/tests .*--runTestsByPath __tests__\/using-components-npm-path\.spec\.ts$/)
  assert.match(vitest, /@tarojs\/rspack-runner run test:ci tests\/mini-e2e\.spec\.ts$/)
  assert.ok(files.includes(webpack) && files.includes(rspack))
  assert.deepEqual(validationPlan([webpack]).packageSuites, [jest])
  assert.deepEqual(validationPlan([plugin, webpack, rspack]).packageSuites,
    [jest, 'pnpm --filter @tarojs/rspack-runner run test:ci'])
  assert.deepEqual(validationPlan([plugin + '.bak']).packageSuites, [])
})

test('coverage counts each source once and groups only unmatched package sources', () => {
  const source = 'packages/taro-components-rn/src/components/Button/index.tsx'
  const paths = [source, source, 'packages/example/src/b.vue', 'packages/example/src/a.js',
    'packages/example/src/a.css', 'packages/example/dist/a.js', 'tests/example/src/a.ts']
  assert.deepEqual(instructionCoverage(paths), {
    total: 3,
    matched: 1,
    unmatched: 2,
    gaps: [{ directory: 'example', count: 2, example: 'packages/example/src/a.js' }]
  })
  const output = execFileSync(process.execPath, ['.agents/maintenance/src/report.ts', 'coverage', '-'],
    { cwd: root, input: paths.join('\0') + '\0', encoding: 'utf8' })
  assert.deepEqual(JSON.parse(output), instructionCoverage(paths))
})

test('maintenance checks and package test rules match existing files', () => {
  const { steps } = validationPlan(['.agents/maintenance/src/instructions.ts'])
  assert.equal(steps.find(step => step.area === 'agents')?.check, 'node --test .agents/maintenance/tests/*.test.ts')
  assert.ok(files.some(path => /^\.agents\/maintenance\/tests\/[^/]+\.test\.ts$/.test(path)))
  for (const file of ['packages/babel-plugin-transform-solid-jsx/test/unique-transform.spec.js',
    'packages/css-to-react-native/src/utils/sortRules.spec.js']) {
    assert.ok(files.includes(file))
    assert.ok(validationPlan([file]).steps.some(step => step.area === 'testing'))
  }
})

test('documented report commands use registered names', () => {
  const names = new Set<string>(reportIndex().map(row => row.name))
  for (const file of guides) {
    for (const [, name] of read(file).matchAll(/node \.agents\/maintenance\/src\/report\.ts ([a-z][a-z-]*)\b/g)) {
      assert.ok(names.has(name), file + ' references unknown report ' + name)
    }
  }
})

function headingSlugs (source: string) {
  const slugs = new Set<string>()
  for (const [, title] of source.matchAll(/^#+ (.+)$/gm)) {
    const base = title.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-')
    let slug = base
    for (let i = 1; slugs.has(slug); i++) slug = base + '-' + i
    slugs.add(slug)
  }
  return slugs
}

test('duplicate heading anchors skip suffixes already used by explicit titles', () => {
  assert.deepEqual([...headingSlugs('## Title\n## Title-1\n## Title')], ['title', 'title-1', 'title-2'])
})

test('local Markdown links and heading anchors resolve', () => {
  const destinations = /\]\(([^)]+)\)|^\[[^\]]+\]: (\S+)/gm
  for (const file of guides) {
    const source = read(file)
    for (const [, inline, reference] of source.matchAll(destinations)) {
      const link = inline || reference
      if (/^(?:https?:|mailto:)/.test(link)) continue
      const [relative, anchor] = link.split('#')
      const target = relative ? resolve(root, dirname(file), relative) : resolve(root, file)
      assert.ok(existsSync(target), file + ' links to ' + link)
      if (!anchor) continue
      assert.ok(headingSlugs(read(target)).has(anchor), file + ' links to missing heading ' + link)
    }
    for (const [, ref] of source.matchAll(/\]\[([^\]\n]+)\]/g)) {
      assert.ok(source.includes('[' + ref + ']:'), file + ' has undefined link ' + ref)
    }
  }
})

test('documented pnpm scripts exist in their owning package', () => {
  const packages = new Map()
  for (const path of files.filter(path => /^(?:packages\/[^/]+|tests)\/package\.json$/.test(path))) {
    const pkg = JSON.parse(read(path))
    packages.set(pkg.name, pkg.scripts)
  }
  const scripts = JSON.parse(read('package.json')).scripts
  const command = /\bpnpm (?:--filter(?:-prod)? '?((?:@[\w-]+\/)?[\w.-]+)'? )?(?:run )?(\w[\w:-]*)/g
  const sources = guides.map(file => {
    const snippets = read(file).match(/```(?:sh|bash)\b[\s\S]*?```|`[^`\n]+`/g) ?? []
    return [file, snippets.join('\n')]
  })
  sources.push(['packageSuites', validationPlan(files).packageSuites.join('\n')])
  for (const [file, source] of sources) {
    for (const [, name, script] of source.matchAll(command)) {
      if (!name && ['exec', 'install'].includes(script)) continue
      const owner = name?.replace(/\.\.\.$/, '')
      const available = owner ? packages.get(owner) : scripts
      assert.ok(available && Object.hasOwn(available, script), file + ' refers to missing script ' + (owner ?? 'root') + ' ' + script)
    }
  }
})
