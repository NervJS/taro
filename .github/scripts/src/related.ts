type Issue = { number: number, title: string, body?: string }
export type RelatedCandidate = Issue & { type: 'Issue' | 'PR', state?: string }
type Reason = 'reference' | 'title' | 'error-code' | 'stack-frame' | 'package'
export type RelatedMatch = Pick<RelatedCandidate, 'number' | 'type'> & {
  score: number
  reasons: Reason[]
  highConfidence: boolean
  possibleDuplicate: boolean
}

const common = new Set('the and for with from when after not in at of bug fix feat issue error typeerror build failed fails taro tarojs project'.split(' '))
const errorCodes = /\b(?:TS\d{3,6}|ERR_[A-Z0-9_]+|MODULE_NOT_FOUND|ENOENT|EACCES|ECONNRESET)\b/gi

// Han bigrams avoid requiring whitespace or a locale-specific segmenter.
function titleTerms (title: string) {
  const text = title.normalize('NFKC').toLowerCase()
    .replace(errorCodes, ' ')
    .replace(/cannot read propert(?:y|ies)|cannot find module|unexpected token.*?in json at position|\btaro\d+\b/g, ' ')
    .replace(/微信小程序|小程序|编译|打包|失败|报错|错误|异常|问题|修复|出现/g, ' ')
  const terms = new Set<string>()
  for (const [word] of text.matchAll(/\p{Script=Han}+|[a-z][a-z0-9_]+/gu)) {
    if (/^[a-z]/.test(word)) {
      if (!common.has(word)) terms.add(word)
    } else {
      for (let i = 1; i < word.length; i++) terms.add(word.slice(i - 1, i + 1))
    }
  }
  return terms
}

function references (text: string, repo: string) {
  const numbers = new Set<number>()
  const prose = text.replace(/<!--[\s\S]*?(?:-->|$)|~~~[\s\S]*?(?:~~~|$)|```[\s\S]*?(?:```|$)|`[^`\n]*`/g, ' ')
  const pattern = /(?:^|[\s(:（，,：])(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/|(?:([\w.-]+\/[\w.-]+))?#)([1-9]\d*)\b/gi
  for (const [, link, prefix, number] of prose.matchAll(pattern)) {
    const owner = link ?? prefix
    if (!owner || owner.toLowerCase() === repo.toLowerCase()) numbers.add(Number(number))
  }
  return numbers
}

function signals (issue: Issue, repo: string) {
  const title = issue.title.slice(0, 256)
  const text = title + '\n' + (issue.body ?? '').slice(0, 12000)
  const codes = new Set(text.toUpperCase().match(errorCodes))
  const packages = new Set<string>()
  const frames = new Set<string>()
  const paths = /(?:^|[^\w.-])(?:packages\/taro-|@tarojs\/)([\w-]+)(?:\/(?:src|dist)\/([\w./-]+)\.[cm]?[jt]sx?:\d+)?/gi
  for (const [, name, path] of text.replaceAll('\\', '/').matchAll(paths)) {
    packages.add(name)
    if (path) frames.add(name + '/' + path)
  }
  return { terms: titleTerms(title), refs: references(text, repo), codes, packages, frames }
}

const overlap = (a: Set<string>, b: Set<string>) => [...a].filter(value => b.has(value)).length

// Candidates must already be scoped to the repository. Scores order hints, not probabilities.
// Never return report text, file paths, or URLs from untrusted input.
export function rankRelated (issue: Issue, candidates: RelatedCandidate[], repo: string): RelatedMatch[] {
  const source = signals(issue, repo)
  const matches = new Map<number, RelatedMatch>()
  for (const candidate of candidates) {
    const { number, type } = candidate
    if (!Number.isSafeInteger(number) || number <= 0 || number === issue.number ||
      (type !== 'Issue' && type !== 'PR') || typeof candidate.title !== 'string') continue
    const target = signals(candidate, repo)
    const referenced = source.refs.has(number) || target.refs.has(issue.number)
    const shared = overlap(source.terms, target.terms)
    const similarity = shared < 2 ? 0 : 2 * shared / (source.terms.size + target.terms.size)
    const title = similarity >= 0.55
    const code = overlap(source.codes, target.codes) > 0
    const frame = overlap(source.frames, target.frames) > 0
    const pkg = overlap(source.packages, target.packages) > 0
    if (!referenced && !title && !frame && !(code && pkg)) continue

    const reasons: Reason[] = []
    if (referenced) reasons.push('reference')
    if (title) reasons.push('title')
    if (code) reasons.push('error-code')
    if (frame) reasons.push('stack-frame')
    if (pkg) reasons.push('package')

    const points = (title ? similarity * (shared >= 3 ? 85 : 50) : 0) +
      (code ? 30 : 0) + (frame ? 45 : 0) + (pkg ? 5 : 0)
    const score = referenced ? 1 : Math.min(99, Math.round(points)) / 100
    const highConfidence = score >= 0.8
    const possibleDuplicate = type === 'Issue' && points >= 80 && ((shared >= 3 && similarity >= 0.85) || (frame && code))
    if ((matches.get(number)?.score ?? 0) < score) {
      matches.set(number, { number, type, score, reasons, highConfidence, possibleDuplicate })
    }
  }
  return [...matches.values()].sort((a, b) => b.score - a.score || a.number - b.number)
}
