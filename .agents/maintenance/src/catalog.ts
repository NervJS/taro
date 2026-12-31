import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

import { contentId, frontmatter, instructionSets, knownIds, matchingInstructions, parseGuide } from './instructions.ts'

import type { Dirent } from 'node:fs'
import type { GuideMetadata, InstructionStep } from './instructions.ts'

type Task = { role?: string, skills: string[], reports: string[] }
type Guide = GuideMetadata & { file: string, name: string, description: string }
type RouteStep = InstructionStep & { id?: string, reused?: boolean }
export type ReportDescriptor<Name extends string = string> = {
  name: Name
  input: 'none' | 'text' | 'paths' | 'json'
  guide: string
  output: 'json' | 'markdown'
  requiresRevision: boolean
}

const root = new URL('../../../', import.meta.url)
export const tasks: Record<string, Task> = {
  build: { role: 'compiler-expert', skills: [], reports: ['diagnose', 'artifacts', 'platforms'] },
  issue: { role: 'issue-triage', skills: ['taro-issue-reproduction'], reports: ['issue', 'repro', 'diagnose', 'issue-plan', 'triage-metrics', 'triage-replay'] },
  review: { role: 'regression-reviewer', skills: ['taro-regression-test'], reports: ['review', 'evidence', 'tests', 'impact', 'pr-plan'] },
  compiler: { role: 'compiler-expert', skills: ['taro-runner-compatibility'], reports: ['artifacts', 'platforms', 'runners'] },
  rspack: { skills: ['taro-rspack-validation'], reports: ['artifacts', 'diagnose'] },
  api: { skills: ['taro-platform-api-audit'], reports: ['api', 'api-audit'] },
  history: { skills: ['taro-defect-hotspots'], reports: ['history'] },
  performance: { skills: ['taro-performance'], reports: ['performance', 'budgets'] },
  release: { role: 'release-notes', skills: [], reports: ['release', 'migration', 'release-draft'] }
}

const apiPaths = [
  /^packages\/(?:taro\/types\/api|taro-h5\/src\/api|taro-api\/src)\//,
  /^packages\/taro-platform-[^/]+\/src\/(?:runtime\/)?apis?(?:\/|(?:-list)?\.ts$)/,
  /^packages\/shared\/src\/native-apis\.ts$/
]

export function isApiPath (file: string) {
  return apiPaths.some(pattern => pattern.test(file))
}

function entries (directory: string, select: (entry: Dirent) => string | false): Guide[] {
  return readdirSync(new URL(directory, root), { withFileTypes: true })
    .map(select).filter((file): file is string => !!file).sort().map(relative => {
      const file = directory + relative
      const metadata = frontmatter(readFileSync(new URL(file, root), 'utf8'), file)
      const { name, description } = metadata
      assert.ok(typeof name === 'string' && typeof description === 'string', file + ' needs a name and description')
      return { ...metadata, name, description, file }
    })
}

function listSkills () {
  return entries('.agents/skills/', entry => entry.isDirectory() && entry.name + '/SKILL.md')
}

function listRoles () {
  return entries('.agents/roles/', entry => entry.name.endsWith('.md') && entry.name)
}

export function discover (reports: string[], workflows: string[]) {
  return {
    version: 1,
    tasks: Object.keys(tasks),
    skills: listSkills().map(({ name, description }) => ({ name, description })),
    roles: listRoles().map(role => role.name),
    reports,
    workflows
  }
}

type Lookup = { kind: string, name: string }
type Rule = { name: string, file: string, patterns: string[], id: string, body: string }

type Description = Rule | (Guide & { body: string }) | (Task & { name: string }) | ReportDescriptor

export function describe (query: Lookup & { kind: 'rule' }): Rule
export function describe (query: Lookup & { kind: 'skill' | 'role' }): Guide & { body: string }
export function describe (query: Lookup & { kind: 'task' }): Task & { name: string }
export function describe (query: Lookup, reports?: ReportDescriptor[]): Description
export function describe ({ kind, name, ...extra }: Lookup, reports: ReportDescriptor[] = []) {
  assert.ok(!Object.keys(extra).length && typeof name === 'string', 'Supply kind and name')
  if (kind === 'rule') {
    const rule = instructionSets().find(rule => rule.area === name)
    assert.ok(rule, 'Unknown rule')
    return { name, file: rule.file, patterns: rule.patterns, id: contentId(rule.file, rule.body), body: rule.body }
  }
  if (kind === 'task') {
    assert.ok(Object.hasOwn(tasks, name), 'Unknown entry')
    return { name, ...tasks[name] }
  }
  if (kind === 'report') {
    const report = reports.find(item => item.name === name)
    assert.ok(report, 'Unknown entry')
    return report
  }
  assert.ok(kind === 'skill' || kind === 'role', 'Unknown kind')
  const item = (kind === 'skill' ? listSkills() : listRoles()).find(item => item.name === name)
  assert.ok(item, 'Unknown entry')
  const source = readFileSync(new URL(item.file, root), 'utf8')
  return { ...item, body: parseGuide(source, item.file).body }
}

