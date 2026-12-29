import assert from 'node:assert/strict'

import { contentId } from './instructions.ts'

const label = (value: unknown) => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value)
const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

type Position = (number | 'key')[]
type Check = {
  id: string
  inputs: Record<string, string>
  requires?: string[]
  dependencies?: Record<string, string>
  attempt?: string
  passed: boolean
}
type CheckState = { id: string, valid: boolean, blocked: string[], changed: string[], stale: string[], binding: string | null }
type Verification = {
  patch: string
  assertion: string
  control: string
  editor: string
  verifier: string
  passed: boolean
  controlPassed: boolean
  previous?: string
}
type Task = { id: string, files: string[], outputs?: string[], entries?: string[] }
type Owner = { id: string, kind: string, parent?: string }

// Use numeric positions for arbitrary object keys so a sensitive key cannot escape.
export function privacy (input: unknown) {
  const findings: { field: Position, kind: string }[] = []
  const checks = {
    path: /(?:^|[\s"'(])(?:[a-z]:[\\/]|~?\/[\w.-]+\/|\\\\[\w.-]+\\)/i,
    credential: /(?:bearer\s+\S+|gh[pousr]_\w+|sk-[a-z0-9_-]{12,}|https?:\/\/[^\s/:]+:[^\s/]+@|github_pat_\w+|-----BEGIN .*PRIVATE KEY|(?:token|password|secret|api[_-]?key)["']?\s*[:=]\s*\S+)/i,
    personal: /[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b1[3-9]\d{9}\b/i
  }
  function visit (value: unknown, position: Position) {
    if (value && typeof value === 'object') {
      Object.entries(value).forEach(([key, child], i) => {
        const field = [...position, i]
        if (/^(password|token|secret|authorization|api[_-]?key|email|phone|username)$/i.test(key)) findings.push({ field, kind: 'sensitive-field' })
        if (!Array.isArray(value)) visit(key, [...field, 'key'])
        visit(child, field)
      })
    } else if (typeof value === 'string') {
      for (const [kind, pattern] of Object.entries(checks)) if (pattern.test(value)) findings.push({ field: position, kind })
    }
  }
  visit(input, [])
  return { clear: !findings.length, findings }
}

export function recovery ({ checks, current }: { checks: Check[], current: Record<string, string> }) {
  assert.ok(Array.isArray(checks) && current && typeof current === 'object')
  const states = new Map<string, CheckState>()
  for (const { id, inputs, requires = [], dependencies = {}, attempt, passed } of checks) {
    assert.ok(label(id) && !states.has(id) && Array.isArray(requires) && requires.every(key => states.has(key)))
    assert.ok(inputs && Object.keys(inputs).length && Object.values(inputs).every(digest) && typeof passed === 'boolean')
    assert.ok(dependencies && typeof dependencies === 'object' && !Array.isArray(dependencies) && Object.values(dependencies).every(digest))
    assert.ok(attempt === undefined || label(attempt))
    const blocked = requires.filter(key => !states.get(key)?.valid)
    const changed = Object.keys(inputs).filter(key => !Object.hasOwn(current, key) || current[key] !== inputs[key])
    const stale = requires.filter(key => !Object.hasOwn(dependencies, key) || dependencies[key] !== states.get(key)?.binding)
    const valid = passed && !blocked.length && !changed.length && !stale.length
    const binding = valid ? contentId('recovery-v1', JSON.stringify([
      id, attempt, Object.keys(inputs).sort().map(key => [key, inputs[key]]), requires.map(key => [key, dependencies[key]])
    ])) : null
    states.set(id, { id, valid, blocked, changed, stale, binding })
  }
  const rows = [...states.values()]
  return { rows, resume: rows.filter(row => !row.valid && !row.blocked.length).map(row => row.id) }
}

export function acceptance ({ patch, assertion, control, editor, verifier, passed, controlPassed, previous }: Verification) {
  assert.ok(digest(patch) && [assertion, control].every(value => typeof value === 'string' && value.trim()) &&
    label(editor) && label(verifier) && editor !== verifier, 'Require a patch, checks and independent actors')
  const binding = contentId('verification-v1', JSON.stringify([patch, assertion, control, editor, verifier]))
  return { binding, valid: passed === true && controlPassed === true && (previous === undefined || previous === binding) }
}

export function conflicts ({ tasks }: { tasks: Task[] }) {
  assert.ok(Array.isArray(tasks) && tasks.length <= 100)
  const owners = new Map<string, Owner[]>()
  const priority = new Map<string, number>()
  for (const { id, files, outputs = [], entries = [] } of tasks) {
    assert.ok(label(id) && !priority.has(id))
    priority.set(id, priority.size)
    for (const [kind, paths] of Object.entries({ files, outputs, entries })) {
      assert.ok(Array.isArray(paths))
      for (const file of paths) {
        assert.ok(typeof file === 'string' && file.trim() && !file.split(/[\\/]/).includes('..'))
        const key = file.replaceAll('\\', '/').normalize('NFC').toLowerCase().split('/').filter(part => part && part !== '.').join('/')
        assert.ok(key)
        const matches = owners.get(key) ?? []
        matches.push({ id, kind })
        owners.set(key, matches)
      }
    }
  }
  function rank (id: string) {
    const index = priority.get(id)
    assert.ok(index !== undefined)
    return index
  }
  return [...owners].flatMap(([file, exact]) => {
    const matches = [...exact]
    for (let i = file.indexOf('/'); i !== -1; i = file.indexOf('/', i + 1)) {
      const parent = file.slice(0, i)
      for (const owner of owners.get(parent) ?? []) matches.push({ ...owner, parent })
    }
    matches.sort((a, b) => rank(a.id) - rank(b.id))
    const order = [...new Set(matches.map(row => row.id))]
    return order.length > 1 ? [{ file, matches, order }] : []
  })
}
