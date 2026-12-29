import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

import { replayCases } from './evaluation.ts'
import { annotateProps, consumerCalls, outputImports } from './test-consumers.ts'
import { annotateCalls, annotateExportChecks, dependencyEvidence, importPattern, independentFixes, templateTest } from './test-dependencies.ts'
import { entryCalls, installedCalls } from './test-entrypoints.ts'
import { testFile } from './test-files.ts'
import { appendHint, completeImports, directImports, exportedNames, jointTests, methodTest, owner, packageTests, rankRecommendations, retainCompanions } from './test-ranking.ts'
import { annotateFailures, apiTests, coldEvidence, pxTransformTest, setupImports, workspaceLinks } from './test-workspace.ts'

import type { Grep } from './test-files.ts'
import type { HistoricalTest, TestRecommendation } from './test-ranking.ts'

export type HistoryQuery = { files: string[], symbols?: string[], limit?: number }
type HistoryOptions = { recommend?: boolean, failurePaths?: string[] }
type Candidate = { revision: string, subject: string, match: 'symbol' | 'path' }
export type HistoryResult = {
  shallow: boolean
  candidates: Candidate[]
  tests: HistoricalTest[]
  replayIds: string[]
}
type CaseDraft = {
  id: string
  revision: string
  base: string
  issues: number[]
  source: string[]
  test: string[]
  symptom: null
  causes: string[]
  cause: null
}
type CaseGap = { revision: string, reason: 'no-source' | 'no-test' | 'broad-patch' }
export type CaseDraftsResult = Pick<HistoryResult, 'shallow' | 'replayIds'> & { drafts: CaseDraft[], gaps: CaseGap[] }

type EvidenceContext = {
  declarations: string
  affected: string[]
  current: Set<string>
  grep: Grep
  paths: Map<string, string[][]>
  evidence: Map<string, string>
}
type DependencyEvidence = ReturnType<typeof dependencyEvidence>

const root = new URL('../../../', import.meta.url)
function git (...args: string[]) {
  return execFileSync('git', ['--no-pager', '--literal-pathspecs', ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }
  }).trimEnd()
}

// Never accept revisions, pattern syntax or command options from the report.
export function historyReport (query: HistoryQuery): HistoryResult {
  return historyAt(query, 'HEAD')
}

