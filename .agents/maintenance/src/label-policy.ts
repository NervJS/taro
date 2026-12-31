import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { issueKind } from './intake.ts'
import { loadYaml } from './workspace-deps.ts'

import type { IssueFields as Fields } from './intake.ts'

type Label = { name: string, keys: string[] }
type Policy = {
  template: string[]
  section: { id: (keyof Fields)[], label: Label[] }[]
}

const filename = 'advanced-issue-labeler.yml'
export const templates = { bug: 'bug_report.yml', feature: 'feature_request.yml' }
// Only return known target identifiers for missing mappings, never free-form text.
const targets = new Map([['ASCF 元服务', 'ascf'], ['支付宝 IOT 小程序', 'alipay-iot']])

function compile (source: string) {
  const rules: Policy[] = loadYaml().load(source).policy
  const names = (values: string[]) => Array.isArray(values) && values.every(value => typeof value === 'string')
  if (!Array.isArray(rules) || !rules.every(rule => names(rule.template) && Array.isArray(rule.section) &&
    rule.section.every(section => names(section.id) && Array.isArray(section.label) &&
      section.label.every(row => names(row.keys))))) throw new Error('Invalid policy')

  // Group all sections of a template before resolving single-choice conflicts.
  const policies = new Map<string, Map<keyof Fields, Label[]>>()
  for (const template of Object.values(templates)) {
    const groups = new Map<keyof Fields, Label[]>()
    for (const rule of rules) {
      if (!rule.template.includes(template)) continue
      for (const { id, label } of rule.section) {
        for (const key of id) groups.set(key, [...groups.get(key) ?? [], ...label])
      }
    }
    policies.set(template, groups)
  }

  const groupsFor = (template: string | null) => template === null ? undefined : policies.get(template)

  function unmapped (template: string | null, values: string[]) {
    const keys = new Set(groupsFor(template)?.get('platform')?.flatMap(row => row.keys))
    const missing = new Set<string>()
    for (const value of values) {
      const target = targets.get(value)
      if (target !== undefined && !keys.has(value)) missing.add(target)
    }
    return [...missing]
  }

  function plan (fields: Fields, labels: string[]) {
    const kind = issueKind(labels)
    const template = kind && kind !== 'conflict' ? templates[kind] : null
    const suggested = new Set<string>()
    const conflicts = new Set<string>()
    const platforms = new Set<string>()
    if (kind === 'conflict') conflicts.add('type')
    for (const [key, group] of groupsFor(template) ?? []) {
      if (!Object.hasOwn(fields, key)) continue
      for (const { name, keys } of group) {
        if (typeof name !== 'string' || !fields[key].some(value => keys.includes(value))) continue
        if (key === 'platform') platforms.add(name)
        // Preserve existing choices on single-select fields. Multiple targets can apply.
        if (key !== 'platform' && group.some(row => row.name !== name && labels.includes(row.name))) {
          conflicts.add(key)
        } else if (!labels.includes(name)) suggested.add(name)
      }
    }
    return {
      labels: { template, suggested: [...suggested], conflicts: [...conflicts] },
      selected: [...platforms],
      unmapped: unmapped(template, fields.platform)
    }
  }

  return { id: createHash('sha256').update(source).digest('hex'), plan, unmapped }
}

export function loadLabelPolicy (read: (file: string) => string) {
  try {
    return compile(read(filename))
  } catch {
    // YAML exceptions include source excerpts.
    throw new Error('Cannot load local label policy')
  }
}

// A single snapshot keeps all cases and their provenance consistent within a CLI run.
let local: ReturnType<typeof compile>
function localPolicy () {
  local ??= loadLabelPolicy(file => readFileSync(new URL('../../../.github/' + file, import.meta.url), 'utf8'))
  return local
}

export function labelPolicyId () {
  return localPolicy().id
}

export function labelPlan (fields: Fields, labels: string[]) {
  return localPolicy().plan(fields, labels)
}
