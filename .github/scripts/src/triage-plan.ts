import { parseForm } from './issue-form.ts'
import { rankRelated } from './related.ts'

import type { RelatedCandidate } from './related.ts'

export const triageRuleVersion = 2
export const candidateLimit = 8
export type SearchStatus = 'available' | 'incomplete' | 'unavailable' | 'skipped'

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

export function issueKind (labels: string[]) {
  const bug = labels.includes('bug')
  const feature = labels.includes('enhancement')
  if (bug && feature) return 'conflict'
  return bug ? 'bug' : feature ? 'feature' : null
}

export function isReordering (order: unknown, numbers: number[]): order is number[] {
  if (!Array.isArray(order) || order.length !== numbers.length) return false
  const remaining = new Set(numbers)
  return remaining.size === numbers.length &&
    order.every(number => Number.isSafeInteger(number) && number > 0 && remaining.delete(number)) &&
    remaining.size === 0
}

export function eligibleForReranking (numbers: number[]) {
  return numbers.length >= 2 && numbers.length <= 3 && isReordering(numbers, numbers)
}

// Normalize the issue and candidate export at the same boundary for the
// local CLI, historical replay and the sparse GitHub adapter.
export type IssueSnapshot = {
  repo: string
  issue: TriageIssue
  search?: SearchStatus
  candidates?: (RelatedCandidate & { repo: string, commits?: string[] })[]
}

function scopedCandidates ({ repo, issue, search = 'available', candidates = [] }: IssueSnapshot) {
  if (typeof repo !== 'string' || !validRepo(repo) || !validNumber(issue?.number) ||
    typeof issue.title !== 'string' || typeof issue.body !== 'string' ||
    !Array.isArray(issue.labels) || !issue.labels.every(label => typeof label === 'string') ||
    !Array.isArray(candidates)) throw new Error('Invalid issue export')
  if (search !== 'available') return []
  const selected = new Map<number, RelatedCandidate>()
  for (const row of candidates) {
    if (typeof row?.repo !== 'string' || row.repo.toLowerCase() !== repo.toLowerCase() ||
      !validNumber(row.number) || row.number === issue.number || selected.has(row.number) ||
      (row.type !== 'PR' && row.type !== 'Issue')) continue
    const commits = row.type === 'PR' ? row.commits ?? [] : []
    if (typeof row.title !== 'string' || typeof (row.body ?? '') !== 'string' ||
      !Array.isArray(commits) || !commits.every(subject => typeof subject === 'string')) throw new Error('Invalid candidate')
    selected.set(row.number, {
      number: row.number,
      title: row.title,
      type: row.type,
      body: [...commits.slice(0, 10).map(subject => subject.slice(0, 256)), row.body ?? ''].join('\n')
    })
    if (selected.size === candidateLimit) break
  }
  return [...selected.values()]
}

export function triagePlan (input: IssueSnapshot) {
  const { issue, repo } = input
  const candidates = scopedCandidates(input)
  const form = parseForm(issue.body)
  const matches = rankRelated(issue, candidates, repo, form)
  const related = matches.filter(match => match.highConfidence).slice(0, 3).map(match => match.number)
  // Use the template label already present on GitHub. Never let issue text
  // or inferred labels authorize a public follow-up.
  const bug = issueKind(issue.labels) === 'bug'
  const fields = Object.keys(MISSING_INFO_MESSAGES) as Field[]
  const missingInfo = bug ? fields.filter(key => !form.checks[key]) : []
  return { candidates, form, matches, related, missingInfo }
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
