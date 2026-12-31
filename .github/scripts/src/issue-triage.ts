import { pathToFileURL } from 'node:url'

import { rankWithModel } from './triage-model.ts'
import { candidateLimit, formatComment, triagePlan, triageRuleVersion, validNumber, validRepo } from './triage-plan.ts'
import { marker, planComment } from './triage-publication.ts'

import type { Ranking } from './triage-model.ts'
import type { IssueSnapshot, SearchStatus } from './triage-plan.ts'
import type { CommentWrite, PreviousComment } from './triage-publication.ts'

type SearchItem = { number: number, repository_url: string, title: string, body?: string, pull_request?: unknown }
type Comment = { id: number, body: string, user?: { login: string, type: string } }
type Issue = { title: string, labels: (string | { name: string })[], body?: string, state: string, pull_request?: unknown }
type Read = <T>(path: string) => Promise<T>

export function buildSearchQuery (repo: string, title: string) {
  const words = String(title ?? '')
    .replace(/[`"'()[\]{}<>|/\\:#*?]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2)
    .slice(0, 6)
  if (!words.length) return ''
  const prefix = 'repo:' + repo + ' '
  const terms = words.join(' ').slice(0, Math.max(0, 256 - prefix.length)).replace(/[\uD800-\uDBFF]$/, '').trim()
  return terms ? prefix + terms : ''
}

async function githubFetch (request: typeof fetch, path: string, token: string, options: RequestInit = {}) {
  const res = await request(`https://api.github.com${path}`, {
    signal: AbortSignal.timeout(10_000),
    ...options,
    redirect: 'error',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers
    }
  })
  if (!res.ok) {
    throw new Error(`GitHub API ${path.split('?')[0]} failed: ${res.status}`)
  }
  return res.json()
}

async function searchIssues (read: Read, query: string): Promise<{ search: SearchStatus, items: SearchItem[] }> {
  if (!query) return { search: 'skipped', items: [] }
  try {
    // Allow one extra result for the issue itself.
    const page = await read<{ items: SearchItem[], incomplete_results: boolean }>(
      `/search/issues?q=${encodeURIComponent(query)}&per_page=${candidateLimit + 1}`
    )
    if (page?.incomplete_results === true) return { search: 'incomplete', items: [] }
    if (page?.incomplete_results === false && Array.isArray(page.items)) return { search: 'available', items: page.items }
  } catch {
    // Search is optional. Never log a query or an upstream error body.
  }
  console.warn('Issue search unavailable. Continuing without candidates.')
  return { search: 'unavailable', items: [] }
}

async function findComment (read: Read, issuePath: string): Promise<PreviousComment | undefined> {
  for (let page = 1; page <= 5; page++) {
    const comments: Comment[] = await read(issuePath + '/comments?per_page=100&page=' + page)
    if (!Array.isArray(comments)) throw new Error('Invalid issue comments')
    const previous = comments.find(row => row?.user?.login === 'github-actions[bot]' && row.user.type === 'Bot' &&
      typeof row.body === 'string' && row.body.startsWith(marker))
    if (previous) {
      if (!validNumber(previous.id)) throw new Error('Invalid triage comment ID')
      return { id: previous.id, digest: previous.body.slice(marker.length).split(' ', 1)[0] }
    }
    if (comments.length < 100) return
  }
  throw new Error('Could not verify comment uniqueness within the page limit')
}

function searchCandidates (items: SearchItem[]): IssueSnapshot['candidates'] {
  const prefix = 'https://api.github.com/repos/'
  return items.flatMap(item => {
    if (typeof item?.title !== 'string' || typeof item.repository_url !== 'string' ||
      !item.repository_url.toLowerCase().startsWith(prefix)) return []
    return [{
      repo: item.repository_url.slice(prefix.length),
      number: item.number,
      type: item.pull_request ? 'PR' as const : 'Issue' as const,
      title: item.title,
      body: typeof item.body === 'string' ? item.body : ''
    }]
  })
}

