import { parseForm } from './issue-form.ts'
import { rankRelated } from './related.ts'

import type { RelatedCandidate } from './related.ts'

export const MISSING_INFO_MESSAGES = Object.freeze({
  version: '请补充 `taro info` 输出或当前使用的完整 Taro 版本号。',
  reproduction: '请在复现链接中补充最小复现仓库。',
  steps: '请补充稳定复现该问题的操作步骤。',
  platform: '请补充目标平台及宿主环境版本。'
})
type Field = keyof typeof MISSING_INFO_MESSAGES
export type TriageIssue = { number: number, title: string, body: string, labels: string[] }
export const validNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

export const validRepo = (repo: string) => /^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo) && !/\/\.{1,2}$/.test(repo)

export function triagePlan (issue: TriageIssue, candidates: RelatedCandidate[], repo: string) {
  const form = parseForm(issue.body)
  const matches = rankRelated(issue, candidates, repo)
  const related = matches.filter(match => match.highConfidence).slice(0, 3).map(match => match.number)
  // Use the template label already present on GitHub. Never let issue text
  // or inferred labels authorize a public follow-up.
  const bug = issue.labels.includes('bug') && !issue.labels.includes('enhancement')
  const fields = Object.keys(MISSING_INFO_MESSAGES) as Field[]
  const missingInfo = bug ? fields.filter(key => !form.checks[key]) : []
  return { form, matches, related, missingInfo }
}

export function formatComment ({ related, missingInfo }: { related: number[], missingInfo: Field[] }) {
  const sections = []
  const numbers = [...new Set(related.filter(validNumber))].slice(0, 3)
  const fields = [...new Set(missingInfo.filter(key => typeof key === 'string' && Object.hasOwn(MISSING_INFO_MESSAGES, key)))]
  if (numbers.length) sections.push('### 可能相关的 Issue / PR\n' + numbers.map(num => `- #${num}`).join('\n'))
  if (fields.length) sections.push('### 补充信息建议\n' + fields.map(key => `- ${MISSING_INFO_MESSAGES[key]}`).join('\n'))
  if (!sections.length) return ''
  return sections.join('\n\n') + '\n\n<sub>由轻量分拣助手自动生成，仅供参考。</sub>'
}
