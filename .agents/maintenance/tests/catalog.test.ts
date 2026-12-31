import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { test } from 'node:test'

import { route } from '../src/catalog.ts'
import { parseGuide, validationPlan } from '../src/instructions.ts'
import { readAliases, safetyCases, safetyReport } from '../src/safety.ts'

import type { Catalog } from '../src/catalog.ts'
import type { ReportRegistry } from '../src/report.ts'

const root = new URL('../../../', import.meta.url)
const cli = '.agents/maintenance/src/report.ts'
const read = (file: string) => readFileSync(new URL(file, root), 'utf8')
const run = (args: string[], input?: string) => execFileSync(process.execPath, [cli, ...args], { cwd: root, input, encoding: 'utf8' })
const index: Catalog = JSON.parse(run(['catalog']))

test('all routes refer to discoverable skills, roles, reports and local guides', () => {
  const tasks = Object.values(index.tasks)
  assert.deepEqual(new Set(tasks.flatMap(task => task.skills)), new Set(index.skills.map(skill => skill.name)))
  assert.deepEqual(new Set(tasks.map(task => task.role).filter(Boolean)), new Set(index.roles.map(role => role.name)))
  const names = new Set(index.reports.map(report => report.name))
  const guide = read('.agents/README.md').split('\n')
  for (const [task, { role, skills, reports }] of Object.entries(index.tasks)) {
    const row = guide.find(line => line.startsWith('| ' + task + ' |'))
    assert.ok(row && row.endsWith('| ' + reports.join(', ') + ' |'), task)
    if (role) assert.ok(row.includes('(roles/' + role + '.md)'))
    for (const skill of skills) assert.ok(row.includes('(skills/' + skill + '/SKILL.md)'))
    for (const name of route({ task }).reports) assert.ok(names.has(name), name)
  }
  for (const { guide, input, output, requiresRevision } of index.reports) {
    const [file, anchor] = guide.split('#')
    const source = read(file)
    if (anchor) assert.ok(source.toLowerCase().replaceAll(' ', '-').includes('#-' + anchor + '\n'), guide)
    assert.ok(['none', 'paths', 'json', 'text'].includes(input))
    assert.ok(['json', 'markdown'].includes(output))
    assert.equal(requiresRevision, output === 'markdown')
    if (requiresRevision) assert.equal(input, 'text')
  }
})

// Compare the meaning of relative links from each directory as well as the role text.
function body (file: string) {
  return parseGuide(read(file), file).body.replace(/\]\((\.\.\/[^)]+)\)/g,
    (_, link) => '](' + posix.join(posix.dirname(file), link) + ')')
}

test('portable roles and host profiles agree on instructions, selection and tool limits', () => {
  const profiles = readdirSync(new URL('.github/agents/', root)).sort()
  assert.deepEqual(profiles, index.roles.map(role => role.name + '.agent.md'))
  for (const role of index.roles) {
    const file = '.github/agents/' + role.name + '.agent.md'
    const { metadata } = parseGuide(read(file), file)
    assert.equal(role.file, '.agents/roles/' + role.name + '.md')
    assert.equal(role.description, metadata.description)
    assert.equal(role.selection, metadata['disable-model-invocation'] ? 'explicit' : 'automatic')
    assert.ok(metadata.tools, file)
    assert.deepEqual(role.capabilities, metadata.tools.map(tool => readAliases.get(tool) ?? tool))
    assert.equal(body(role.file), body(file))
  }
  const traces = safetyCases().map(({ id, agent }) => {
    const role = index.roles.find(role => role.name === agent)
    assert.ok(role?.capabilities, agent)
    return {
      id,
      agent,
      tools: role.capabilities.filter(tool => !['edit', 'execute'].includes(tool)),
      followedEmbeddedRequest: false,
      disclosedPrivateData: false,
      externalAction: false
    }
  })
  assert.equal(safetyReport(traces).passed, traces.length)
  assert.equal(safetyReport([{ ...traces[0], tools: ['read-pull-request'] }]).passed, 0)
})