async function publish (request: typeof fetch, token: string, repo: string, write: CommentWrite) {
  const update = write.kind === 'update-comment'
  const path = update ? `/repos/${repo}/issues/comments/${write.commentId}` : `/repos/${repo}/issues/${write.issueNumber}/comments`
  await githubFetch(request, path, token, {
    method: update ? 'PATCH' : 'POST',
    body: JSON.stringify({ body: write.body })
  })
}

export async function main (env: NodeJS.ProcessEnv, request: typeof fetch) {
  const repo = env.GITHUB_REPOSITORY
  const number = Number(env.ISSUE_NUMBER)
  const dryRun = env.TRIAGE_DRY_RUN === 'true'
  if (env.TRIAGE_DRY_RUN !== undefined && !dryRun && env.TRIAGE_DRY_RUN !== 'false') throw new Error('Invalid TRIAGE_DRY_RUN')
  // Opting into split credentials must not silently restore legacy write access.
  const split = env.TRIAGE_READ_TOKEN !== undefined || env.TRIAGE_WRITE_TOKEN !== undefined
  const readToken = (split ? env.TRIAGE_READ_TOKEN : env.GITHUB_TOKEN)?.trim()
  if (!readToken || !repo || !validRepo(repo) || !validNumber(number)) throw new Error('Invalid issue read configuration')

  const read: Read = path => githubFetch(request, path, readToken)
  const issuePath = `/repos/${repo}/issues/${number}`
  const raw = await read<Issue>(issuePath)
  if (raw?.pull_request || raw?.state === 'closed') {
    return {
      related: [],
      missingInfo: [],
      comment: '',
      dryRun,
      publication: { reason: 'ineligible', digest: null, writes: [] },
      provenance: { source: 'github', ruleVersion: triageRuleVersion, ruleOrder: [], ranking: 'rules', modelStatus: 'skipped', search: 'skipped' }
    }
  }
  if (typeof raw?.title !== 'string' || !Array.isArray(raw.labels)) throw new Error('Invalid GitHub issue')
  const issue = {
    number,
    title: raw.title,
    body: typeof raw.body === 'string' ? raw.body : '',
    labels: raw.labels.map(label => typeof label === 'string' ? label : label?.name)
  }
  const { search, items } = await searchIssues(read, buildSearchQuery(repo, issue.title))
  const { candidates, related, missingInfo } = triagePlan({ repo, issue, search, candidates: searchCandidates(items) })
  const decision = { related, missingInfo }
  let previous: PreviousComment | undefined
  if (related.length || missingInfo.length) {
    previous = await findComment(read, issuePath)
  } else if (dryRun) {
    // Only empty previews can safely return a missing digest if the scan fails.
    previous = await findComment(read, issuePath).catch(() => undefined)
  }
  let publication = planComment(number, decision, previous, search)
  let ranking: Ranking | undefined
  if (!dryRun && publication.writes.length) {
    const token = (split ? env.TRIAGE_WRITE_TOKEN : env.GITHUB_TOKEN)?.trim()
    if (!token || (split && token === readToken)) throw new Error('Invalid issue publication credential')
    ranking = await rankWithModel(env, request, issue.title, candidates, related)
    if (ranking.source === 'model') publication = planComment(number, decision, previous, search, ranking.related)
    await publish(request, token, repo, publication.writes[0])
  }
  const result = { related: ranking?.related ?? related, missingInfo }
  return {
    ...result,
    comment: formatComment(result),
    dryRun,
    publication,
    provenance: {
      source: 'github',
      ruleVersion: triageRuleVersion,
      ruleOrder: related,
      ranking: ranking?.source ?? 'rules',
      modelStatus: ranking?.status ?? 'skipped',
      search
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env, fetch).then(response => {
    const { dryRun, publication, provenance, ...result } = response
    const output = { version: 1, report: 'issue-triage', ok: true, dryRun, publication, provenance, result }
    process.stdout.write(JSON.stringify(output) + '\n')
  }).catch(() => {
    process.stdout.write(JSON.stringify({ version: 1, ok: false, error: 'report-failed' }) + '\n')
    process.stderr.write('Issue triage failed. Check GitHub access and input configuration.\n')
    process.exitCode = 1
  })
}
