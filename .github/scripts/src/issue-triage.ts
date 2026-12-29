import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

import { reorder } from './triage-model.ts'
import { formatComment, triagePlan, validNumber, validRepo } from './triage-plan.ts'

import type { RelatedCandidate } from './related.ts'

type SearchItem = { number: number, repository_url: string, title: string, body?: string, pull_request?: unknown }
type Comment = { id: number, body: string, user?: { login: string, type: string } }
const marker = '<!-- taro-issue-triage:v1:'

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

async function searchIssues (request: typeof fetch, token: string, query: string): Promise<SearchItem[] | null> {
  try {
    const search = await githubFetch(request, `/search/issues?q=${encodeURIComponent(query)}&per_page=9`, token)
    if (Array.isArray(search?.items)) return search.items
  } catch {
    // Search is optional. Never log a query or an upstream error body.
  }
  console.warn('Issue search unavailable. Continuing without candidates.')
  return null
}

async function findComment (request: typeof fetch, issuePath: string, token: string) {
  for (let page = 1; page <= 5; page++) {
    const comments: Comment[] = await githubFetch(request, issuePath + '/comments?per_page=100&page=' + page, token)
    if (!Array.isArray(comments)) throw new Error('Invalid issue comments')
    const previous = comments.find(row => row?.user?.login === 'github-actions[bot]' && row.user.type === 'Bot' &&
      typeof row.body === 'string' && row.body.startsWith(marker))
    if (previous) {
      if (!validNumber(previous.id)) throw new Error('Invalid triage comment ID')
      return previous
    }
    if (comments.length < 100) return
  }
  throw new Error('Could not verify comment uniqueness within the page limit')
}

export async function main (env: NodeJS.ProcessEnv, request: typeof fetch) {
  const token = env.GITHUB_TOKEN
  const repo = env.GITHUB_REPOSITORY
  const number = Number(env.ISSUE_NUMBER)
  if (!token?.trim() || !repo || !validRepo(repo) || !validNumber(number)) {
    throw new Error('Missing or invalid GITHUB_TOKEN, GITHUB_REPOSITORY, or ISSUE_NUMBER')
  }
  const issuePath = `/repos/${repo}/issues/${number}`
  const raw = await githubFetch(request, issuePath, token)
  if (raw?.pull_request || raw?.state === 'closed') return
  if (typeof raw?.title !== 'string' || !Array.isArray(raw.labels)) throw new Error('Invalid GitHub issue')
  const issue = {
    number,
    title: raw.title,
    body: typeof raw.body === 'string' ? raw.body : '',
    labels: raw.labels.map((label: string | { name: string }) => typeof label === 'string' ? label : label?.name)
  }
  const query = buildSearchQuery(repo, issue.title)
  const items = query ? await searchIssues(request, token, query) : []
  const repository = `https://api.github.com/repos/${repo}`.toLowerCase()
  const candidates: RelatedCandidate[] = []
  for (const item of items ?? []) {
    if (!validNumber(item?.number) || item.number === number || typeof item.title !== 'string' ||
      typeof item.repository_url !== 'string' || item.repository_url.toLowerCase() !== repository ||
      candidates.some(row => row.number === item.number)) continue
    candidates.push({
      number: item.number,
      type: item.pull_request ? 'PR' : 'Issue',
      title: item.title,
      body: typeof item.body === 'string' ? item.body : ''
    })
    if (candidates.length === 8) break
  }

  const { related, missingInfo } = triagePlan(issue, candidates, repo)
  const preview = formatComment({ related, missingInfo })
  if (env.TRIAGE_DRY_RUN === 'true') return { related, missingInfo, comment: preview }
  if (!preview) return

  // Fingerprint the rule output before optional reranking. A rerun should
  // neither pay for another inference nor replace good results during outages.
  const digest = createHash('sha256').update(preview).digest('hex')
  const header = marker + digest + ' -->\n'
  const previous = await findComment(request, issuePath, token)
  if (previous && (!items || previous.body.startsWith(header))) return
  const order = await reorder(env, request, issue.title, candidates, related)
  const body = header + formatComment({ related: order, missingInfo })
  const path = previous ? `/repos/${repo}/issues/comments/${previous.id}` : issuePath + '/comments'
  await githubFetch(request, path, token, {
    method: previous ? 'PATCH' : 'POST',
    body: JSON.stringify({ body })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env, fetch).then(result => {
    if (result) process.stdout.write(JSON.stringify(result) + '\n')
  }).catch(() => {
    console.error('Issue triage failed. Check GitHub access and input configuration.')
    process.exitCode = 1
  })
}
