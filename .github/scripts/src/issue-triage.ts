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

export const MISSING_INFO_MESSAGES = Object.freeze({
  'taro-version': '请补充 `taro info` 输出或当前使用的 Taro 版本信息。',
  'reproduction-steps': '请补充稳定复现该问题的操作步骤。',
  'minimal-repro': '请补充最小复现仓库或关键代码片段。',
  'target-platform': '请补充目标平台（如 weapp、h5、rn 等）及宿主环境版本。'
})

const MAX_BODY_CHARS = 3000
const MAX_LABELS = 4
const MAX_RELATED = 3
const MAX_MISSING_INFO = 4
const GITHUB_MODELS = 'https://models.github.ai/inference/chat/completions'
const MODEL_TIMEOUT_MS = 60_000

type MissingInfo = keyof typeof MISSING_INFO_MESSAGES
type Decision = { labels: string[], related: number[], missingInfo: MissingInfo[] }
type SearchItem = { number: number, repository_url: string, title: string, state: string, pull_request?: unknown }

function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isIssueNumber (value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isMissingInfo (value: unknown): value is MissingInfo {
  return typeof value === 'string' && Object.hasOwn(MISSING_INFO_MESSAGES, value)
}

export function truncateText (text: unknown, maxChars = MAX_BODY_CHARS) {
  const value = String(text ?? '').trim()
  if (value.length <= maxChars) return value
  return value.slice(0, maxChars) + '\n...(truncated)'
}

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

export function sanitizeDecision (raw: unknown, existingLabels: string[] = [], candidateNumbers = new Set<number>()): Decision {
  if (!isRecord(raw)) return { labels: [], related: [], missingInfo: [] }
  const existing = new Set(existingLabels)
  const labels = new Set<string>()
  for (const label of Array.isArray(raw.labels) ? raw.labels : []) {
    if (typeof label === 'string' && ALLOWED_LABELS.has(label) && !existing.has(label)) labels.add(label)
    if (labels.size === MAX_LABELS) break
  }
  const related = new Set<number>()
  for (const item of Array.isArray(raw.related) ? raw.related : []) {
    const number = isRecord(item) ? item.number : item
    if (isIssueNumber(number) && candidateNumbers.has(number)) related.add(number)
    if (related.size === MAX_RELATED) break
  }
  const missingInfo = new Set<MissingInfo>()
  for (const code of Array.isArray(raw.missingInfo) ? raw.missingInfo : []) {
    if (isMissingInfo(code)) missingInfo.add(code)
    if (missingInfo.size === MAX_MISSING_INFO) break
  }
  return { labels: [...labels], related: [...related], missingInfo: [...missingInfo] }
}

export function formatComment ({ related = [], missingInfo = [] }: Partial<Decision>) {
  const sections = []
  const validRelated = related.filter(isIssueNumber)
  if (validRelated.length) {
    sections.push('### 可能相关的 Issue / PR\n' + validRelated.map(num => `- #${num}`).join('\n'))
  }
  const validMissing = missingInfo.filter(isMissingInfo)
  if (validMissing.length) {
    sections.push('### 补充信息建议\n' + validMissing.map(code => `- ${MISSING_INFO_MESSAGES[code]}`).join('\n'))
  }
  if (!sections.length) return ''
  return sections.join('\n\n') + '\n\n<sub>由轻量分拣助手自动生成，仅供参考。</sub>'
}

async function githubFetch (request: typeof fetch, path: string, token: string, options: RequestInit = {}) {
  const res = await request(`https://api.github.com${path}`, {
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

async function searchIssues (request: typeof fetch, token: string, query: string): Promise<SearchItem[]> {
  try {
    const search = await githubFetch(request, `/search/issues?q=${encodeURIComponent(query)}&per_page=9`, token, {
      signal: AbortSignal.timeout(10_000)
    })
    if (Array.isArray(search?.items)) return search.items
  } catch {
    // Search is optional. Never log a query or an upstream error body.
  }
  console.warn('Issue search unavailable. Continuing without candidates.')
  return []
}

function inferenceToken (endpoint: string, token: string, custom?: string) {
  if (endpoint === GITHUB_MODELS) return token
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null
  if (url?.protocol !== 'https:' || url.username || url.password || !custom?.trim() || custom.trim() === token.trim()) {
    throw new Error('Custom triage endpoint requires HTTPS and a separate TRIAGE_MODEL_TOKEN')
  }
  return custom
}

// The bug template supplies the label. A model cannot authorize its own follow-up.
function missingFields (labels: string[], body: string): MissingInfo[] {
  if (!labels.includes('bug')) return []
  const fields = new Map<string, string>()
  for (const section of body.split(/^###\s+/m).slice(1)) {
    const [name, ...lines] = section.split('\n')
    const value = lines.join('\n').trim()
    if (value && value !== '_No response_') fields.set(name.trim(), value)
  }
  const missing: MissingInfo[] = []
  if (!fields.has('Taro 版本') && !/\btaro(?:js)?(?:@|\s+v?)\d+\.\d+/i.test(body)) missing.push('taro-version')
  if (!fields.has('复现链接') && !/https?:\/\/|\x60{3}(?:[jt]sx?|vue)\b/i.test(body)) missing.push('minimal-repro')
  if (!missing.length) return []
  if (!fields.has('复现步骤')) missing.push('reproduction-steps')
  if (!/\[x\]/i.test(fields.get('相关平台') ?? '')) missing.push('target-platform')
  return missing
}

async function readModelDecision (request: typeof fetch, endpoint: string, options: RequestInit) {
  let response: Response
  try {
    response = await request(endpoint, options)
  } catch {
    console.warn('Triage model request failed. Skipping triage.')
    return
  }
  if (!response.ok) {
    console.warn(`Triage model unavailable (${response.status}). Skipping triage.`)
    return
  }

  try {
    const data = await response.json()
    const content = Array.isArray(data?.choices) ? data.choices[0]?.message?.content : undefined
    if (typeof content === 'string') {
      const decision: unknown = JSON.parse(content)
      if (isRecord(decision)) return decision
    }
  } catch {
    // The HTTP body and the message content are separate JSON documents.
  }
  console.warn('Invalid triage model response. Skipping triage.')
}

export async function main (env: NodeJS.ProcessEnv, request: typeof fetch) {
  const token = env.GITHUB_TOKEN
  const repo = env.GITHUB_REPOSITORY
  const issueNumber = Number(env.ISSUE_NUMBER)
  const model = env.TRIAGE_MODEL || 'openai/gpt-4o-mini'
  const endpoint = env.TRIAGE_ENDPOINT || GITHUB_MODELS

  if (!token || !repo || !isIssueNumber(issueNumber)) {
    throw new Error('Missing GITHUB_TOKEN, GITHUB_REPOSITORY, or ISSUE_NUMBER')
  }

  const modelToken = inferenceToken(endpoint, token, env.TRIAGE_MODEL_TOKEN)
  const issuePath = `/repos/${repo}/issues/${issueNumber}`
  const issue = await githubFetch(request, issuePath, token)
  const existingLabels = (issue.labels || []).map((label: string | { name: string }) =>
    typeof label === 'string' ? label : label.name).filter(Boolean)

  // Step 1: Zero-token candidate recall via GitHub Search API
  const query = buildSearchQuery(repo, issue.title)
  const candidates = []
  if (query) {
    const items = await searchIssues(request, token, query)
    const repository = `https://api.github.com/repos/${repo}`.toLowerCase()
    for (const item of items) {
      if (!isIssueNumber(item?.number) || item.number === issueNumber ||
        typeof item.repository_url !== 'string' || item.repository_url.toLowerCase() !== repository) continue
      candidates.push({
        number: item.number,
        type: item.pull_request ? 'PR' : 'Issue',
        state: item.state,
        title: item.title
      })
      if (candidates.length === 8) break
    }
  }

  // Step 2: Single-turn lightweight model classification
  const allowedMissingInfo = missingFields(existingLabels, String(issue.body ?? ''))
  const prompt = {
    title: issue.title,
    body: truncateText(issue.body),
    existingLabels,
    allowedLabels: [...ALLOWED_LABELS],
    allowedMissingInfo,
    candidates
  }

  const raw = await readModelDecision(request, endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${modelToken}`,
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
            'Return strict JSON: {"labels": string[], "related": number[], "missingInfo": string[]}.',
            'Rules:',
            '- Choose up to 4 labels ONLY from allowedLabels that are not in existingLabels.',
            '- Include up to 3 issue/PR numbers in related ONLY from candidates when clearly relevant. Do not include reasons or free text.',
            '- Include keys in missingInfo ONLY from allowedMissingInfo if it is a bug report missing those details; otherwise empty array [].'
          ].join('\n')
        },
        { role: 'user', content: JSON.stringify(prompt) }
      ]
    })
  })

  if (!raw) return
  const candidateNumbers = new Set(candidates.map(c => c.number))
  const decision = sanitizeDecision(raw, existingLabels, candidateNumbers)

  if (decision.labels.length) {
    await githubFetch(request, issuePath + '/labels', token, {
      method: 'POST',
      body: JSON.stringify({ labels: decision.labels })
    })
  }

  decision.missingInfo = decision.missingInfo.filter(code => allowedMissingInfo.includes(code))
  const comment = formatComment(decision)
  if (comment) {
    await githubFetch(request, issuePath + '/comments', token, {
      method: 'POST',
      body: JSON.stringify({ body: comment })
    })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env, fetch).catch(err => {
    console.error(err)
    process.exitCode = 1
  })
}
