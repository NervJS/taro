import { parseForm } from './issue-form.ts'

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
// Engines put the property name either before "of undefined" or in a trailing "(reading ...)".
const propertyError = /cannot read propert(?:y|ies)(?:\s+['"][^'"]+['"])?(?:\s+of\s+(?:undefined|null)\b(?:\s*\(reading\s+[^)]*\))?)?/g

// Han bigrams avoid requiring whitespace or a locale-specific segmenter.
function titleTerms (title: string) {
  const text = title.normalize('NFKC').toLowerCase()
    .replace(errorCodes, ' ')
    .replace(propertyError, ' ')
    .replace(/cannot find module|unexpected token.*?in json at position|\btaro\d+\b/g, ' ')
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

const excerpt = (issue: Issue) => (issue.body ?? '').slice(0, 12000)

function signals (issue: Issue, repo: string) {
  const title = issue.title.slice(0, 256)
  const text = title + '\n' + excerpt(issue)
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

const miniPrograms = [
  '微信小程序', '企业微信小程序', '京东小程序', '百度小程序', '支付宝小程序', '支付宝 IOT 小程序',
  '头条小程序', 'QQ 小程序', '钉钉小程序', '飞书小程序', '快手小程序'
]
const knownPlatforms = new Set([
  ...miniPrograms, 'Web 端（H5）', '移动端（React-Native）', '鸿蒙（Harmony）',
  '鸿蒙容器（Harmony Hybrid）', 'ASCF 元服务', '快应用（QuickApp）'
])

// All platforms, new platforms and unrecognized choices cannot rule out overlap.
function selectedPlatforms (names: string[]) {
  const values = new Set(names.flatMap(name => name === '所有小程序' ? miniPrograms : [name]))
  if (values.size && [...values].every(name => knownPlatforms.has(name))) return values
}

function incompatibleTargets (a: ReturnType<typeof parseForm>, b: ReturnType<typeof parseForm>) {
  if (a.selectedCompiler && b.selectedCompiler && a.selectedCompiler !== b.selectedCompiler) return true
  const left = selectedPlatforms(a.fields.platform)
  const right = selectedPlatforms(b.fields.platform)
  return !!left && !!right && !overlap(left, right)
}

// Candidates must already be scoped to the repository. Scores order hints, not probabilities.
// Never return report text, file paths, or URLs from untrusted input.
export function rankRelated (issue: Issue, candidates: RelatedCandidate[], repo: string, form = parseForm(issue.body ?? '')): RelatedMatch[] {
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
    // Explicit references and independent diagnostics still count across targets.
    const title = similarity >= 0.55 && !incompatibleTargets(form, parseForm(excerpt(candidate)))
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
