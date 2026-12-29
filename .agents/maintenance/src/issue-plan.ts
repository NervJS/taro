import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { formatComment, triagePlan, validNumber, validRepo } from '../../../.github/scripts/src/triage-plan.ts'

import type { parseForm } from '../../../.github/scripts/src/issue-form.ts'
import type { RelatedCandidate } from '../../../.github/scripts/src/related.ts'
import type { TriageIssue } from '../../../.github/scripts/src/triage-plan.ts'

const root = new URL('../../../', import.meta.url)
type Fields = ReturnType<typeof parseForm>['fields']
type Policy = {
  template: string[]
  section: { id: (keyof Fields)[], label: { name: string, keys: string[] }[] }[]
}

// These targets exist in the forms but have no dedicated label in either
// checked-in policy. Surface them for review without inventing public labels.
const specialTargets = new Map([['ASCF 元服务', 'ascf'], ['支付宝 IOT 小程序', 'alipay-iot']])

function labelPlan (fields: Fields, labels: string[]) {
  const yaml = createRequire(new URL('packages/project-graph/package.json', root))('js-yaml')
  const rules: Policy[] = yaml.load(readFileSync(new URL('.github/advanced-issue-labeler.yml', root), 'utf8')).policy
  const bug = labels.includes('bug')
  const feature = labels.includes('enhancement')
  const template = bug === feature ? null : bug ? 'bug_report.yml' : 'feature_request.yml'
  const policy = rules.find(rule => rule.template.includes(template))
  const suggested = new Set<string>()
  const conflicts = new Set<string>()
  const platforms = new Set<string>()
  if (bug && feature) conflicts.add('type')
  for (const { id, label } of policy?.section ?? []) {
    for (const key of id) {
      const values = fields[key]
      for (const { name, keys } of label) {
        if (!values?.some(value => keys.includes(value))) continue
        if (key === 'platform') platforms.add(name)
        // Template versions, areas and frameworks are single-choice. An
        // existing maintainer selection wins. Multiple platforms are valid.
        if (key !== 'platform' && label.some(row => row.name !== name && labels.includes(row.name))) {
          conflicts.add(key)
        } else if (!labels.includes(name)) suggested.add(name)
      }
    }
  }
  const unmapped = new Set<string>()
  const platformRules = policy?.section.find(row => row.id.includes('platform'))?.label ?? []
  for (const value of fields.platform) {
    const target = specialTargets.get(value)
    if (target && !platformRules.some(row => row.keys.includes(value))) unmapped.add(target)
  }
  return {
    labels: { template, suggested: [...suggested], conflicts: [...conflicts] },
    selected: [...platforms],
    unmapped: [...unmapped]
  }
}

function packageHints (input: string) {
  const pattern = /(?:^|[^\w.-])(?:packages\/taro-platform-|@tarojs\/plugin-platform-)(weapp|alipay|h5|tt|qq|jd|swan|ascf|harmony(?:-hybrid|-cpp)?)(?![\w-])/gi
  const targets = new Set(Array.from(input.matchAll(pattern), match => match[1].toLowerCase()))
  if (/(?:^|[^\w.-])(?:packages\/|@tarojs\/)taro-h5(?![\w-])/i.test(input)) targets.add('h5')
  if (/(?:^|[^\w.-])(?:packages\/taro-|@tarojs\/)rn-runner(?![\w-])/i.test(input)) targets.add('rn')
  return [...targets]
}

type Input = {
  repo: string
  issue: TriageIssue
  candidates?: (RelatedCandidate & { repo: string, commits?: string[] })[]
}

// Inputs should be redacted exports. Never fetch a URL or return raw fields.
export function issuePlan ({ repo, issue, candidates = [] }: Input) {
  assert.ok(typeof repo === 'string' && validRepo(repo) && validNumber(issue?.number) &&
    typeof issue.title === 'string' && typeof issue.body === 'string' &&
    Array.isArray(issue.labels) && issue.labels.every(label => typeof label === 'string'), 'Invalid issue export')
  assert.ok(Array.isArray(candidates), 'Expected exported candidates')
  const sameRepo = candidates.filter(row => typeof row?.repo === 'string' && row.repo.toLowerCase() === repo.toLowerCase())
    .map(row => {
      assert.ok(typeof row.title === 'string' && typeof (row.body ?? '') === 'string', 'Invalid candidate')
      const commits = row.type === 'PR' ? row.commits ?? [] : []
      assert.ok(Array.isArray(commits) && commits.every(message => typeof message === 'string'), 'Invalid PR subjects')
      return { ...row, body: [...commits.slice(0, 10).map(subject => subject.slice(0, 256)), row.body ?? ''].join('\n') }
    })
  const { form, matches, related, missingInfo } = triagePlan(issue, sameRepo, repo)
  const { labels, selected, unmapped } = labelPlan(form.fields, issue.labels)
  return {
    advisory: true,
    labels,
    compilers: form.compilers,
    platforms: {
      selected,
      unmapped,
      packageHints: packageHints(issue.title + '\n' + issue.body)
    },
    checks: form.checks,
    matches,
    related,
    missingInfo,
    comment: formatComment({ related, missingInfo })
  }
}
