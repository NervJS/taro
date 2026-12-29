import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadLabelPolicy, templates } from './label-policy.ts'
import { loadYaml } from './workspace-deps.ts'

const root = fileURLToPath(new URL('../../../.github/', import.meta.url))

type Permissions = string | Record<string, string>
type Environment = Record<string, string>
type Step = {
  uses?: string
  if?: string
  run?: string
  env?: Environment
  with?: { 'persist-credentials'?: boolean | string, template?: string, EVENT_TYPE?: string }
}
type Job = {
  permissions?: Permissions
  env?: Environment
  if?: string
  steps?: Step[]
  strategy?: { matrix?: { template?: string[] } }
}
export type Workflow = { permissions?: Permissions, env?: Environment, jobs: Record<string, Job> }
type FormField = { id: string, attributes: { options?: { label: string }[] } }

function localFile (name: string) {
  const file = join(root, name)
  if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw new Error('Invalid local workflow file')
  return readFileSync(file, 'utf8')
}

// Resolve only literal settings in the checked-in Taro workflows. Never evaluate expressions.
function inspect (read: (name: string) => string) {
  const yaml = loadYaml()
  const load = (file: string) => yaml.load(read(file))
  const findings: { scope: string, code: string }[] = []
  function flag (scope: string, code: string) {
    if (!findings.some(row => row.scope === scope && row.code === code)) findings.push({ scope, code })
  }
  const routes = new Set<string>()
  for (const scope of ['issue-triage', 'issue-labeler', 'auto-review']) {
    const workflow: Workflow = load('workflows/' + scope + '.yml')
    for (const job of Object.values(workflow.jobs)) {
      const permissions = job.permissions ?? workflow.permissions
      if (!permissions) flag(scope, 'declare-permissions')
      if (permissions === 'write-all') flag(scope, 'narrow-permissions')
      if (permissions === 'read-all' || permissions === 'write-all' ||
        (permissions && typeof permissions === 'object' && ['read', 'write'].includes(permissions.models))) {
        flag(scope, 'remove-models-permission')
      }
      if (scope === 'issue-labeler') {
        for (const template of job.strategy?.matrix?.template ?? []) routes.add(template)
      }
      for (const step of job.steps ?? []) {
        if (/^actions\/checkout@/i.test(step.uses ?? '')) {
          if (String(step.with?.['persist-credentials']) !== 'false') flag(scope, 'disable-checkout-credentials')
          if (typeof permissions === 'object' && !['read', 'write'].includes(permissions.contents)) flag(scope, 'check-contents-read')
        }
        if (scope === 'issue-labeler' && step.with?.template) routes.add(step.with.template)
        const env = { ...workflow.env, ...job.env, ...step.env }
        if (/models\.github\.ai/i.test(env.TRIAGE_ENDPOINT)) flag(scope, 'remove-legacy-endpoint')
        const context = /toJSON\(\s*github\s*\)/i
        const run = step.run ?? ''
        if (/\b(?:echo|printf|Write-Output)\b/i.test(run) && (context.test(run) ||
          Object.entries(env).some(([name, value]) => context.test(String(value)) && run.includes(name)))) flag(scope, 'avoid-context-log')
        if (/@master$/i.test(step.uses ?? '')) flag(scope, 'replace-master')
        if (step.with?.EVENT_TYPE === 'APPROVE') {
          const condition = [job.if, step.if].join(' ')
          if (/pull_request\.title/i.test(condition)) flag(scope, 'avoid-title-approval')
          if (/commit[._](?:msg|message)/i.test(condition)) flag(scope, 'avoid-commit-approval')
        }
      }
    }
  }
  const policy = loadLabelPolicy(read)
  for (const [scope, template] of Object.entries(templates)) {
    if (!routes.has(template)) flag(scope, 'route-template')
    const form: { body: FormField[] } = load('ISSUE_TEMPLATE/' + template)
    const options = form.body.find(field => field.id === 'platform')?.attributes.options ?? []
    for (const target of policy.unmapped(template, options.map(item => item.label))) flag(scope, 'map-' + target)
  }
  return { advisory: true, findings }
}

export function automationAudit (read = localFile) {
  try {
    return inspect(read)
  } catch {
    // YAML errors include excerpts that can contain private configuration.
    throw new Error('Cannot inspect local automation configuration')
  }
}
