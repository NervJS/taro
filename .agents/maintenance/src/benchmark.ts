import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

import { replayCases } from './evaluation.ts'
import { contentId } from './instructions.ts'
import { testFile } from './test-files.ts'
import { weakTestChange } from './test-quality.ts'

export { testFile }

type ReplayCase = typeof replayCases[number]
type Patch = { patchId: string }
type Family = { family: string, split: 'development' | 'holdout' }
type CaseGroup = Patch & Family & {
  id: string
  domain: ReturnType<typeof domain>
  existing: string[]
  added: string[]
  origins: { id: string, revision: string, base: string }[]
}

const root = new URL('../../../', import.meta.url)
const clean = (value: string) => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 4096
const path = /^(packages|tests|crates)\/[\w./-]+\.(?:[cm]?[jt]sx?|rs)$/

// Keep the pilot families fixed. New families enter development until explicitly reserved.
const reserved = new Set(['windows-component', 'vite-filter', 'alipay-text', 'node-contains', 'calendar-time', 'video-context'])

function gitBytes (args: string[], input?: string) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: root,
    input,
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
}

function git (args: string[], input?: string) {
  return gitBytes(args, input).toString('utf8')
}

function missingObject (error: unknown) {
  if (!error || typeof error !== 'object' || !('status' in error) || error.status !== 128 || !('stderr' in error)) return false
  const stderr = error.stderr
  if (typeof stderr !== 'string' && !Buffer.isBuffer(stderr)) return false
  const message = stderr.toString()
  return /unknown revision|bad (?:object|tree object|revision)|invalid object name|not a valid object/i.test(message) ||
    /(?:unable to|could not|cannot|failed to) (?:read|fetch|parse) (?:[a-f0-9]{6,}|(?:blob|tree|object|commit)\b)|missing (?:blob|tree|commit)/i.test(message)
}

