import { createHash } from 'node:crypto'

import { formatComment, isReordering, validNumber } from './triage-plan.ts'

import type { SearchStatus } from './triage-plan.ts'

export const marker = '<!-- taro-issue-triage:v1:'
export type PreviousComment = { id: number, digest: string }
export type CommentWrite = {
  kind: 'create-comment' | 'update-comment'
  issueNumber: number
  commentId?: number
  body: string
}
type Publication = {
  reason: 'empty' | 'unchanged' | 'search-unavailable' | 'create' | 'update'
  digest: string | null
  writes: CommentWrite[]
}

// This function has no transport or credentials. A preview cannot authorize
// its own publication. The live caller gets the prior state from GitHub.
export function planComment (issueNumber: number, decision: Parameters<typeof formatComment>[0],
  previous?: PreviousComment, search: SearchStatus = 'available', order = decision.related): Publication {
  if (!validNumber(issueNumber) || (previous && !validNumber(previous.id))) throw new Error('Invalid publication target')
  if (!isReordering(order, decision.related)) throw new Error('Invalid publication order')
  const preview = formatComment(decision)
  // A skipped write leaves the last published marker in place for the next preview.
  if (!preview || (previous && search !== 'available')) {
    const digest = previous && /^[a-f0-9]{64}$/.test(previous.digest) ? previous.digest : null
    return { reason: preview ? 'search-unavailable' : 'empty', digest, writes: [] }
  }

  // Keep the identity independent of optional ranking, even if a provider
  // returns different permutations on successive calls.
  const digest = createHash('sha256').update(preview).digest('hex')
  if (previous?.digest === digest) return { reason: 'unchanged', digest, writes: [] }
  const body = marker + digest + ' -->\n' + formatComment({ related: order, missingInfo: decision.missingInfo })
  const write: CommentWrite = previous
    ? { kind: 'update-comment', issueNumber, commentId: previous.id, body }
    : { kind: 'create-comment', issueNumber, body }
  return { reason: previous ? 'update' : 'create', digest, writes: [write] }
}
