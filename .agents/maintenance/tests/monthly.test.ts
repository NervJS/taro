import assert from 'node:assert/strict'
import { test } from 'node:test'

import { findingsReport, monthly, phaseTimes, skillCosts } from '../src/monthly.ts'
import { auditSkills } from '../src/package-audit.ts'

const targets = { weapp: 'passed', h5: 'unknown' }
const input = {
  month: '2026-01',
  asOf: '2026-02-01',
  days: 30,
  revision: 'export-1',
  fixes: [
    { pr: 1, merged: '2026-01-01', targets, outcome: 'clear', source: 'human' },
    { pr: 2, merged: '2026-01-15', targets, outcome: 'clear' },
    { pr: 3, merged: '2026-01-02', targets, outcome: 'regression', regressedOn: '2026-02-01', source: 'assisted' }
  ],
  evaluations: [{ id: 'a', task: 'api', score: 0.9, pr: 3 }, { id: 'b', task: 'compiler', score: 1 }]
}

test('monthly export preserves explicit source, incomplete windows, denominators and score gaps', () => {
  const report = monthly(input)
  assert.equal(report.groups.unknown.total, 1)
  assert.equal(report.groups.human.regressions.rate, 0)
  assert.equal(report.groups.assisted.regressions.rate, 1)
  assert.deepEqual(report.pending, [2])
  assert.equal(report.quality.regressionRate, 0.5)
  assert.equal(report.verified.total, 6)
  const early = monthly({ ...input, days: 40 })
  assert.deepEqual(early.earlyRegressions, [3])
  assert.equal(early.quality.regressionRate, null)
  assert.equal(report.evaluations.unlinked.rate, 0.5)
  assert.equal(report.evaluations.tasks.api.highScoreRegressions[0].pr, 3)
  assert.throws(() => monthly({ ...input, asOf: '2026-02-30' }))
  assert.throws(() => monthly({ ...input, fixes: [...input.fixes, input.fixes[0]] }))
  assert.throws(() => monthly({ ...input, fixes: [{ ...input.fixes[2], regressedOn: undefined }] }))
  assert.throws(() => monthly({ ...input, fixes: [{ ...input.fixes[0], source: 'constructor' }] }))
})

test('only explicit duplicate links merge findings, with original paths, lines and all four reasons retained', () => {
  const findings = ['context', 'platform', 'guarded', 'unrelated'].map(reason =>
    ({ id: reason, reason, pr: 1, file: 'old.ts', line: 42, outcome: 'falsePositive' }))
  const copy = { id: 'copy', pr: 1, file: 'new.ts', line: 6, outcome: 'duplicate', duplicateOf: 'context' }
  const result = findingsReport({ findings: [copy, ...findings] })
  assert.equal(result.rows[0].duplicates[0].file, 'new.ts')
  assert.equal(result.rows[0].original.line, 42)
  assert.equal(result.falsePositives.total, 4)
  assert.deepEqual(Object.values(result.reasons), [1, 1, 1, 1])
  assert.throws(() => findingsReport({ findings: [copy] }))
  assert.throws(() => findingsReport({ findings: [{ ...findings[0], reason: 'toString' }] }))
})

test('read costs keep unknowns, use UTF8 and retain timing sample IDs without raw text', () => {
  const read = { kind: 'skill', source: 'test', text: '中' }
  const costs = skillCosts({ sessions: [{ id: 'a', skill: 'test', reads: [read, read] }, { id: 'b', skill: 'test', seconds: 0 }] })
  assert.deepEqual(costs[0], { id: 'a', skill: 'test', bytes: 6, repeats: 1, seconds: null })
  assert.equal(costs[1].bytes, null)
  const phases = phaseTimes({ log: 'a install 12\na build 2.5\na wait 3\nb build 1.5' })
  assert.equal(phases.build.mean, 2)
  assert.equal(phases.test.seconds, null)
  assert.equal(phases.wait.samples[0].sample, 'a')
  assert.throws(() => phaseTimes({ log: 'a build 1\na build 2' }))
  assert.throws(() => phaseTimes({ log: 'a __proto__ 1' }))
})

test('reject incompatible package ranges, missing references, broken links and oversized files', () => {
  const skill = { name: 'taro-app-test', taro: '4.x', references: ['test'] }
  const entry = 'package/skills/taro-app-test/SKILL.md'
  const files = new Map([
    ['package/package.json', JSON.stringify({ name: '@tarojs/taro', version: '4.3.0' })],
    ['package/skills/index.json', JSON.stringify({ schema: 1, skills: [skill] })],
    [entry, '---\nname: taro-app-test\ndescription: Test\n---\n[test](references/test.md)'],
    ['package/skills/taro-app-test/references/test.md', 'ok']
  ])
  assert.equal(auditSkills(files).resources, 3)
  for (const path of ['package/package.json', 'package/skills/index.json', entry]) {
    const incomplete = new Map(files)
    incomplete.delete(path)
    assert.throws(() => auditSkills(incomplete), /Missing packaged file/)
  }
  const invalid = { ...skill, references: [['test']] }
  assert.throws(() => auditSkills(new Map(files).set('package/skills/index.json', JSON.stringify({ schema: 1, skills: [invalid] }))))
  for (const suffix of ['[broken](missing.md)', 'x'.repeat(65536)]) {
    assert.throws(() => auditSkills(new Map(files).set(entry, files.get(entry) + suffix)))
  }
  assert.throws(() => auditSkills(new Map(files).set('package/skills/index.json', JSON.stringify({ schema: 1, skills: [{ ...skill, taro: '3.x' }] }))))
  files.delete('package/skills/taro-app-test/references/test.md')
  assert.throws(() => auditSkills(files))
})