export function catalog (reports: ReportDescriptor[]) {
  const skills = listSkills()
  const roles = listRoles()
  const rules = instructionSets().map(({ area, file, patterns }) => ({ area, file, patterns }))
  return { version: 1, skills, roles, rules, tasks, reports }
}

export type Catalog = ReturnType<typeof catalog>

function scopeConflicts (description: unknown, files: string[], steps: InstructionStep[]) {
  assert.ok(typeof description === 'string' && description.length <= 4096, 'Expected a short description')
  if (/\bnot (?:only|docs?[- ]only|tests?[- ]only)\b|不(?:止|仅|只)/i.test(description)) return []
  const docs = /\b(?:docs?|documentation)[ -]only\b|\bonly (?:(?:edit|update|change) )?(?:the )?(?:docs?|documentation|readme)\b|(?:仅|只)(?:修改|更新|改动|改|涉及)?(?:一下)?\s*(?:文档|readme)/i
  const tests = /\btests?[ -]only\b|(?:仅|只)(?:修改|更新|改动|改|补充)?测试/i
  const scope = docs.test(description) ? 'docs' : tests.test(description) ? 'tests' : null
  if (!scope) return []
  const allowed = scope === 'docs' ? /\.(?:mdx?|rst|adoc)$/i : /(?:^|\/)(?:__tests__|tests?)\/|[.-](?:spec|test)\.[cm]?[jt]sx?$/
  return [...new Set(files)].filter(file => !allowed.test(file)).map(file => {
    const checks = steps.filter(step => step.paths.includes(file)).map(step => step.check)
    return { scope, file, checks: checks.length ? checks : ['Review unmatched path manually.'] }
  })
}

type Route<Step = RouteStep> = {
  conflicts?: ReturnType<typeof scopeConflicts>
  role: string | null
  skills: string[]
  reports: string[]
  steps: Step[]
  unmatched: string[]
}

// Only load rules from the trusted index. Input paths are match subjects, never file names to open.
export function route (input: Record<string, unknown> & { seen: string[] }): Route<InstructionStep & { id: string, reused: boolean }>
export function route (input: Record<string, unknown>): Route
export function route ({ files = [], task, detail = 'full', seen, description, ...extra }: Record<string, unknown>): Route {
  assert.ok(detail === 'summary' || detail === 'full', 'Unknown route detail')
  assert.ok(!Object.keys(extra).length, 'Expected files and task only')
  assert.ok(Array.isArray(files) && (files.length || task), 'Supply paths or a task')
  const selected = new Set<string>()
  let role: string | null = null
  if (task !== undefined) {
    assert.ok(typeof task === 'string' && Object.hasOwn(tasks, task), 'Unknown task')
    selected.add(task)
    role = tasks[task].role ?? null
  }
  const { steps, unmatched }: { steps: RouteStep[], unmatched: string[] } =
    matchingInstructions([...new Set<string>(files)], detail === 'full' || seen !== undefined)
  if (seen !== undefined) {
    const known = knownIds(seen)
    for (const step of steps) {
      assert.ok(step.body, 'Missing instruction body')
      step.id = contentId(step.instructions, step.body)
      step.reused = known.has(step.id)
      if (step.reused || detail === 'summary') delete step.body
    }
  }
  const inRspack = (file: string) => file.startsWith('packages/taro-rspack-runner/')
  if (steps.some(step => step.area === 'compiler') && !files.every(inRspack)) selected.add('compiler')
  if (files.some(inRspack)) selected.add('rspack')
  if (files.some(isApiPath)) selected.add('api')
  const choices = [...selected].map(name => tasks[name])
  return {
    ...(description !== undefined && { conflicts: scopeConflicts(description, files, steps) }),
    role,
    skills: [...new Set(choices.flatMap(choice => choice.skills))],
    reports: [...new Set([...(files.length ? ['context', 'plan'] : []), ...choices.flatMap(choice => choice.reports)])],
    steps,
    unmatched
  }
}
