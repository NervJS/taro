import { formatComment, scopedCandidates, triagePlan } from '../../../.github/scripts/src/triage-plan.ts'
import { labelPlan } from './label-policy.ts'

import type { IssueSnapshot } from '../../../.github/scripts/src/triage-plan.ts'

function packageHints (input: string) {
  const pattern = /(?:^|[^\w.-])(?:packages\/taro-platform-|@tarojs\/plugin-platform-)(weapp|alipay|h5|tt|qq|jd|swan|ascf|harmony(?:-hybrid|-cpp)?)(?![\w-])/gi
  const targets = new Set(Array.from(input.matchAll(pattern), match => match[1].toLowerCase()))
  if (/(?:^|[^\w.-])(?:packages\/|@tarojs\/)taro-h5(?![\w-])/i.test(input)) targets.add('h5')
  if (/(?:^|[^\w.-])(?:packages\/taro-|@tarojs\/)rn-runner(?![\w-])/i.test(input)) targets.add('rn')
  return [...targets]
}

// Inputs should be redacted exports. Never fetch a URL or return raw fields.
export function issuePlan (input: IssueSnapshot) {
  const { repo, issue } = input
  const sameRepo = scopedCandidates(input)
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
