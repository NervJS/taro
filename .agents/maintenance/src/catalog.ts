import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

import { contentId, frontmatter, instructionSets, knownIds, matchingInstructions, parseGuide } from './instructions.ts'

const root = new URL('../../../', import.meta.url)
export const tasks = {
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

function entries (directory, select) {
  return readdirSync(new URL(directory, root), { withFileTypes: true })
    .map(select).filter(Boolean).sort().map(relative => {
      const file = directory + relative
      const metadata = frontmatter(readFileSync(new URL(file, root), 'utf8'), file)
      return { ...metadata, file }
    })
}

function listSkills () {
  return entries('.agents/skills/', entry => entry.isDirectory() && entry.name + '/SKILL.md')
}

function listRoles () {
  return entries('.agents/roles/', entry => entry.name.endsWith('.md') && entry.name)
}

export function discover (reports, workflows) {
  return {
    version: 1,
    tasks: Object.keys(tasks),
    skills: listSkills().map(({ name, description }) => ({ name, description })),
    roles: listRoles().map(role => role.name),
    reports,
    workflows
  }
}

export function describe ({ kind, name, ...extra }: Record<string, any>, reports?: any) {
  assert.ok(!Object.keys(extra).length && typeof name === 'string', 'Supply kind and name')
  if (kind === 'rule') {
    const rule = instructionSets().find(rule => rule.area === name)
    assert.ok(rule, 'Unknown rule')
    return { name, file: rule.file, patterns: rule.patterns, id: contentId(rule.file, rule.body), body: rule.body }
  }
  const items = {
    skill: listSkills,
    role: listRoles,
    report: () => reports,
    task: () => Object.entries(tasks).map(([name, task]) => ({ name, ...task }))
  }
  assert.ok(typeof kind === 'string' && Object.hasOwn(items, kind), 'Unknown kind')
  const item = items[kind]().find(item => item.name === name)
  assert.ok(item, 'Unknown entry')
  if (!item.file) return item
  const source = readFileSync(new URL(item.file, root), 'utf8')
  return { ...item, body: parseGuide(source, item.file).body }
}

export function catalog (reports) {
  const skills = listSkills()
  const roles = listRoles()
  const rules = instructionSets().map(({ area, file, patterns }) => ({ area, file, patterns }))
  return { version: 1, skills, roles, rules, tasks, reports }
}

function scopeConflicts (description, files, steps) {
  assert.ok(typeof description === 'string' && description.length <= 4096, 'Expected a short description')
  if (/\bnot (?:only|docs?[- ]only|tests?[- ]only)\b|不(?:止|仅|只)/i.test(description)) return []
  const docs = /\b(?:docs?|documentation)[ -]only\b|\bonly (?:(?:edit|update|change) )?(?:the )?(?:docs?|documentation|readme)\b|(?:仅|只)(?:修改|更新|改动|改|涉及)?(?:一下)?\s*(?:文档|readme)/i
  const tests = /\btests?[ -]only\b|(?:仅|只)(?:修改|更新|改动|改|补充)?测试/i
  const scope = docs.test(description) ? 'docs' : tests.test(description) ? 'tests' : null
  if (!scope) return []
  const allowed = scope === 'docs' ? /\.(?:mdx?|rst|adoc)$/i : /(?:^|\/)(?:__tests__|tests?)\/|[.-](?:spec|test)\.[cm]?[jt]sx?$/
  return [...new Set(files)].filter((file: any) => !allowed.test(file)).map(file => {
    const checks = steps.filter(step => step.paths.includes(file)).map(step => step.check)
    return { scope, file, checks: checks.length ? checks : ['Review unmatched path manually.'] }
  })
}

// Only load rules from the trusted index. Input paths are match subjects, never file names to open.
export function route ({ files = [], task, detail = 'full', seen, description, ...extra }: Record<string, any>) {
  assert.ok(['summary', 'full'].includes(detail), 'Unknown route detail')
  assert.ok(!Object.keys(extra).length, 'Expected files and task only')
  assert.ok(Array.isArray(files) && (files.length || task), 'Supply paths or a task')
  assert.ok(task === undefined || (typeof task === 'string' && Object.hasOwn(tasks, task)), 'Unknown task')
  const { steps, unmatched } = matchingInstructions([...new Set(files)], detail === 'full' || seen !== undefined)
  if (seen !== undefined) {
    const known = knownIds(seen)
    for (const step of steps) {
      step.id = contentId(step.instructions, step.body)
      step.reused = known.has(step.id)
      if (step.reused || detail === 'summary') delete step.body
    }
  }
  const selected = new Set(task ? [task] : [])
  const inRspack = file => file.startsWith('packages/taro-rspack-runner/')
  if (steps.some(step => step.area === 'compiler') && !files.every(inRspack)) selected.add('compiler')
  if (files.some(inRspack)) selected.add('rspack')
  if (files.some(isApiPath)) selected.add('api')
  const choices = [...selected].map(name => tasks[name])
  return {
    ...(description !== undefined && { conflicts: scopeConflicts(description, files, steps) }),
    role: tasks[task]?.role ?? null,
    skills: [...new Set(choices.flatMap(choice => choice.skills))],
    reports: [...new Set([...(files.length ? ['context', 'plan'] : []), ...choices.flatMap(choice => choice.reports)])],
    steps,
    unmatched
  }
}