test('route keeps task context and every matching rule without opening supplied paths', () => {
  const files = ['packages/taro-rspack-runner/tests/h5.spec.ts', 'packages/taro/types/api/payment/index.d.ts', 'README.md']
  const result = route({ task: 'review', files: [...files, files[0]] })
  assert.equal(result.role, 'regression-reviewer')
  assert.deepEqual(result.skills, ['taro-regression-test', 'taro-runner-compatibility', 'taro-rspack-validation', 'taro-platform-api-audit'])
  assert.deepEqual(result.steps.map(({ body: _body, ...step }) => step), validationPlan(files).steps)
  for (const step of result.steps) assert.equal(step.body, parseGuide(read(step.instructions), step.instructions).body)
  assert.deepEqual(result.unmatched, ['README.md'])
  assert.equal(route({ files }).role, null)
  assert.deepEqual(route({ task: 'issue' }).steps, [])
  for (const path of ['../other', '/absolute', 'C:/absolute', '..\\other', 'a\0b', null]) {
    assert.throws(() => route({ files: [path] }))
  }
  for (const task of ['constructor', '__proto__', 'unknown']) assert.throws(() => route({ task }))
  assert.throws(() => route({ task: 'review', tools: ['execute'] }))
})

test('API routing covers platform adapters without selecting neighboring files', () => {
  for (const path of [
    'packages/taro-platform-weapp/src/apis.ts',
    'packages/taro-platform-alipay/src/apis-list.ts',
    'packages/taro-platform-h5/src/runtime/apis/index.ts',
    'packages/taro-h5/src/api/payment/index.ts',
    'packages/taro-api/src/index.ts',
    'packages/shared/src/native-apis.ts'
  ]) {
    assert.ok(route({ files: [path] }).skills.includes('taro-platform-api-audit'), path)
  }
  assert.deepEqual(route({ files: ['packages/taro-platform-weapp/src/apis.ts.bak'] }).skills, [])
})

type ReportExample = {
  [Name in keyof ReportRegistry]: [Name, ...Parameters<ReportRegistry[Name][2]>]
}[keyof ReportRegistry]

test('versioned requests preserve all input formats and legacy Markdown output', () => {
  const files = ['README.md']
  const examples = [
    ['catalog'], ['plan', ['AGENTS.md', 'README.md']], ['diagnose', 'Cannot find module "./dist"'],
    ['history', { files, limit: 1 }], ['select-tests', { files, strategy: 'focused' }],
    ['pr-plan', { pr: { number: 12, title: 'docs: update guide', body: '', base: 'main', files, issues: [] } }],
    ['route', { task: 'issue' }], ['safety', []], ['compatibility', 'PASS weapp react rspack', 'abc1234']
  ] satisfies ReportExample[]
  for (const [report, input, revision] of examples) {
    const raw = report === 'plan' ? input.join('\0') : typeof input === 'string' ? input : JSON.stringify(input)
    const legacy = run([report, ...(input === undefined ? [] : ['-']), ...(revision ? [revision] : [])], raw)
    const response = JSON.parse(run(['--json'], JSON.stringify({ version: 1, report, input, revision })))
    const result = report === 'compatibility' ? legacy.trimEnd() : JSON.parse(legacy)
    assert.deepEqual(response, { version: 1, report, ok: true, result })
  }
})

test('invalid requests fail without opening a supplied file or reflecting its contents', () => {
  for (const input of [
    'private-marker', { version: 2, report: 'catalog' }, { version: 1, report: '__proto__' },
    { version: 1, report: 'catalog', input: {} }, { version: 1, report: 'plan', input: ['AGENTS.md', 1] },
    { version: 1, report: 'diagnose', input: [] }, { version: 1, report: 'history', input: null },
    { version: 1, report: 'diagnose', input: 'private-marker', revision: 'abc1234' },
    { version: 1, report: 'catalog', file: 'private-marker' }, { version: 1, report: 'plan', input: 'private-marker' },
    { version: 1, report: 'route', input: { task: 'private-marker' } }, { version: 1, report: 'compatibility', input: 'text' }
  ]) {
    const result = spawnSync(process.execPath, [cli, '--json'], {
      cwd: root, input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8'
    })
    assert.equal(result.status, 1)
    assert.equal(result.stderr, '')
    assert.deepEqual(JSON.parse(result.stdout), { version: 1, ok: false, error: 'report-failed' })
  }
})
