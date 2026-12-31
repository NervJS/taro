import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { rankTests } from '../src/history.ts'
import { migrationReport } from '../src/migration.ts'
import { contextReport, decisionNotes, releaseReport } from '../src/planning.ts'
import { qualityReport } from '../src/quality.ts'

const root = new URL('../../../', import.meta.url)
const examples = [...readFileSync(new URL('../docs/planning.md', import.meta.url), 'utf8')
  .matchAll(/```json\r?\n([\s\S]*?)```/g)].map(match => JSON.parse(match[1]))

function cli (mode: string, data: unknown) {
  const input = typeof data === 'string' ? data : JSON.stringify(data)
  return JSON.parse(execFileSync(process.execPath, ['.agents/maintenance/src/report.ts', mode, '-'],
    { cwd: root, encoding: 'utf8', input }))
}

test('keep all applicable instructions when trimming decision context', () => {
  const files = [
    'packages/taro-runner-utils/src/bundler/miniPlugin.ts',
    'packages/taro-cli/src/presets/commands/build.ts',
    'packages/taro-runtime/src/dom/event-target.ts',
    'packages/taro-framework-react/src/runtime/react-meta.ts',
    'crates/taro_init/src/creator.rs',
    'packages/shared/src/native-apis.ts',
    'README.md'
  ]
  const full = contextReport({ files, limit: 7 })
  assert.equal(full.selected.length, 7)
  const small = cli('context', { files, limit: 1 })
  assert.equal(small.selected[0].heading, 'Watch dependencies')
  assert.equal(small.deferred.length, 6)
  assert.deepEqual(small.instructions, full.instructions)
  assert.deepEqual(small.unmatched, ['README.md'])
  assert.throws(() => contextReport({ files, limit: 0 }))
  assert.throws(() => contextReport({ files: ['../outside'] }))
})

