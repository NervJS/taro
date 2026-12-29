// Explicit local execution only. Never run test files from a report or PR input.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { testSummary } from '../../../maintenance/src/results.ts'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const git = (...args) => execFileSync('git', ['--literal-pathspecs', ...args], {
  cwd: root, encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' }
}).trim()

function validate (file) {
  assert.match(file, /^packages\/[\w-]+\/(?:[\w.-]+\/)*[\w.-]+\.(?:spec|test)\.[cm]?[jt]sx?$/)
  assert.ok(!file.split('/').some(part => part.startsWith('.')))
  assert.equal(realpathSync(join(root, file)), join(root, file))
  assert.equal(git('ls-files', '--error-unmatch', '--', file), file)
  const pkg = file.split('/').slice(0, 2).join('/')
  const manifest = JSON.parse(readFileSync(join(root, pkg, 'package.json'), 'utf8'))
  assert.match(manifest.scripts?.test ?? '', /^vitest run(?: |$)/)
}

function run (file) {
  const pkg = file.split('/').slice(0, 2).join('/')
  const start = performance.now()
  const output = execFileSync(process.execPath, [
    'node_modules/vitest/vitest.mjs', 'run', '--root', pkg, join(root, file), '--reporter=json'
  ], { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
  const seconds = (performance.now() - start) / 1000
  return { seconds, data: JSON.parse(output) }
}

export function measure (files, execute = run) {
  assert.ok(files.length > 0 && files.length <= 10 && new Set(files).size === files.length)
  files.forEach(validate)
  const rows = files.map(file => ({ file, samples: [] }))
  // Rotate through files with one fresh process per file, including startup.
  for (let round = 0; round <= 3; round++) {
    for (const row of rows) {
      const { seconds, data } = execute(row.file)
      const summary = testSummary({ runner: 'vitest', data, exitCode: 0 })
      assert.ok(Number.isFinite(seconds) && seconds > 0)
      const [suite] = data.testResults
      assert.ok(summary.status === 'passed' && data.testResults.length === 1 && suite.status === 'passed' &&
        suite.name.replaceAll('\\', '/') === join(root, row.file).replaceAll('\\', '/'), 'Expected exactly the requested passing test file')
      if (!round) {
        row.warmup = seconds
        row.passed = summary.passed
        row.skipped = summary.skipped
      } else {
        assert.ok(row.passed === summary.passed && row.skipped === summary.skipped, 'Inconsistent test counts')
        row.samples.push(seconds)
      }
    }
  }
  for (const row of rows) {
    const [min, median, max] = [...row.samples].sort((a, b) => a - b)
    Object.assign(row, { min, median, max })
  }
  return { rows, durations: Object.fromEntries(rows.map(row => [row.file, row.median])) }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const environment = {
    revision: git('rev-parse', 'HEAD'),
    dirty: Boolean(git('status', '--porcelain')),
    lockfile: git('hash-object', 'pnpm-lock.yaml'),
    platform: process.platform,
    release: release(),
    arch: process.arch,
    cpu: cpus()[0]?.model,
    node: process.version,
    vitest: JSON.parse(readFileSync(join(root, 'node_modules/vitest/package.json'), 'utf8')).version
  }
  const result = measure(process.argv.slice(2))
  assert.equal(git('rev-parse', 'HEAD'), environment.revision, 'Revision changed during measurement')
  process.stdout.write(JSON.stringify({ environment, unit: 'seconds', ...result }, null, 2) + '\n')
}
