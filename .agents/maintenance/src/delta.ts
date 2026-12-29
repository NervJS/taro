import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { posix } from 'node:path'

import { route } from './catalog.ts'
import { contentId, knownIds } from './instructions.ts'
import { contextReport } from './planning.ts'
import { sources, trackedSources } from './source.ts'

type Fingerprint = { file: string, id: string | null }
type Snapshot = { files: Fingerprint[], rules: string[], notes: string[] }
type DeltaInput = { files: string[], task?: string, previous?: Snapshot }

// Only pair unique, identical content. A file leaving the task can still exist on disk.
export function pathChanges (before: Fingerprint[], after: Fingerprint[], deletedPaths: Set<string>) {
  const current = new Map(after.map(item => [item.file, item.id]))
  const original = new Map(before.map(item => [item.file, item.id]))
  const gone = before.filter(item => item.id && !current.get(item.file) && deletedPaths.has(item.file))
  const fresh = after.filter(item => item.id && !original.get(item.file))
  const moves = []
  const deleted = []
  for (const { file: from, id } of gone) {
    const matches = fresh.filter(item => item.id === id)
    if (matches.length !== 1 || gone.filter(item => item.id === id).length !== 1) {
      deleted.push(from)
      continue
    }
    const to = matches[0].file
    const kind = posix.dirname(from) === posix.dirname(to) ? 'rename'
      : posix.basename(from) === posix.basename(to) ? 'move' : 'move-and-rename'
    moves.push({ from, to, kind })
  }
  return { moves, deleted }
}

function deletions (previous: Fingerprint[], tracked: Set<string>) {
  const output = execFileSync('git', ['ls-files', '--deleted', '-z'], {
    cwd: new URL('../../../', import.meta.url),
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }
  })
  const lost = previous.filter(item => item.id && !tracked.has(item.file)).map(item => item.file)
  return new Set([...lost, ...output.split('\0')])
}

// Only carry fingerprints for guidance still applicable to this task. A caller that
// loses the corresponding bodies must omit the previous snapshot.
export function delta ({ files, task, previous = { files: [], rules: [], notes: [] } }: DeltaInput) {
  assert.ok(Array.isArray(files) && files.length <= 50 && files.every(file => typeof file === 'string' && file.length <= 1024), 'Invalid files')
  assert.ok(Array.isArray(previous.files) && previous.files.length <= 50 &&
    previous.files.every(item => typeof item?.file === 'string' && (item.id === null || (typeof item.id === 'string' && /^[0-9a-f]{64}$/.test(item.id)))), 'Invalid snapshot')
  if (previous.files.length) route({ files: previous.files.map(item => item.file), detail: 'summary' })
  knownIds(previous.rules)
  knownIds(previous.notes)
  const unique = [...new Set(files)]
  const current = unique.length ? route({ task, files: unique, seen: previous.rules }) : undefined
  const steps = current?.steps ?? []
  const notes = unique.length
    ? contextReport({ task, files: unique, seen: [], limit: 7 }).selected
    : []
  const tracked = trackedSources()
  const contents = sources(unique.filter(file => tracked.has(file)), tracked, true)
  const old = new Map(previous.files.map(item => [item.file, item.id]))
  const snapshot: Snapshot = {
    files: unique.map(file => {
      const source = contents.get(file)
      return { file, id: source === undefined ? null : contentId('source', source) }
    }),
    rules: steps.map(step => step.id),
    notes: notes.map(note => note.id)
  }
  const added: string[] = []
  const changed: string[] = []
  const unverified = []
  for (const { file, id } of snapshot.files) {
    if (id === null) unverified.push(file)
    if (!old.has(file)) added.push(file)
    else if (old.get(file) !== id) changed.push(file)
    old.delete(file)
  }
  return {
    snapshot,
    ...pathChanges(previous.files, snapshot.files, old.size || unverified.length ? deletions(previous.files, tracked) : new Set()),
    added,
    changed,
    removed: [...old.keys()],
    unverified,
    unmatched: current?.unmatched ?? [],
    matched: steps.filter(step => step.reused).flatMap(step => {
      const paths = step.paths.filter(file => added.includes(file) || changed.includes(file))
      return paths.length ? [{ area: step.area, paths }] : []
    }),
    rules: steps.filter(step => !step.reused),
    notes: notes.filter(note => !previous.notes.includes(note.id))
  }
}