test('decision headings and bodies are stable across checkout line endings', () => {
  const lf = readFileSync(new URL('../docs/decisions.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const notes = decisionNotes(lf.replaceAll('\n', '\r\n'))
  assert.ok(notes.get('Watch dependencies'))
  assert.deepEqual(notes, decisionNotes(lf))
})

test('release risk distinguishes shared packages, concrete targets, tests and unmatched edits', () => {
  const files = [
    'packages/taro-runner-utils/src/index.ts', 'packages/taro-platform-weapp/src/apis.ts',
    'packages/taro/types/compile/compiler.d.ts', 'packages/taro-h5/__tests__/storage/batch.test.ts',
    'packages/taro-runtime/tests/class.spec.ts', 'packages/taro-rn/src/index.ts', 'unknown.config.js'
  ]
  const result: ReturnType<typeof releaseReport> = cli('release', files.join('\0') + '\0')
  assert.deepEqual(result.explicitTargets, ['rn', 'weapp'])
  assert.deepEqual(result.risks.map(item => item.area), ['public-contract', 'compiler', 'platform'])
  assert.deepEqual(result.inspect, ['unknown.config.js'])
  assert.ok(result.downstream.direct.includes('@tarojs/rspack-runner'))
  const docs = releaseReport({ files: ['.agents/maintenance/src/report.ts', 'packages/taro-runtime/README.md'] })
  assert.deepEqual(docs.risks, [])
  assert.equal(docs.downstream.total, 0)
})

test('check Node ranges and build options without exposing config values', () => {
  const migration: ReturnType<typeof migrationReport> = cli('migration', examples[0])
  assert.deepEqual(migration.findings.map(item => item.field), ['node', 'env', 'sharedRuntime'])
  const input = { node: '22.13.0', target: 'weapp', sharedRuntime: true, config: {} }
  for (const compiler of ['webpack5', { type: 'webpack5' }, undefined]) {
    assert.deepEqual(migrationReport({ ...input, config: { compiler } }).findings, [])
  }
  const fields = (data: object) => migrationReport({ ...input, ...data }).findings.map(item => item.field)
  assert.deepEqual(fields({ node: '22.12.0' }), ['node'])
  assert.deepEqual(fields({ node: '21.7.3' }), ['node'])
  assert.deepEqual(fields({ node: '20.19.0' }), [])
  assert.deepEqual(fields({ config: { compiler: 'webpack4' } }), ['compiler', 'sharedRuntime'])
  assert.deepEqual(fields({ config: { mini: { prerender: {} } } }), [])
  assert.deepEqual(fields({ config: { mini: { prerender: { pages: [] } } } }), ['mini.prerender'])
  assert.deepEqual(fields({ sharedRuntime: false, sharedRuntimeMode: 'split' }), ['sharedRuntimeMode'])
  assert.deepEqual(fields({ target: 'h5' }), ['sharedRuntime'])
  assert.deepEqual(fields({ plugin: true }), ['sharedRuntime'])
  const config = { env: { key: 'private-marker' }, compiler: { type: 'webpack5', runner: ' private-marker' } }
  const result = migrationReport({ ...input, config })
  assert.deepEqual(result.findings.map(item => item.field), ['env', 'compiler.runner'])
  assert.ok(!JSON.stringify(result).includes('private-marker'))
  assert.throws(() => migrationReport({ ...input, node: 'latest' }))
})

test('count reviews, targets, evidence and follow-up independently', () => {
  const result = cli('quality', examples[1])
  assert.equal(result.observed, 1)
  assert.equal(result.regressionRate, 0)
  assert.equal(result.reviews.falsePositiveRate, 0.5)
  assert.equal(result.evidence.missing, 2)
  assert.equal(result.followUp.length, 2)
  const fix = { pr: 1, targets: { h5: 'failed' }, evidence: {} }
  const report = qualityReport({ fixes: [fix] })
  assert.equal(report.regressionRate, null)
  assert.equal(report.reviews.falsePositiveRate, null)
  assert.equal(report.evidence.incomplete, 1)
  assert.deepEqual(report.followUp[0].unverified, ['h5'])
  assert.throws(() => qualityReport({ fixes: [fix, fix] }))
  const unrelated = { pr: 23, id: 'other', status: 'completed', outcomes: [] }
  assert.throws(() => qualityReport({ fixes: [fix], reviews: [unrelated] }), /outside supplied cohort/)
  assert.throws(() => qualityReport({ fixes: [{ ...fix, outcome: 'toString' }] }))
})

test('rank tracked tests by distinct fixes and ignore removed sources, snapshots and unknown revisions', () => {
  const patches = [
    'a\0\nsrc/a.ts\0tests/file name.spec.ts\0tests/b.test.jsx\0gone.spec.ts',
    'b\0\ntests/file name.spec.ts\0tests/b.test.jsx.snap',
    'c\0\ntests/b.test.jsx'
  ].join('\0\0')
  const paths = new Set(['tests/file name.spec.ts', 'src/a.ts', 'tests/b.test.jsx', 'tests/b.test.jsx.snap'])
  assert.deepEqual(rankTests(['a', 'b'], patches, paths), [
    { path: 'tests/file name.spec.ts', revisions: ['a', 'b'] },
    { path: 'tests/b.test.jsx', revisions: ['a'] }
  ])
})

test('CLI connects the reproduction, local diagnostic and budget modes without executing input', () => {
  const preview = cli('repro', { framework: 'react', target: 'weapp', compiler: 'rspack', symptom: 'watch' })
  assert.match(preview.edit, /marker-two/)
  assert.match(preview.command, /--watch$/)
  assert.equal(cli('diagnose', 'Error: Cannot find module "../dist/index.mini.js"').category, 'compiled-output')
  const doc = readFileSync(new URL('../docs/diagnose.md', import.meta.url), 'utf8')
  const data = JSON.parse(doc.split('```json\n')[1].split('```')[0])
  assert.equal(cli('budgets', data).result, 'possible regression')
})