function isRecord (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validate (item: unknown): asserts item is ReplayCase {
  assert.ok(isRecord(item), 'Supply a case object')
  assert.ok(typeof item.id === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(item.id), 'Invalid case ID')
  assert.ok(typeof item.revision === 'string' && /^[0-9a-f]{10,64}$/.test(item.revision), 'Supply a local commit ID')
  assert.ok(item.issue === undefined || (typeof item.issue === 'number' && Number.isSafeInteger(item.issue) && item.issue > 0), 'Invalid issue')
  assert.ok(text(item.symptom) && Array.isArray(item.causes) && item.causes.length === 3 &&
    item.causes.every(text) && new Set(item.causes.map(clean)).size === 3, 'Supply a symptom and three distinct causes')
  assert.ok(typeof item.cause === 'number' && Number.isInteger(item.cause) && item.cause >= 1 && item.cause <= 3, 'Select the correct cause')
  for (const field of ['source', 'test'] as const) {
    const files = item[field]
    assert.ok(Array.isArray(files) && files.length && files.length <= 30 && files.length === new Set(files).size &&
      files.every(file => text(file) && path.test(file) && !file.split('/').includes('..') &&
        (field === 'test' || !/\/(?:__tests__|tests?)\//.test(file)) &&
        testFile.test(file) === (field === 'test')), 'Check source and test paths')
  }
}

function inspectFix (item: ReplayCase, identify: PatchReader) {
  const parents = git(['rev-list', '--parents', '-n', '1', item.revision + '^{commit}']).trim().split(' ')
  const [revision, base] = parents
  if (!base) return null
  assert.equal(parents.length, 2, 'Use a non-merge fix')
  const diff = git(['diff-tree', '--no-commit-id', '--no-renames', '--name-status', '--diff-filter=AM', '-r', '-z', base, revision]).split('\0')
  const changed = new Map<string, string>()
  for (let i = 0; i < diff.length - 1; i += 2) changed.set(diff[i + 1], diff[i])
  assert.ok([...item.source, ...item.test].every(file => changed.has(file)), 'Reference outside the fix')
  const patchId = identify(base, revision)
  const existing = item.test.filter(file => changed.get(file) === 'M')
  const added = item.test.filter(file => changed.get(file) === 'A')
  return { revision, base, patchId, existing, added }
}

type PatchReader = (base: string, revision: string, ignoreLockfile?: boolean) => string

// One index per replay. Keep existing Git IDs unless two different edits share
// one: --stable strips spaces even inside strings. Ignore hunk offsets on backports.
export function patchReader (): PatchReader {
  const first = new Map<string, string>()
  const reusable = new Map<string, string>()
  return (base, revision, ignoreLockfile = false) => {
    assert.ok([base, revision].every(value => /^[a-f0-9]{40,64}$/.test(value)))
    const key = base + ':' + revision
    const cached = reusable.get(key)
    if (cached) return cached
    const patch = git(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--diff-algorithm=myers',
      '--unified=3', '--src-prefix=a/', '--dst-prefix=b/', base, revision, '--', ...(ignoreLockfile ? [':(exclude)pnpm-lock.yaml'] : [])])
    const stable = git(['patch-id', '--stable'], patch).split(' ')[0]
    assert.match(stable, /^[a-f0-9]{40,64}$/)
    const edits = contentId(stable, (patch.match(/^[+-][^\n]*/gm) ?? []).join('\n'))
    if (!first.has(stable)) first.set(stable, edits)
    const id = first.get(stable) === edits ? stable : edits
    if (!ignoreLockfile && !/^diff --git a\/pnpm-lock\.yaml b\/pnpm-lock\.yaml$/m.test(patch)) reusable.set(key, id)
    return id
  }
}

type Label = { id: string, file: string, before: string, after: string, hit: boolean }

// Git reports byte lengths. Decode each blob only after slicing its complete frame.
function readBlobs (tests: Label[]) {
  const refs = new Set(tests.flatMap(test => [test.before, test.after]))
  const bytes = gitBytes(['cat-file', '--batch'], [...refs].join('\n') + '\n')
  const blobs = new Map<string, string>()
  let offset = 0
  for (const ref of refs) {
    const end = bytes.indexOf(10, offset)
    const header = /^[a-f0-9]{40,64} blob (\d+)$/.exec(bytes.toString('utf8', offset, end))
    assert.ok(end >= 0 && header, 'Expected a historical test blob')
    offset = end + 1 + Number(header[1])
    assert.equal(bytes[offset], 10, 'Truncated historical test blob')
    blobs.set(ref, bytes.toString('utf8', end + 1, offset))
    offset++
  }
  assert.equal(offset, bytes.length)
  return (ref: string) => blobs.get(ref)!
}

// Smaller batches preserve the per-process buffer limit without retaining all
// decoded files for a large replay. A single pair can still need two reads.
function inspectLabels (tests: Label[], inspect: (test: Label, before: string, after: string) => void) {
  if (!tests.length) return
  let read: (ref: string) => string
  try {
    read = readBlobs(tests)
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOBUFS') throw error
    if (tests.length > 1) {
      const middle = Math.floor(tests.length / 2)
      inspectLabels(tests.slice(0, middle), inspect)
      inspectLabels(tests.slice(middle), inspect)
      return
    }
    read = ref => git(['cat-file', 'blob', ref])
  }
  for (const test of tests) inspect(test, read(test.before), read(test.after))
}

type ScoredCase = { id: string, base: string, hits: string[], missed: string[] }

// Inspect historical labels only after ranking. Keep the first occurrence regardless of its score.
export function labelAudit (rows: ScoredCase[], revisions = new Map<string, string>(), identify = patchReader()) {
  const seen = new Map<string, string>()
  const tests: Label[] = []
  const duplicates = []
  const weak: { id: string, path: string, reason: string }[] = []
  let hits = 0
  let total = 0
  let weakHits = 0
  for (const row of rows) {
    const { id, base } = row
    const revision = revisions.get(id) ?? id
    const labels = [...row.hits, ...row.missed]
    if (!labels.length) continue
    assert.ok([base, revision].every(value => /^[a-f0-9]{40,64}$/.test(value)))
    const patch = identify(base, revision, true)
    const duplicateOf = seen.get(patch)
    if (duplicateOf) {
      duplicates.push({ id, duplicateOf })
      continue
    }
    seen.set(patch, id)
    hits += row.hits.length
    total += labels.length
    for (const file of labels) {
      assert.ok(path.test(file) && !file.split('/').includes('..') && testFile.test(file))
      const before = base + ':' + file
      const after = revision + ':' + file
      tests.push({ id, file, before, after, hit: row.hits.includes(file) })
    }
  }
  inspectLabels(tests, ({ id, file, hit }, before, after) => {
    const reason = weakTestChange(file, before, after)
    if (!reason) return
    weak.push({ id, path: file, reason })
    if (hit) weakHits++
  })
  const score = (hits: number, total: number) => ({ hits, total, recall: total ? hits / total : null })
  return { duplicates, weak, deduplicated: score(hits, total), adjusted: score(hits - weakHits, total - weak.length) }
}

// A second cohort independent of the curated fix IDs. Select cases by change
// shape alone, before inspecting any recommendation or test filename match.
function fixLog (missing: Map<string, string[]>, range: string, revision: string) {
  if (missing.has(revision)) return ''
  try {
    return git(['log', '--no-merges', '--min-parents=1', '--no-show-signature', '--no-renames',
      '--no-ext-diff', '--no-textconv', '--extended-regexp', '--regexp-ignore-case', '--grep=^fix([( :!]|$)',
      '--format=%x00%H %P %s', '--name-status', '-z', range, revision, '--'])
  } catch (error) {
    if (!missingObject(error)) throw error
    missing.set(revision, [])
    return ''
  }
}

export function recentCases (cases: Patch[], patches?: Set<string>, missing = new Map<string, string[]>(), identify = patchReader()) {
  return selectRecentCases(fixLog(missing, '-500', 'HEAD'), cases, identify, patches, missing)
}

// Frozen before scoring. Only revisions are pinned, never the expected tests.
// See operations.md for the sampling boundary and overlap checks.
const holdout = [
  'ac4e134e2c55f9d42c5cd2173eb72c7462767185',
  '98ee0109fcba30cee72c3c7cf83f0dcde68655c9',
  'fbf82aecd90e2160865c4d621baffbce6042bc69',
  '628c4ef00d8be484513b5b5a8a682c5f1f14210b',
  '51ebeb7d65dc29025666f9c1f716252a5c48ad52',
  '560554002183e799d91dbc6597fc31594b027746',
  '4958a6ceb7d5bc72261f4f44c0817381be8435ec',
  '34c1ba83ce75d167368ea5feac30c3bf8bfd1390'
]

// Separate validation pool after the original holdout entered development.
const validation = [
  'a09797229a7f9b4436b3374cd19a0902d60f0955',
  '647f6549621542e763e494283a2b917328a2835d',
  '0d59f7b8a48be4b09b0e601e3d380e68fd205041',
  '854d10dd4351ab1f8f49b943668090685a46984f',
  'ca528d66da3f592c8034d9938fc067b7a8da3c33',
  '63a5ce0d63391198fcb3d387038b6be1447a0582',
  '5fb0e668797615d841e718c2da8b6af1c346bdec',
  '39c00d6c10eb4d63c58e62cac90834b2ba331018',
  'aaba729072b4e18ecc09f1cafbed409e665d302f',
  '2d5363e3b5298d185f0592a88505c6beac3267b6',
  'f8f37478b93c36446e721526d494879034f3939c',
  '451009a90778e1497b6a9c8603b8cbc16a7152b7',
  '1e645c3de073e8670775998b203b8a4c63942dac',
  'c6004093e59c256efb8a30e4d45289871b45e19f',
  '0bb9761422339a600f083a4db11f4a6422039d23',
  '719fd6feb7e9edb475cb4d48a8d03ff04f6f20ac',
  'db46b7a80b375ccfcd406246b90ef4251b316acd',
  '24c6b9e4296e369f98c789426767c5c79aa7315d',
  '82f5ffa87fc2e575c5e45d9939459044248d05d4',
  '6bb9ccbc1c3fa56819aa0abe40b80284822132a7',
  'fbe94d569661a09ee1a2f07612e1eda2c58ece3b',
  '0f059b34b6f77c580e36070f43761d0ee620084d',
  '2aaa0307aa9a4f9430cdb915d2144ccf7b2a4a08',
  'c6dca0cf9ca777dca65283c2000207c6629c8afb',
  'c46bdad18eb6b3aa17037ffc8985ba7aaf6c64ec',
  '8432990773c0183d07f6ccd19c6316bdd334350f',
  '4681a1bdcfa51cfc6b45ff9a09f718a3a5bda3d1',
  'bd43b00facaf1c7b7b09794c2cbd5d87ce68a9fe',
  'da44886906fdbd4ee4a3e5cb5552f3abe6502bf9',
  '4dfb3a51fac4973de314d2e2357c5519975b6609'
]

export function holdoutCases (cases: Patch[], sample: unknown = 'holdout', missing = new Map<string, string[]>(), identify = patchReader()) {
  assert.ok(sample === 'holdout' || sample === 'validation')
  const patches = new Set(cases.map(row => row.patchId))
  const recent = recentCases(cases, patches, missing, identify)
  const sources = new Set([...replayCases, ...recent].flatMap(row => row.source))
  const original = frozenCases(holdout, patches, sources, missing, identify)
  if (sample === 'holdout') return original
  for (const row of original.rows) {
    for (const file of row.source) sources.add(file)
  }
  return frozenCases(validation, patches, sources, missing, identify)
}

function frozenCases (revisions: string[], patches: Set<string>, sources: Set<string>, missing: Map<string, string[]>, identify: PatchReader) {
  // A partial clone may still reveal the source paths of an unreadable patch.
  for (const files of missing.values()) {
    for (const file of files) sources.add(file)
  }
  const rows = []
  const unavailable = []
  const excluded = []
  for (const id of revisions) {
    const log = fixLog(missing, '--no-walk', id)
    const [row] = selectRecentCases(log, [], identify, patches, missing)
    if (!log || missing.has(id)) {
      if (!missing.has(id)) missing.set(id, [])
      unavailable.push(id)
      continue
    }
    if (!row || row.source.some(file => sources.has(file))) excluded.push(id)
    else rows.push(row)
  }
  return { rows, unavailable, excluded }
}

export function selectRecentCases (
  log: string, cases: Patch[], identify: PatchReader,
  seen = new Set(cases.map(row => row.patchId)), missing = new Map<string, string[]>()
) {
  const rows = []
  for (const block of log.split('\0\0')) {
    const [header, ...changes] = block.replace(/^\0/, '').split('\0')
    const match = /^([a-f0-9]{40,64}) ([a-f0-9]{40,64}) fix(?:[( :!]|$)/i.exec(header)
    if (!match || Math.floor(changes.length / 2) > 30) continue
    const [, revision, base] = match
    const source = []
    const existing: string[] = []
    const added: string[] = []
    for (let i = 0; i + 1 < changes.length; i += 2) {
      const file = changes[i + 1]
      const status = changes[i].trim()
      if (!path.test(file) || !['M', 'A'].includes(status)) continue
      if (testFile.test(file)) (status === 'M' ? existing : added).push(file)
      else if (status === 'M' && /^packages\/[^/]+\/src\//.test(file) &&
        !/\/(?:__tests__|tests?)\/|\.d\.ts$/.test(file)) source.push(file)
    }
    if (!source.length || !existing.length) continue
    let patchId
    try {
      patchId = identify(base, revision)
    } catch (error) {
      if (!missingObject(error)) throw error
      missing.set(revision, source)
      continue
    }
    if (seen.has(patchId)) continue
    seen.add(patchId)
    rows.push({ id: revision, base, source, existing, added })
    if (rows.length === 50) break
  }
  return rows
}

function domain (file: string) {
  if (/runner|webpack|vite|rspack/.test(file)) return 'compiler'
  return /\/api\/|taro-h5|taro-platform/.test(file) ? 'api' : 'runtime'
}

function origins (item: ReplayCase) {
  return [...item.source, ...(item.issue ? ['issue-' + item.issue] : [])]
}

// Group by patch before splitting. A backport retains its provenance but gets no extra vote.
export function caseCheck (input: { drafts?: unknown[] }, inspect = inspectFix, identify = patchReader()) {
  const { drafts = [], ...extra } = input
  assert.ok(typeof input === 'object' && !Array.isArray(input) && !Object.keys(extra).length, 'Supply drafts only')
  assert.ok(Array.isArray(drafts) && drafts.length <= 30, 'Supply up to 30 drafts')
  const groups = new Map<string, CaseGroup>()
  const ids = new Set<string>()
  const unavailable = []
  const families = new Map<string, Family>()
  for (const item of replayCases.filter(row => reserved.has(row.id))) {
    for (const key of origins(item)) families.set(key, { family: contentId('source-family', item.source[0]), split: 'holdout' })
  }
  const pool = [...replayCases, ...drafts].map((item: unknown) => {
    validate(item)
    return item
  })
  for (const item of pool) {
    assert.ok(!ids.has(item.id), 'Repeated case ID')
    ids.add(item.id)
    let fix
    try {
      fix = inspect(item, identify)
    } catch (error) {
      // Partial clones may lack trees or blobs needed to compute the patch.
      if (!missingObject(error)) throw error
    }
    if (!fix) {
      assert.ok(replayCases.includes(item), 'Draft revision or parent unavailable')
      unavailable.push(item.id)
      continue
    }
    const { revision, base, patchId, existing, added } = fix
    const origin = { id: item.id, revision, base }
    const duplicate = groups.get(patchId)
    const related = origins(item).map(key => families.get(key)).filter((row): row is Family => row !== undefined)
    const { family, split } = duplicate ?? related[0] ?? { family: contentId('source-family', item.source[0]), split: 'development' }
    assert.ok(related.every(row => row.family === family), 'Case bridges existing families, review before admission')
    for (const key of origins(item)) families.set(key, { family, split })
    if (duplicate) {
      duplicate.origins.push(origin)
      continue
    }
    groups.set(patchId, {
      id: item.id,
      patchId,
      family,
      split,
      domain: domain(item.source[0]),
      existing,
      added,
      origins: [origin]
    })
  }
  return { unavailable, cases: [...groups.values()] }
}

// Emit only coordinates and categories, including for material containing private text.
export function blindCheck ({ id, materials }: { id: string, materials: string[] }) {
  const item = replayCases.find(row => row.id === id)
  assert.ok(item && Array.isArray(materials) && materials.length && materials.every(value => typeof value === 'string'), 'Invalid blind materials')
  const cause = clean(item.causes[item.cause - 1])
  // Accept compound keys without separators as well as normalized field names.
  const key = String.raw`(?:(?:\b|_)(?:answer|cause|correctanswer|rootcause)|答案|正确选项)["']?`
  const incompleteKey = new RegExp(String.raw`${key}\s*[:=]?$`)
  const answerIndex = new RegExp(String.raw`${key}\s*[:=]\s*(["']?)${item.cause}(?!\d|\.\d)\1`)
  const words = cause.split(' ')
  const excerpts = words.length < 4 ? [cause] : words.slice(3).map((_, i) => words.slice(i, i + 4).join(' '))
  const findings: { index: number, line: number, kind: string }[] = []
  for (const [index, material] of materials.entries()) {
    let previous = ''
    let pending = ''
    for (const [line, raw] of material.split(/\r?\n/).entries()) {
      const value = clean(raw).replaceAll('\\', '/')
      const flag = (kind: string) => findings.push({ index, line: line + 1, kind })
      if (value.includes(item.revision.slice(0, 7))) flag('fix-revision')
      // Carry only an unfinished field across lines and report the line containing its value.
      const answer = (pending + ' ' + clean(raw.normalize('NFKC').replace(/([a-z0-9])([A-Z])/g, '$1_$2')).replace(/\*\*|__|`/g, '')).trim()
      if (answerIndex.test(answer)) flag('answer-index')
      pending = answer.match(incompleteKey)?.[0] ?? ''
      if ([...item.source, ...item.test].some(file => value.includes(clean(file)))) flag('answer-path')
      const window = (previous + ' ' + value).trim()
      if (excerpts.some(part => window.includes(part))) flag('answer-excerpt')
      previous = window.split(' ').slice(-Math.min(3, words.length - 1)).join(' ')
    }
  }
  return { clean: !findings.length, findings }
}
