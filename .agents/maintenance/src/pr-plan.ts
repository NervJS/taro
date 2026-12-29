import assert from 'node:assert/strict'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { testFile } from './benchmark.ts'
import { isApiPath } from './catalog.ts'
import { review } from './checks.ts'
import { selectTests } from './coverage.ts'
import { releaseReport } from './planning.ts'
import { owner } from './test-ranking.ts'
import { loadPicomatch } from './workspace-deps.ts'

import type { SelectionCheck } from './coverage.ts'

// Incomplete evidence is valid input. The report lists the fields still needed.
type EvidenceFields = {
  case?: string
  command?: string
  environment?: string
  assertion?: string
  control?: string
}
type EvidenceRun = EvidenceFields & { revision?: string, status?: string, observed?: string }
type PullRequest = {
  number: number
  title: string
  base: string
  files: string[]
  issues: number[]
  body?: string
  author?: string
  renames?: { from: string, to: string }[]
  evidence?: EvidenceFields & { before?: EvidenceRun, after?: EvidenceRun }
}
type Contribution = { author: string, files: string[] }

export type PrPlanInput = {
  pr: PullRequest & { body: string }
  related?: PullRequest[]
  codeowners?: string
  contributions?: Contribution[]
}

type RiskReason =
  | 'public-api' | 'public-contract' | 'shared-dependency' | 'native' | 'production-change'
  | 'no-test-change' | 'missing-evidence' | 'incomplete-description' | 'related-pr' | 'incomplete-test-plan'
type PlannedCheck = Pick<SelectionCheck, 'kind' | 'value' | 'reasons'>
type TestPlan = { selected: PlannedCheck[], requiredGaps: PlannedCheck[], split: boolean, shallow?: boolean }

export type PrPlanResult = {
  advisory: true
  number: number
  risk: { level: 'high' | 'medium' | 'low', reasons: RiskReason[] }
  directConsumers: number
  missing: string[]
  evidence: { complete: boolean, gaps: string[] } | null
  overlaps: number[]
  checks: string[]
  untested: string[]
  tests: TestPlan
  reviewers: ReturnType<typeof reviewers>
}

const root = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)))
const handle = /^@[a-z\d][a-z\d-]{0,38}(?:\/[a-z\d][a-z\d-]{0,79})?$/i
const safePath = (path: string) => typeof path === 'string' && path.length < 1024 &&
  /^[\p{L}\p{N}_./ -]+$/u.test(path) && path.split('/').every(part => part.trim() && part !== '.' && part !== '..')

function localOwners (): string | undefined {
  for (const name of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
    const path = join(root, name)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) continue
    assert.ok(stat.isFile() && stat.size <= 3 * 1024 * 1024 && realpathSync(path) === path, 'Invalid local CODEOWNERS')
    return readFileSync(path, 'utf8')
  }
}

