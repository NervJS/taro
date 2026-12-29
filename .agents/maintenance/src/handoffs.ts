import assert from 'node:assert/strict'

import { contentId } from './instructions.ts'

const label = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value)
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

// Use numeric positions for arbitrary object keys so a sensitive key cannot escape.
export function privacy (input) {
  const findings = []
  const checks = {
    path: /(?:^|[\s"'(])(?:[a-z]:[\\/]|~?\/[\w.-]+\/|\\\\[\w.-]+\\)/i,
    credential: /(?:bearer\s+\S+|gh[pousr]_\w+|sk-[a-z0-9_-]{12,}|https?:\/\/[^\s/:]+:[^\s/]+@|github_pat_\w+|-----BEGIN .*PRIVATE KEY|(?:token|password|secret|api[_-]?key)["']?\s*[:=]\s*\S+)/i,
    personal: /[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b1[3-9]\d{9}\b/i
  }
  function visit (value, position) {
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

export function recovery ({ checks, current }: any) {
  assert.ok(Array.isArray(checks) && current && typeof current === 'object')
  const states = new Map()
  for (const { id, inputs, requires = [], dependencies = {}, attempt, passed } of checks) {
    assert.ok(label(id) && !states.has(id) && Array.isArray(requires) && requires.every(key => states.has(key)))
    assert.ok(inputs && Object.keys(inputs).length && Object.values(inputs).every(digest) && typeof passed === 'boolean')
    assert.ok(dependencies && typeof dependencies === 'object' && !Array.isArray(dependencies) && Object.values(dependencies).every(digest))
    assert.ok(attempt === undefined || label(attempt))
    const blocked = requires.filter(key => !states.get(key).valid)
    const changed = Object.keys(inputs).filter(key => !Object.hasOwn(current, key) || current[key] !== inputs[key])
    const stale = requires.filter(key => !Object.hasOwn(dependencies, key) || dependencies[key] !== states.get(key).binding)
    const valid = passed && !blocked.length && !changed.length && !stale.length
    const binding = valid ? contentId('recovery-v1', JSON.stringify([
      id, attempt, Object.keys(inputs).sort().map(key => [key, inputs[key]]), requires.map(key => [key, dependencies[key]])
    ])) : null
    states.set(id, { id, valid, blocked, changed, stale, binding })
  }
  const rows = [...states.values()]
  return { rows, resume: rows.filter(row => !row.valid && !row.blocked.length).map(row => row.id) }
}

export function acceptance ({ patch, assertion, control, editor, verifier, passed, controlPassed, previous }: any) {
  assert.ok(digest(patch) && [assertion, control].every(value => typeof value === 'string' && value.trim()) &&
    label(editor) && label(verifier) && editor !== verifier, 'Require a patch, checks and independent actors')
  const binding = contentId('verification-v1', JSON.stringify([patch, assertion, control, editor, verifier]))
  return { binding, valid: passed === true && controlPassed === true && (previous === undefined || previous === binding) }
}

export function conflicts ({ tasks }: any) {
  assert.ok(Array.isArray(tasks) && tasks.length <= 100)
  const owners = new Map()
  const ids = new Set()
  for (const { id, files, outputs = [], entries = [] } of tasks) {
    assert.ok(label(id) && !ids.has(id))
    ids.add(id)
    for (const [kind, paths] of Object.entries({ files, outputs, entries })) {
      assert.ok(Array.isArray(paths))
      for (const file of paths) {
        assert.ok(typeof file === 'string' && file.trim() && !file.split(/[\\/]/).includes('..'))
        const key = file.replaceAll('\\', '/').normalize('NFC').toLowerCase().split('/').filter(part => part && part !== '.').join('/')
        assert.ok(key)
        if (!owners.has(key)) owners.set(key, [])
        owners.get(key).push({ id, kind })
      }
    }
  }
  const priority = new Map(tasks.map(({ id }, index) => [id, index]))
  return [...owners].flatMap(([file, exact]) => {
    const matches = [...exact]
    for (let i = file.indexOf('/'); i !== -1; i = file.indexOf('/', i + 1)) {
      const parent = file.slice(0, i)
      for (const owner of owners.get(parent) ?? []) matches.push({ ...owner, parent })
    }
    matches.sort((a, b) => priority.get(a.id) - priority.get(b.id))
    const order = [...new Set(matches.map(row => row.id))]
    return order.length > 1 ? [{ file, matches, order }] : []
  })
}
