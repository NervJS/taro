import { pathToFileURL } from 'node:url'

export const ALLOWED_LABELS = new Set([
  // Areas
  'A-PreBundle', 'A-api', 'A-babel', 'A-cli', 'A-components', 'A-docs',
  'A-loader', 'A-plugin', 'A-router', 'A-runner', 'A-runtime', 'A-taroize', 'A-typings',
  // Frameworks
  'F-preact', 'F-react', 'F-solid', 'F-vue2', 'F-vue3',
  // Targets
  'T-alipay', 'T-dd', 'T-feishu', 'T-h5', 'T-harmony', 'T-harmony_hybrid',
  'T-jd', 'T-kwai', 'T-qq', 'T-quickapp', 'T-qy', 'T-rn', 'T-swan', 'T-tt', 'T-weapp',
  // Versions
  'V-1', 'V-2', 'V-3', 'V-4',
  // Types
  'bug', 'enhancement', 'perf', 'question'
])

const MAX_BODY_CHARS = 3000
const MAX_LABELS = 4
const MAX_RELATED = 3

export function truncateText (text, maxChars = MAX_BODY_CHARS) {
  const value = String(text ?? '').trim()
  if (value.length <= maxChars) return value
  return value.slice(0, maxChars) + '\n...(truncated)'
}

export function buildSearchQuery (repo, title, issueNumber) {
  const words = String(title ?? '')
    .replace(/[`"'()[\]{}<>|/\\:#*?]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2)
    .slice(0, 6)
  if (!words.length) return ''
  return `repo:${repo} ${words.join(' ')} -issue:${issueNumber}`
}

export function sanitizeDecision (raw, existingLabels = [], candidateNumbers = new Set()) {
  const existing = new Set(existingLabels)
  const labels = Array.isArray(raw?.labels)
    ? [...new Set(raw.labels.filter(l => typeof l === 'string' && ALLOWED_LABELS.has(l) && !existing.has(l)))].slice(0, MAX_LABELS)
    : []
  const related = Array.isArray(raw?.related)
    ? raw.related
      .filter(item => item && Number.isInteger(item.number) && candidateNumbers.has(item.number) && typeof item.reason === 'string' && item.reason.trim())
      .slice(0, MAX_RELATED)
      .map(item => ({ number: item.number, reason: item.reason.trim().slice(0, 140) }))
    : []
  const missingInfo = typeof raw?.missingInfo === 'string' && raw.missingInfo.trim()
    ? raw.missingInfo.trim().slice(0, 240)
    : ''
  return { labels, related, missingInfo }
}

export function formatComment ({ related, missingInfo }) {
  const sections = []
  if (related.length) {
    sections.push('### 可能相关的 Issue / PR\n' + related.map(r => `- #${r.number}：${r.reason}`).join('\n'))
  }
  if (missingInfo) {
    sections.push('### 补充信息建议\n' + missingInfo)
  }
  if (!sections.length) return ''
  return sections.join('\n\n') + '\n\n<sub>由轻量分拣助手自动生成，仅供参考。</sub>'
}

async function githubFetch (path: string, token: string, options: RequestInit = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers
    }
  })
  if (!res.ok) {
    throw new Error(`GitHub API ${path} failed: ${res.status} ${await res.text()}`)
  }
  return res.json()
}

async function main () {
  const token = process.env.GITHUB_TOKEN
  const repo = process.env.GITHUB_REPOSITORY
  const issueNumber = Number(process.env.ISSUE_NUMBER)
  const model = process.env.TRIAGE_MODEL || 'openai/gpt-4o-mini'
  const endpoint = process.env.TRIAGE_ENDPOINT || 'https://models.github.ai/inference/chat/completions'

  if (!token || !repo || !Number.isInteger(issueNumber)) {
    throw new Error('Missing GITHUB_TOKEN, GITHUB_REPOSITORY, or ISSUE_NUMBER')
  }

  const issue = await githubFetch(`/repos/${repo}/issues/${issueNumber}`, token)
  const existingLabels = (issue.labels || []).map(l => typeof l === 'string' ? l : l.name).filter(Boolean)

  // Step 1: Zero-token candidate recall via GitHub Search API
  const query = buildSearchQuery(repo, issue.title, issueNumber)
  let candidates = []
  if (query) {
    const search = await githubFetch(`/search/issues?q=${encodeURIComponent(query)}&per_page=8`, token)
    candidates = (search.items || [])
      .filter(item => item.number !== issueNumber)
      .slice(0, 8)
      .map(item => ({
        number: item.number,
        type: item.pull_request ? 'PR' : 'Issue',
        state: item.state,
        title: item.title
      }))
  }

  // Step 2: Single-turn lightweight model classification
  const prompt = {
    title: issue.title,
    body: truncateText(issue.body),
    existingLabels,
    allowedLabels: [...ALLOWED_LABELS],
    candidates
  }

  const aiRes = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: [
            'You triage GitHub issues for NervJS/taro.',
            'Return strict JSON: {"labels": string[], "related": [{"number": number, "reason": string}], "missingInfo": string}.',
            'Rules:',
            '- Choose up to 4 labels ONLY from allowedLabels that are not in existingLabels.',
            '- Include related items ONLY from candidates when clearly relevant (at most 3). Write reason in concise Chinese.',
            '- Set missingInfo in concise Chinese ONLY if it is a bug report missing Taro version or minimal reproduction steps; otherwise empty string "".'
          ].join('\n')
        },
        { role: 'user', content: JSON.stringify(prompt) }
      ]
    })
  })

  if (!aiRes.ok) {
    console.warn(`Triage model unavailable (${aiRes.status}); skipping without failing workflow.`)
    return
  }

  const aiData = await aiRes.json()
  const content = aiData?.choices?.[0]?.message?.content || '{}'
  const raw = JSON.parse(content)
  const candidateNumbers = new Set(candidates.map(c => c.number))
  const decision = sanitizeDecision(raw, existingLabels, candidateNumbers)

  if (decision.labels.length) {
    await githubFetch(`/repos/${repo}/issues/${issueNumber}/labels`, token, {
      method: 'POST',
      body: JSON.stringify({ labels: decision.labels })
    })
  }

  const comment = formatComment(decision)
  if (comment) {
    await githubFetch(`/repos/${repo}/issues/${issueNumber}/comments`, token, {
      method: 'POST',
      body: JSON.stringify({ body: comment })
    })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(err)
    process.exitCode = 1
  })
}