export function historyAt (query: HistoryQuery, base: string, options: HistoryOptions & { recommend: true }): HistoryResult & { recommendations: TestRecommendation[] }
export function historyAt (query: HistoryQuery, base: string, options?: HistoryOptions): HistoryResult
export function historyAt ({ files, symbols = [], limit = 10 }: HistoryQuery, base: string, { recommend = false, failurePaths = [] }: HistoryOptions = {}) {
  assert.ok(base === 'HEAD' || /^[0-9a-f]{40,64}$/.test(base))
  // Rank the whole change together. Up to 20 failure frames can each add a source and a suite.
  assert.ok(Array.isArray(files) && files.length && files.length <= 50 && failurePaths.length <= 40,
    'Expected 1–50 relative file paths')
  if (failurePaths.length) files = [...new Set([...files, ...failurePaths])]
  assert.ok(files.every(path =>
    typeof path === 'string' && path.length < 1024 && !/[\\\p{Cc}]/u.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..')), 'Expected 1–50 relative file paths')
  assert.ok(Array.isArray(symbols) && symbols.length <= 10 &&
    symbols.every(name => typeof name === 'string' && /^[a-zA-Z_][a-zA-Z0-9_]{0,99}$/.test(name)), 'Expected simple identifiers')
  assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= 30, 'Invalid result limit')
  function fixes (pattern: string[] = []) {
    const log = git('log', '--no-merges', '--min-parents=1', '--no-ext-diff', '--no-textconv', '--no-renames',
      '--no-show-signature', '--format=%H%x00%s', '-n', String(limit * 3),
      '--extended-regexp', '--regexp-ignore-case', '--grep=^fix([( :!]|$)', ...pattern, base, '--', ...files)
    if (!log) return []
    return log.split('\n').map(line => {
      const [revision, subject] = line.split('\0')
      return { revision, subject: subject.replace(/\p{Cc}/gu, ' ').slice(0, 200) }
    }).filter(item => /^fix[( :!]|^fix$/i.test(item.subject)).slice(0, limit)
  }
  const matches = symbols.length ? fixes(['-G(^|[^[:alnum:]_])(' + symbols.join('|') + ')([^[:alnum:]_]|$)']) : []
  const seen = new Set(matches.map(item => item.revision))
  const candidates = [
    ...matches.map(item => ({ ...item, match: 'symbol' as const })),
    ...fixes().filter(item => !seen.has(item.revision)).map(item => ({ ...item, match: 'path' as const }))
  ]
  const selected = candidates.slice(0, limit)
  return {
    shallow: git('rev-parse', '--is-shallow-repository') === 'true',
    candidates: selected,
    ...relatedTests(selected, base, recommend ? files : null),
    replayIds: replayCases.filter(item => selected.some(fix => fix.revision.startsWith(item.revision))).map(item => item.id)
  }
}

// Inspect the whole patch after ranking path matches. Keep filenames as data.
function relatedTests (candidates: Candidate[], base: string, files: string[] | null) {
  if (!candidates.length && !files) return { tests: [] }
  const revisions = candidates.map(item => item.revision)
  const patches = revisions.length ? git('log', '--no-walk', '--no-show-signature', '--no-renames', '--diff-filter=AM',
    '--format=%x00%H', '--name-only', '-z', ...revisions, '--') : ''
  const current = new Set((base === 'HEAD' ? git('ls-files', '-z') : git('ls-tree', '-r', '--name-only', '-z', base)).split('\0'))
  const raw = rankTests(revisions, patches, current, Infinity)
  const tests = raw.slice(0, 10)
  if (!files) return { tests }
  const history = independentFixes(raw, patches, files)
  const local = packageTests(files, current)
  // Read only the index or the historical parent. Never inspect unstaged
  // working tree contents or run a checked-out test to collect signals.
  function rawGrep (paths: string[], ...patterns: string[]) {
    if (!paths.length) return ''
    try {
      return git('grep', '--no-textconv', '-I', '-z', ...patterns,
        base === 'HEAD' ? '--cached' : base, '--', ...paths)
    } catch (error) {
      if (error instanceof Error && 'status' in error && error.status === 1) return ''
      throw error
    }
  }
  // Cache only normalized import records, scoped to this single tree and query.
  const importCache = new Map<string, Map<string, string[]>>()
  function grep (paths: string[], ...patterns: string[]) {
    const lines = rawGrep(paths, ...patterns)
    return patterns.includes('^') ? lines : completeImports(lines, files => rawGrep(files, '-E', '-e', '^'), importCache)
  }
  const lines = grep(local, '-E', '-e', importPattern)
  const imports = directImports(lines, files)
  const symbols = new Map<string, Set<string>>()
  const sources = files.filter(file => current.has(file) && !testFile.test(file) && /\.[cm]?[jt]sx?$/.test(file))
  let declarations = ''
  if (local.length && sources.length) {
    declarations = grep(sources, '-E', '-e', '^export[[:space:]]')
    const names = exportedNames(declarations)
    for (const [prefix, identifiers] of names) {
      const matches = grep(local.filter(path => path.startsWith(prefix)), '-o', '-F', '-w',
        ...identifiers.flatMap(name => ['-e', name]))
      for (const entry of matches.split('\n')) {
        const [file, name] = entry.split('\0')
        if (!name) continue
        const path = file.replace(/^[a-f0-9]{40,64}:/, '')
        const references = symbols.get(path)
        if (references) references.add(name)
        else symbols.set(path, new Set([name]))
      }
    }
  }
  const affected = sources.filter(path => owner(path))
  function recentPatches (count: number) {
    return git('log', '-' + count, '--no-merges', '--min-parents=1', '--no-ext-diff', '--no-textconv', '--no-renames',
      '--no-show-signature', '--full-diff', '--diff-filter=AM', '--format=%x00%H %s', '--name-status', '-z', base, '--', ...affected)
  }
  const packages = new Set(affected.map(owner))
  let evidence = new Map<string, string>()
  if (packages.size > 1) {
    evidence = jointTests(recentPatches(10), new Set(affected), current, history, imports)
  } else if (local.length && affected.length === 1 && !history.length && !imports.size) {
    const declarations = grep(affected, '-E', '-e', '^[[:space:]]+public[[:space:]]')
    const match = methodTest(declarations, local.filter(path => owner(path) === owner(affected[0])), grep)
    if (match) evidence.set(match, 'method-calls')
  }
  const { paths, shared, titled, members, named, constructors, helperTests, optionTest } = dependencyEvidence(lines, affected, current, grep)
  for (const [group, reason] of [[members, 'index-member'], [titled, 'case-title'], [constructors, 'static-call']] as const) {
    for (const test of group) {
      if (!evidence.has(test)) evidence.set(test, reason)
    }
  }
  for (const [test, routes] of outputImports(lines, affected)) {
    if (!evidence.has(test)) evidence.set(test, 'compiled-import')
    paths.set(test, [...(paths.get(test) ?? []), ...routes])
  }
  addConsumers({ declarations, affected, local, current, grep, paths, evidence })
  const usage = callEvidence({ declarations, symbols, affected, lines, current, paths, evidence, grep })
  const links = workspaceLinks(affected, current, grep)
  const rank = () => rankRecommendations(files, local, imports, history, symbols, evidence, paths, links, usage)
  let recommendations = rank()
  if (!recommendations.length && affected.length === 1) {
    const path = templateTest(lines, affected[0])
    if (path) appendHint(recommendations, path, 'template-import')
  }
  const nameOnly = recommendations.length === 1 && recommendations[0].reasons.every(reason => reason === 'same-name')
  if ((!recommendations.length || nameOnly) && local.length) {
    const cold = coldEvidence(affected, local, grep, recommendations[0]?.path)
    if (cold.size) {
      evidence = cold
      recommendations = rank()
    }
  }
  const setups = setupImports(affected, local, grep, recommendations)
  if (setups.length) {
    for (const test of setups) evidence.set(test, 'setup-import')
    recommendations = rank()
  }
  for (const row of recommendations) {
    if (shared.has(row.path)) row.reasons.push('shared-binding')
    if (named.has(row.path)) row.reasons.push('dependency-name')
  }
  annotateCalls(recommendations, lines, grep)
  annotateExportChecks(recommendations, grep)
  for (const row of recommendations) {
    const client = usage.get(row.path)
    if (!client) continue
    if (!row.reasons.includes(client.reason)) row.reasons.push(client.reason)
    row.calls = [...(row.calls ?? []), ...client.calls]
  }
  annotateFailures(recommendations, grep)
  if (affected.some(file => /\.[jt]sx$/.test(file))) annotateProps(recommendations, grep)
  if (affected.length && local.length) {
    for (const path of apiTests(affected, local, grep, recommendations)) appendHint(recommendations, path, 'api-call')
  }
  if (packages.size === 1 && (recommendations.length <= 1 || recommendations.some(row => row.reasons.includes('entry-call')))) {
    retainCompanions(recentPatches(15), new Set(affected), current, recommendations)
  }
  appendFallbacks(recommendations, affected, current, grep, helperTests, optionTest)
  return { tests, recommendations }
}

function appendFallbacks (
  recommendations: TestRecommendation[], affected: string[], current: Set<string>, grep: EvidenceContext['grep'],
  helperTests: DependencyEvidence['helperTests'], optionTest: DependencyEvidence['optionTest']
) {
  if (recommendations.length > 3) return
  const direct = new Set(recommendations.flatMap(row => row.imports))
  for (const path of helperTests(direct)) appendHint(recommendations, path, 'shared-call')
  if (!recommendations.length) {
    const test = optionTest()
    if (test) appendHint(recommendations, test, 'option-case')
  }
  const plugin = pxTransformTest(affected, current, grep, recommendations.length)
  if (plugin) appendHint(recommendations, plugin, 'px-transform')
}

export function rankTests (revisions: string[], patches: string, current: Set<string>, limit = 10): HistoricalTest[] {
  const tests = new Map<string, string[]>()
  for (const block of patches.split('\0\0')) {
    const [revision, ...paths] = block.replace(/^\0/, '').split('\0')
    if (!revisions.includes(revision)) continue
    for (const raw of paths) {
      const path = raw.replace(/^\n/, '')
      if (!current.has(path) || !testFile.test(path)) continue
      const matches = tests.get(path)
      if (matches) matches.push(revision)
      else tests.set(path, [revision])
    }
  }
  return [...tests].map(([path, revisions]) => ({ path, revisions })).sort((a, b) =>
    b.revisions.length - a.revisions.length || a.path.localeCompare(b.path)).slice(0, limit)
}

// The operator reviews the proposed labels. Never derive a gold explanation from a subject.
export function caseDrafts (query: HistoryQuery): CaseDraftsResult {
  const { shallow, candidates, replayIds } = historyReport(query)
  const drafts: CaseDraft[] = []
  const gaps: CaseGap[] = []
  for (const { revision } of candidates) {
    if (replayCases.some(item => revision.startsWith(item.revision))) continue
    const paths = git('diff-tree', '--no-commit-id', '--name-only', '--no-renames', '--diff-filter=AM', '-r', '-z',
      revision + '^1', revision).split('\0').filter(file =>
      /^(packages|tests|crates)\/[\w./-]+\.(?:[cm]?[jt]sx?|rs)$/.test(file))
    const isTest = (file: string) => /\/(?:__tests__|tests?)\//.test(file) || testFile.test(file)
    const source = paths.filter(file => !isTest(file) && !file.endsWith('.d.ts'))
    const test = paths.filter(file => testFile.test(file))
    if (!source.length || !test.length || paths.length > 30) {
      gaps.push({ revision, reason: !source.length ? 'no-source' : !test.length ? 'no-test' : 'broad-patch' })
      continue
    }
    const message = git('show', '-s', '--no-show-signature', '--format=%B', revision)
    const issues = [...message.matchAll(/\b(?:fix(?:es|ed)?|clos(?:e|es|ed)|resolv(?:e|es|ed))\s+#(\d+)\b/gi)]
      .map(match => Number(match[1])).filter(Number.isSafeInteger)
    drafts.push({
      id: 'fix-' + revision.slice(0, 12),
      revision,
      base: git('rev-parse', '--verify', revision + '^1'),
      issues: [...new Set(issues)],
      source,
      test,
      symptom: null,
      causes: [],
      cause: null
    })
  }
  return { shallow, replayIds, drafts, gaps }
}

function callEvidence ({
  declarations, symbols, affected, lines, current, paths, evidence, grep
}: EvidenceContext & { symbols: Map<string, Set<string>>, lines: string }) {
  const usage: Map<string, { reason: string, calls: Set<string> }> = installedCalls(declarations, symbols, grep)
  if (lines && affected.length) {
    for (const [test, client] of entryCalls(lines, affected, current, grep)) {
      if (client.via.length && !paths.has(test)) paths.set(test, [client.via])
      if (!usage.has(test)) usage.set(test, client)
    }
  }
  for (const [test, { reason }] of usage) {
    if (!evidence.has(test)) evidence.set(test, reason)
  }
  return usage
}

function addConsumers ({
  declarations, affected, local, current, grep, paths, evidence
}: EvidenceContext & { local: string[] }) {
  const sharedClasses = declarations.split('\n').filter(line => /\0export class /.test(line))
    .map(line => line.split('\0')[0].replace(/^[a-f0-9]{40,64}:/, ''))
  const utilities = affected.filter(file => /\/utils\/index\.[cm]?[jt]sx?$/.test(file))
  const scan = affected.length === 1 ? affected : [...new Set([...sharedClasses, ...utilities])].slice(0, 4)
  for (const file of local.length ? scan : []) {
    if (affected.length > 1 && /\/index\.[cm]?[jt]sx?$/.test(file) && !utilities.includes(file)) continue
    for (const [test, { via, reason }] of consumerCalls(file, local, current, grep, affected.length > 1 ? affected : [])) {
      if (!evidence.has(test)) evidence.set(test, reason)
      paths.set(test, [via, ...(paths.get(test) ?? [])])
    }
  }
}
