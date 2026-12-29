import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../.github/', import.meta.url))
const yaml = createRequire(new URL('../../../packages/project-graph/package.json', import.meta.url))('js-yaml')
const templates = { bug: 'bug_report.yml', feature: 'feature_request.yml' }
const targets = { 'ASCF 元服务': 'map-ascf', '支付宝 IOT 小程序': 'map-alipay-iot' }

function localFile (name: string) {
  const file = join(root, name)
  if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw new Error('Invalid local workflow file')
  return readFileSync(file, 'utf8')
}

// Resolve only literal settings in the checked-in Taro workflows. Never evaluate expressions.
function inspect (load: (name: string) => any) {
  const findings: { scope: string, code: string }[] = []
  function flag (scope: string, code: string) {
    if (!findings.some(row => row.scope === scope && row.code === code)) findings.push({ scope, code })
  }
  const routes = new Set<string>()
  for (const scope of ['issue-triage', 'issue-labeler', 'auto-review']) {
    const workflow = load('workflows/' + scope + '.yml')
    for (const job of Object.values<any>(workflow.jobs)) {
      const permissions = job.permissions ?? workflow.permissions
      if (!permissions) flag(scope, 'declare-permissions')
      if (permissions === 'write-all') flag(scope, 'narrow-permissions')
      if (['read-all', 'write-all'].includes(permissions) || ['read', 'write'].includes(permissions?.models)) {
        flag(scope, 'remove-models-permission')
      }
      if (scope === 'issue-labeler') {
        for (const template of job.strategy?.matrix?.template ?? []) routes.add(template)
      }
      for (const step of job.steps ?? []) {
        if (/^actions\/checkout@/i.test(step.uses)) {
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
        if (/@master$/i.test(step.uses)) flag(scope, 'replace-master')
        if (step.with?.EVENT_TYPE === 'APPROVE') {
          const condition = [job.if, step.if].join(' ')
          if (/pull_request\.title/i.test(condition)) flag(scope, 'avoid-title-approval')
          if (/commit[._](?:msg|message)/i.test(condition)) flag(scope, 'avoid-commit-approval')
        }
      }
    }
  }
  const { policy } = load('advanced-issue-labeler.yml')
  for (const [scope, template] of Object.entries(templates)) {
    if (!routes.has(template)) flag(scope, 'route-template')
    const form = load('ISSUE_TEMPLATE/' + template)
    const options = form.body.find(field => field.id === 'platform')?.attributes.options ?? []
    const keys = policy.filter(rule => rule.template.includes(template)).flatMap(rule => rule.section)
      .filter(section => section.id.includes('platform')).flatMap(section => section.label.flatMap(row => row.keys))
    for (const [label, code] of Object.entries(targets)) {
      if (options.some(item => item.label === label) && !keys.includes(label)) flag(scope, code)
    }
  }
  return { advisory: true, findings }
}

export function automationAudit (read = localFile) {
  try {
    return inspect(file => yaml.load(read(file)))
  } catch {
    // YAML errors include excerpts that can contain private configuration.
    throw new Error('Cannot inspect local automation configuration')
  }
}