// Support common positive globs only. A later matching rule may clear all owners.
function ownersByPath (files: string[], rules: string) {
  assert.ok(typeof rules === 'string' && Buffer.byteLength(rules) <= 3 * 1024 * 1024, 'Expected CODEOWNERS text')
  const glob = loadPicomatch()
  const owners = new Map<string, string[]>()
  for (const line of rules.split(/\r?\n/)) {
    const [pattern, ...names] = line.split('#', 1)[0].trim().split(/\s+/)
    if (!/^[\w.*/?-]+$/.test(pattern) || pattern.length > 1024) continue
    const path = pattern.includes('/') ? pattern.replace(/^\//, '') : '**/' + pattern
    const matches = glob(path.endsWith('/') ? path + '**' : [path, path + '/**'], { dot: true })
    const aliases = names.filter(name => handle.test(name))
    for (const file of files) if (matches(file)) owners.set(file, aliases)
  }
  return owners
}

function reviewers (files: string[], rules: string, contributions: Contribution[], author?: string) {
  const scores = new Map<string, { owned: number, paths: Set<string> }>()
  const touched = new Set(files)
  function candidate (name: string) {
    const key = name.toLowerCase()
    if (!scores.has(key)) scores.set(key, { owned: 0, paths: new Set() })
    return scores.get(key)
  }
  for (const names of ownersByPath(files, rules).values()) {
    for (const name of new Set(names.map(name => name.toLowerCase()))) candidate(name).owned++
  }
  assert.ok(Array.isArray(contributions), 'Expected redacted contribution records')
  for (const row of contributions) {
    assert.ok(typeof row?.author === 'string' && handle.test(row.author) && Array.isArray(row.files) &&
      row.files.every(safePath), 'Expected an anonymized handle and relative paths')
    for (const file of row.files) if (touched.has(file)) candidate(row.author).paths.add(file)
  }
  if (author !== undefined) {
    assert.ok(typeof author === 'string' && handle.test(author), 'Expected a PR author handle')
    scores.delete(author.toLowerCase())
  }
  return [...scores].map(([handle, { owned, paths }]) => ({ handle, owned, contributed: paths.size }))
    .sort((a, b) => b.owned - a.owned || b.contributed - a.contributed || a.handle.localeCompare(b.handle)).slice(0, 5)
}

function availableTest (file: string) {
  const path = join(root, file)
  try {
    return lstatSync(path).isFile() && realpathSync(path) === path
  } catch {
    return false
  }
}

function testPlan (paths: string[], removed: Set<string>): TestPlan {
  const files = paths.filter(path => !/\.md$/i.test(path))
  if (!files.length || files.length > 50) return { selected: [], requiredGaps: [], split: files.length > 50 }
  const { selected, requiredGaps, shallow } = selectTests({ files })
  const current = (rows: SelectionCheck[]) => rows.filter(row => !removed.has(row.value))
    .map(({ kind, value, reasons }) => ({ kind, value, reasons }))
  return { selected: current(selected), requiredGaps: current(requiredGaps), shallow, split: false }
}

export function prPlan (
  { pr, related, codeowners = '', contributions = [] }: PrPlanInput,
  repositoryOwners: string | null = localOwners()
): PrPlanResult {
  const { renames = [] } = pr
  assert.ok(Array.isArray(pr.files) && pr.files.every(safePath) && Array.isArray(renames) &&
    renames.every(pair => safePath(pair?.from) && safePath(pair.to) && pair.from !== pair.to), 'Invalid PR paths')
  const targets = new Set<string>(renames.map(pair => pair.to))
  const removed = new Set<string>(renames.map(pair => pair.from).filter(path => !targets.has(path)))
  const files = [...new Set<string>([...pr.files, ...targets, ...removed])]
  // Keep deleted paths for review, but exclude unavailable tests even if history recommends them.
  for (const file of files) {
    if (!removed.has(file) && testFile.test(file) && !availableTest(file)) removed.add(file)
  }
  const current = files.filter(path => !removed.has(path))
  const { number, missing, overlaps, validation, evidence } = review({ pr: { ...pr, files }, related })
  const { risks, downstream, inspect } = releaseReport({ files })
  const suggested = reviewers(files, repositoryOwners ?? codeowners, contributions, pr.author)
  const tests = testPlan(current, removed)
  const sources = files.filter(path => /\/(?:src|types)\//.test(path) && !testFile.test(path) && !/\.md$/i.test(path))
  const production = risks.length || inspect.length || sources.length
  const reasons: RiskReason[] = []
  if (sources.some(path => /^packages\/[^/]+\/types\//.test(path) || isApiPath(path))) {
    reasons.push('public-api')
  } else if (risks.some(row => row.area === 'public-contract')) reasons.push('public-contract')
  if (downstream.direct.length > 1) reasons.push('shared-dependency')
  if (risks.some(row => row.area === 'native')) reasons.push('native')
  const high = reasons.length > 0
  if (!high && production) reasons.push('production-change')
  const tested = new Set(current.filter(path => testFile.test(path)).map(owner))
  const untested = [...new Set(sources.map(owner).filter(name => name && !tested.has(name)))]
  if (sources.length && (!tested.size || untested.length)) reasons.push('no-test-change')
  if (evidence ? !evidence.complete : production && /^fix[( :!]/i.test(pr.title.trim())) reasons.push('missing-evidence')
  if (missing.length) reasons.push('incomplete-description')
  if (overlaps.length) reasons.push('related-pr')
  const noSelection = production && !tests.split && !tests.selected.length
  if (tests.requiredGaps.length || tests.split || noSelection) reasons.push('incomplete-test-plan')
  const checks = [...new Set<string>([...risks, ...validation.steps].map(row => row.check))]
  if (untested.length) checks.push('Review each listed package for a regression case and a neighboring control.')
  if (noSelection) checks.push('No tests selected. Add a regression test or document manual validation.')
  if (tests.split) checks.push('Split the test selection by package into groups of at most 50 paths.')
  return {
    advisory: true,
    number,
    risk: { level: high ? 'high' : reasons.length ? 'medium' : 'low', reasons },
    directConsumers: downstream.direct.length,
    missing,
    evidence,
    overlaps: overlaps.map(row => row.number),
    checks,
    untested,
    tests,
    reviewers: suggested
  }
}
