import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'

import { parseGuide } from './instructions.ts'

const semver = createRequire(new URL('../../../packages/taro-cli/package.json', import.meta.url))('semver')
const prefix = 'package/skills/'
const limit = 64 * 1024

export function auditSkills (files) {
  const { name, version } = JSON.parse(files.get('package/package.json'))
  const { schema, skills } = JSON.parse(files.get(prefix + 'index.json'))
  assert.ok(name === '@tarojs/taro' && semver.valid(version) && schema === 1 && Array.isArray(skills) && skills.length)
  const expected = new Set([prefix + 'index.json'])
  for (const skill of skills) {
    const base = prefix + skill.name + '/'
    const entry = base + 'SKILL.md'
    assert.ok(/^taro-app-[a-z-]+$/.test(skill.name) && !expected.has(entry) &&
      typeof skill.taro === 'string' && skill.taro.trim() && semver.satisfies(version, skill.taro))
    const { metadata } = parseGuide(files.get(entry), entry)
    assert.ok(metadata.name === skill.name && metadata.description?.trim())
    expected.add(entry)
    assert.ok(Array.isArray(skill.references) && Object.values(skill.runners ?? {}).every(ref => skill.references.includes(ref)))
    for (const ref of skill.references) {
      const file = base + 'references/' + ref + '.md'
      assert.ok(/^[a-z-]+$/.test(ref) && !expected.has(file) && files.has(file))
      expected.add(file)
    }
  }
  let bytes = 0
  for (const [file, body] of files) {
    if (file === 'package/package.json') continue
    const size = Buffer.byteLength(body)
    assert.ok(expected.has(file) && body.trim() && size <= limit)
    bytes += size
    for (const [, ref] of body.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      if (/^https?:\/\//.test(ref)) continue
      assert.ok(!ref.startsWith('/') && expected.has(posix.join(posix.dirname(file), ref)), 'Broken resource link')
    }
  }
  return { name, version, skills: skills.length, resources: expected.size, bytes, maxResourceBytes: limit }
}

// Read a local pnpm pack tarball to stdout only. Never extract it or run lifecycle scripts.
export function auditArchive (archive) {
  assert.ok(archive.length <= 16 * 1024 * 1024)
  function tar (...args) {
    return execFileSync('tar', args, {
      input: archive,
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 512 * 1024,
      stdio: ['pipe', 'pipe', 'pipe']
    })
  }
  const names = tar('-tzf', '-').trimEnd().split('\n')
  assert.ok(names.every(name => name.startsWith('package/') && !name.split('/').includes('..') && !name.includes('\\')))
  const resources = names.filter(name => name === 'package/package.json' || name.startsWith(prefix))
  assert.ok(resources.length <= 100 && resources.length === new Set(resources).size)
  return auditSkills(new Map(resources.map(file => {
    assert.match(file, /^package\/[\w./-]+$/)
    return [file, tar('-xOzf', '-', file)]
  })))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    process.stdout.write(JSON.stringify(auditArchive(readFileSync(0))) + '\n')
  } catch {
    console.error('Invalid Taro skills archive')
    process.exitCode = 1
  }
}
