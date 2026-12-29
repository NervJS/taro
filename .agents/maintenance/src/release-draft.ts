import assert from 'node:assert/strict'

type PullRequest = {
  number: number
  title?: string
  labels?: string[]
  base?: string
  merged?: boolean
  inRange?: boolean
  reverted?: boolean
  reverts?: number
  backportOf?: number
  migration?: string
}
type Range = { branch: string, previous: string, candidate: string, prs: PullRequest[] }
type Finding = { number: number, reason: string }

const sections = ['Breaking changes', 'Features', 'Fixes', 'Performance'] as const
type Section = typeof sections[number]
const kinds = new Map<string, Section>([
  ['breaking change', 'Breaking changes'], ['breaking', 'Breaking changes'],
  ['feat', 'Features'], ['feature', 'Features'], ['enhancement', 'Features'],
  ['fix', 'Fixes'], ['bug', 'Fixes'], ['perf', 'Performance'], ['performance', 'Performance']
])

// Keep summaries on one plain-text line. Only this module may create Markdown links.
function plain (value: unknown): value is string {
  return typeof value === 'string' && value.length <= 240 &&
    /^[\p{L}\p{N}][\p{L}\p{N} ,:()，。：、（）!?！？+.-]*$/u.test(value) && !/\.\p{L}/u.test(value)
}

function classify ({ title, labels = [], migration }: PullRequest): { reason: string } | { section: Section, text: string } {
  if (typeof title !== 'string' || title.length > 300) return { reason: 'title' }
  const commit = /^([a-z]+)(?:\(([^()]+)\))?(!)?: +(.+)$/i.exec(title)
  const type = commit?.[1].toLowerCase()
  const scope = commit?.[2]
  const signals = new Set([type, ...labels.map(label => label.trim().toLowerCase())])
  if (signals.has('revert') || /^revert\b/i.test(title)) return { reason: 'unresolved-revert' }
  const groups = new Set<Section>()
  for (const signal of signals) {
    const group = signal && kinds.get(signal)
    if (group) groups.add(group)
  }
  const breaking = commit?.[3] || groups.has('Breaking changes')
  if (type && /^(chore|ci|build|test|docs|style|refactor)$/.test(type) && !breaking) {
    return { reason: groups.size ? 'classification' : 'internal' }
  }
  if (!breaking && groups.size !== 1) return { reason: 'classification' }
  const section = breaking ? 'Breaking changes' : [...groups][0]
  const summary = commit?.[4] ?? title
  if (groups.has('Performance') && /\d/.test(summary)) return { reason: 'check-baseline' }
  if (!plain(summary) || (scope && !plain(scope))) return { reason: 'title' }
  if (breaking && !plain(migration)) return { reason: 'migration' }
  return { section, text: (scope ? scope + ': ' : '') + summary + (breaking ? ' — Migration: ' + migration : '') }
}

function exclusion (pr: PullRequest, branch: string) {
  if (pr.merged === false) return 'unmerged'
  if (pr.inRange === false) return 'out-of-range'
  if (pr.base && pr.base !== branch) return 'other-branch'
  if (pr.reverted === true) return 'reverted'
}

export function releaseDraft ({ branch, previous, candidate, prs }: Range) {
  assert.ok([branch, previous, candidate].every(value => typeof value === 'string' && /^[\w][\w./-]{0,127}$/.test(value)) &&
    previous !== candidate && Array.isArray(prs), 'Expected branch, distinct revisions and a PR list')
  const seen = new Set<number>()
  const inRange = new Set<number>()
  const review: Finding[] = []
  const excluded: Finding[] = []
  const active: PullRequest[] = []
  for (const pr of prs) {
    const number = pr?.number
    assert.ok(Number.isSafeInteger(number) && number > 0 && !seen.has(number), 'Expected unique positive PR numbers')
    seen.add(number)
    assert.ok([pr.reverts, pr.backportOf].every(id => id === undefined || (Number.isSafeInteger(id) && id > 0 && id !== number)) &&
      !(pr.reverts && pr.backportOf), 'Invalid PR relationship')
    assert.ok(pr.labels === undefined || (Array.isArray(pr.labels) && pr.labels.every(label => typeof label === 'string')), 'Expected label names')
    if (pr.merged === true && pr.base === branch && pr.inRange === true) inRange.add(number)
    const reason = exclusion(pr, branch)
    if (reason) excluded.push({ number, reason })
    else if (pr.merged !== true || pr.base !== branch || pr.inRange !== true || pr.reverted !== false) review.push({ number, reason: 'inclusion' })
    else active.push(pr)
  }

  // Reverts and equivalent backports are explicit final-state evidence, never inferred from title text.
  const reverted = new Set(active.map(pr => pr.reverts).filter(Boolean))
  const changes = new Map<number, { section: Section, text: string, numbers: number[] }>()
  const conflicts = new Set<number>()
  for (const pr of active.sort((a, b) => a.number - b.number)) {
    const { number, reverts, backportOf } = pr
    if (reverts && !inRange.has(reverts)) {
      review.push({ number, reason: 'unresolved-revert' })
      continue
    }
    if (reverts || reverted.has(number)) {
      excluded.push({ number, reason: reverts ? 'revert' : 'reverted' })
      continue
    }
    const classification = classify(pr)
    if ('reason' in classification) {
      const { reason } = classification
      const findings = reason === 'internal' ? excluded : review
      findings.push({ number, reason })
      continue
    }
    const { section, text } = classification
    const key = backportOf ?? number
    const prior = changes.get(key)
    if (!prior) changes.set(key, { section, text, numbers: [number] })
    else {
      if (prior.section !== section || prior.text !== text) conflicts.add(key)
      prior.numbers.push(number)
    }
  }
  for (const [key, change] of changes) {
    if (!conflicts.has(key)) continue
    for (const number of change.numbers) review.push({ number, reason: 'check-backport' })
    changes.delete(key)
  }

  const included: number[] = []
  const draft = sections.flatMap(section => {
    const lines = []
    for (const change of changes.values()) {
      if (change.section !== section) continue
      included.push(...change.numbers)
      const links = change.numbers.map(n => `[#${n}](https://github.com/NervJS/taro/pull/${n})`)
      lines.push(`- ${change.text} ${links.join(', ')}`)
    }
    return lines.length ? [[`## ${section}`, ...lines].join('\n')] : []
  }).join('\n\n')
  for (const findings of [review, excluded]) findings.sort((a, b) => a.number - b.number)
  return { draft, included, excluded, review, completenessVerified: false }
}
