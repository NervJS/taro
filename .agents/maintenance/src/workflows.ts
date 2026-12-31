import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { loadYaml } from './workspace-deps.ts'

import type { Catalog } from './catalog.ts'

type Access = 'read' | 'test' | 'edit'
type Step = {
  id: string
  access: Access
  role?: string
  skill?: string
  reports?: string[]
  evidence: string
  requires?: string[]
}
type Workflow = { input: string, steps: Step[] }
export type Workflows = Record<string, Workflow>

const source = new URL('../../workflows/maintenance.yml', import.meta.url)
const levels: Access[] = ['read', 'test', 'edit']
const ceilings: Record<string, Access> = { issue: 'edit', review: 'read', api: 'test', compiler: 'test', performance: 'test', build: 'test', release: 'read' }
export const workflowNames = Object.keys(ceilings)

function fields (value: unknown, allowed: string[]) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key)), 'Unknown workflow field')
}

function text (value: unknown) {
  return typeof value === 'string' && value.trim().length > 0
}

// A stage consumes the previous stage's evidence. There is no script or command field.
export function validateWorkflows (definitions: Workflows, index: Catalog) {
  fields(definitions, workflowNames)
  for (const name of workflowNames) {
    const flow = definitions[name]
    fields(flow, ['input', 'steps'])
    assert.ok(index.tasks[name] && text(flow.input) && Array.isArray(flow.steps) && flow.steps.length >= 2, name)
    const ids = new Set<string>()
    let tested = false
    let needsVerification = false
    for (const step of flow.steps) {
      fields(step, ['id', 'access', 'role', 'skill', 'reports', 'evidence', 'requires'])
      const { id, access, role, skill, reports = [], evidence } = step
      assert.ok(text(id) && /^[a-z][a-z0-9-]*$/.test(id) && !ids.has(id), 'Invalid or duplicate step')
      const { requires = [] } = step
      assert.ok(Array.isArray(requires) && new Set(requires).size === requires.length &&
        requires.every(required => ids.has(required)), 'Dependencies must precede the step')
      ids.add(id)
      assert.ok(text(evidence), 'Missing evidence')
      assert.ok(levels.includes(access) && levels.indexOf(access) <= levels.indexOf(ceilings[name]), 'Excessive access')
      if (access === 'edit') {
        assert.ok(tested, 'Reproduce before editing')
        needsVerification = true
      }
      if (access === 'test') {
        tested = true
        needsVerification = false
      }
      if (role !== undefined) {
        const profile = index.roles.find(item => item.name === role)
        assert.ok(profile && role === index.tasks[name].role, 'Invalid role')
        if (access !== 'read') assert.ok(profile.capabilities?.includes('execute'), 'Read-only role')
        if (access === 'edit') assert.ok(profile.capabilities?.includes('edit'), 'No edit capability')
      }
      if (skill !== undefined) assert.ok(index.skills.some(item => item.name === skill), 'Unknown skill')
      assert.ok(Array.isArray(reports) && reports.every(report => index.reports.some(item => item.name === report)), 'Unknown report')
    }
    assert.equal(flow.steps[0].access, 'read', 'Start with read-only evidence')
    assert.ok(!needsVerification, 'Verify changes after editing')
  }
  return definitions
}

type Query = { name?: string, step?: string }
type FullWorkflow = Workflow & { name: string }
type WorkflowStep = { name: string, input: string, previous: string | null, step: Step, next: string | null }
type WorkflowResult = FullWorkflow | WorkflowStep | { validated: string[] }

export function workflow (query: { name: string, step: string }, index: Catalog): WorkflowStep
export function workflow (query: { name: string, step?: undefined }, index: Catalog): FullWorkflow
export function workflow (query: Query, index: Catalog): WorkflowResult
export function workflow (query: Query, index: Catalog): WorkflowResult {
  fields(query, ['name', 'step'])
  const definitions = validateWorkflows(loadYaml().load(readFileSync(source, 'utf8')), index)
  if (query.name === undefined && query.step === undefined) return { validated: workflowNames }
  assert.ok(typeof query.name === 'string' && workflowNames.includes(query.name), 'Unknown workflow')
  const flow = definitions[query.name]
  if (query.step === undefined) return { name: query.name, ...flow }
  const indexOfStep = flow.steps.findIndex(step => step.id === query.step)
  assert.ok(indexOfStep >= 0, 'Unknown workflow step')
  return {
    name: query.name,
    input: flow.input,
    previous: flow.steps[indexOfStep - 1]?.id ?? null,
    step: flow.steps[indexOfStep],
    next: flow.steps[indexOfStep + 1]?.id ?? null
  }
}
