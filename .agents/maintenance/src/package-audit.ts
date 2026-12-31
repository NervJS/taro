import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'

import { parseGuide } from './instructions.ts'
import { loadSemver } from './workspace-deps.ts'

const prefix = 'package/skills/'
const limit = 64 * 1024

export function auditSkills (files: ReadonlyMap<string, string>) {
  function read (path: string) {
    const body = files.get(path)
    assert.ok(body !== undefined, 'Missing packaged file: ' + path)
    return body
  }
  const semver = loadSemver()
  const { name, version }: Record<string, unknown> = JSON.parse(read('package/package.json'))
  const { schema, skills }: Record<string, unknown> = JSON.parse(read(prefix + 'index.json'))
  assert.ok(name === '@tarojs/taro' && typeof version === 'string' && semver.valid(version) &&
    schema === 1 && Array.isArray(skills) && skills.length)
  const expected = new Set([prefix + 'index.json'])
  for (const skill of skills) {
    const { name, taro, references, runners }: Record<string, unknown> = skill
    assert.ok(typeof name === 'string' && /^taro-app-[a-z-]+$/.test(name))
    const base = prefix + name + '/'
    const entry = base + 'SKILL.md'
    assert.ok(!expected.has(entry) && typeof taro === 'string' && taro.trim() && semver.satisfies(version, taro))
    const { metadata } = parseGuide(read(entry), entry)
    assert.ok(metadata.name === name && metadata.description?.trim())
    expected.add(entry)
    assert.ok(Array.isArray(references) && Object.values(runners ?? {}).every(ref => references.includes(ref)))
    for (const ref of references) {
      assert.ok(typeof ref === 'string' && /^[a-z-]+$/.test(ref))
      const file = base + 'references/' + ref + '.md'
      assert.ok(!expected.has(file) && files.has(file))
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
export function auditArchive (archive: Buffer) {
  assert.ok(archive.length <= 16 * 1024 * 1024)
  function tar (...args: string[]) {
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
