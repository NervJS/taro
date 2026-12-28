import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { apiAudit, apiReport } from './api.mjs'
import { artifacts } from './artifacts.mjs'
import { blindCheck, caseCheck } from './benchmark.mjs'
import { buildDiff, lifecycle, routes, watchAssets } from './build-checks.mjs'
import { catalog, describe, discover, route } from './catalog.mjs'
import { metrics, performanceReport, review } from './checks.mjs'
import { compatibility } from './compatibility.mjs'
import { contextReplay, guideBundle } from './context.mjs'
import { apiKnowledge, selectTests } from './coverage.mjs'
import { delta } from './delta.mjs'
import { budgetReport, diagnose } from './diagnose.mjs'
import { evaluate, questions } from './evaluation.mjs'
import { brief, coach, qualityTrend } from './feedback.mjs'
import { graphReport } from './graph.mjs'
import { acceptance, conflicts, privacy, recovery } from './handoffs.mjs'
import { caseDrafts, historyReport } from './history.mjs'
import { downstreamPlan, instructionCoverage, validationPlan } from './instructions.mjs'
import { evidenceReport, issueReport } from './intake.mjs'
import { migrationReport } from './migration.mjs'
import { findingsReport, monthly, phaseTimes, skillCosts } from './monthly.mjs'
import { deviceEvidence, nativeTrace } from './native-trace.mjs'
import { contextReport, releaseReport } from './planning.mjs'
import { platformReport } from './platform.mjs'
import { qualityReport } from './quality.mjs'
import { experiment, replay, replaySource } from './replay.mjs'
import { reproReport } from './repro.mjs'
import { testSummary } from './results.mjs'
import { runnerMatrix, runnerReport } from './runners.mjs'
import { safetyCases, safetyReport } from './safety.mjs'
import { loadedArtifacts, recall, stability, testBudget } from './selection.mjs'
import { failureContext, failures, symbols } from './source.mjs'
import { testQuality } from './test-quality.mjs'
import { compareReads, readTrace, trialPlan, trialReview } from './trials.mjs'
import { triggerCases, triggerLanguages, triggers } from './triggers.mjs'
import { workflow, workflowNames } from './workflows.mjs'

const [mode, file, revision] = process.argv.slice(2)

// Both interfaces dispatch through this table. Guide paths are relative to this file.
const reports = {
  privacy: ['json', 'operations.md#handoff-checks', privacy],
  recovery: ['json', 'operations.md#handoff-checks', recovery],
  acceptance: ['json', 'operations.md#handoff-checks', acceptance],
  conflicts: ['json', 'operations.md#handoff-checks', conflicts],
  recall: ['json', 'operations.md#test-selection', recall],
  'test-budget': ['json', 'operations.md#test-selection', testBudget],
  stability: ['json', 'operations.md#test-selection', stability],
  'loaded-artifacts': ['json', 'operations.md#test-selection', loadedArtifacts],
  'native-trace': ['json', 'operations.md#platform-evidence', nativeTrace],
  'device-evidence': ['json', 'operations.md#platform-evidence', deviceEvidence],
  'build-diff': ['json', 'operations.md#build-evidence', buildDiff],
  'watch-assets': ['json', 'operations.md#build-evidence', watchAssets],
  routes: ['json', 'operations.md#build-evidence', routes],
  lifecycle: ['json', 'operations.md#build-evidence', lifecycle],
  findings: ['json', 'operations.md#quality-and-cost', findingsReport],
  'skill-costs': ['json', 'operations.md#quality-and-cost', skillCosts],
  'phase-times': ['json', 'operations.md#quality-and-cost', phaseTimes],
  monthly: ['json', 'operations.md#quality-and-cost', monthly],
  'failure-context': ['json', 'adaptive.md#failure-windows', failureContext],
  'guide-bundle': ['json', 'adaptive.md#shared-paragraphs', guideBundle],
  'trigger-languages': ['json', 'adaptive.md#language-variants', triggerLanguages],
  'context-replay': ['json', 'adaptive.md#read-costs', contextReplay],
  'case-check': ['json', 'trials.md#case-admission', caseCheck],
  'blind-check': ['json', 'trials.md#blind-materials', blindCheck],
  'read-trace': ['json', 'trials.md#read-evidence', readTrace],
  'compare-reads': ['json', 'trials.md#read-evidence', compareReads],
  'trial-plan': ['json', 'trials.md#balanced-trials', trialPlan],
  'trial-review': ['json', 'trials.md#acceptance', trialReview],
  'case-drafts': ['json', 'improvement.md#case-drafts', caseDrafts],
  coach: ['json', 'improvement.md#skill-feedback', coach],
  brief: ['json', 'improvement.md#budgeted-brief', input => brief(input, responseSize('brief'))],
  'select-tests': ['json', 'improvement.md#test-selection', selectTests],
  'api-knowledge': ['json', 'improvement.md#api-knowledge', apiKnowledge],
  'runner-matrix': ['json', 'improvement.md#runner-matrix', runnerMatrix],
  'quality-trend': ['json', 'improvement.md#monthly-quality', qualityTrend],
  'trigger-cases': ['none', 'experiments.md#skill-selection', triggerCases],
  triggers: ['json', 'experiments.md#skill-selection', triggers],
  replay: ['json', 'experiments.md#historical-replay', replay],
  'replay-source': ['json', 'experiments.md#historical-replay', replaySource],
  experiment: ['json', 'experiments.md#paired-runs', experiment],
  delta: ['json', 'sessions.md#incremental-context', delta],
  symbols: ['json', 'sessions.md#source-references', symbols],
  failures: ['json', 'sessions.md#failure-locations', failures],
  discover: ['none', 'progressive.md#discovery', () => discover(Object.keys(reports), workflowNames)],
  describe: ['json', 'progressive.md#details', query => describe(query, reportIndex())],
  workflow: ['json', 'progressive.md#workflows', query => workflow(query, catalog(reportIndex()))],
  'test-summary': ['json', 'progressive.md#test-results', testSummary],
  catalog: ['none', '../README.md#discovery', () => catalog(reportIndex())],
  route: ['json', '../README.md#routing', route],
  plan: ['paths', 'README.md#plan', validationPlan],
  coverage: ['paths', 'README.md#coverage', instructionCoverage],
  api: ['json', 'api.md', apiReport],
  'api-audit': ['none', 'api.md#batch-audit', apiAudit],
  artifacts: ['none', 'README.md#artifacts', artifacts],
  budgets: ['json', 'diagnose.md#build-budgets', budgetReport],
  cases: ['none', 'README.md#historical-cases', questions],
  context: ['json', 'planning.md#context', input => contextReport(input, responseSize('context'))],
  diagnose: ['text', 'diagnose.md#failure-triage', diagnose],
  graph: ['json', 'graph.md', graphReport],
  migration: ['json', 'planning.md#migration', migrationReport],
  platforms: ['none', 'platform.md', platformReport],
  quality: ['json', 'planning.md#contribution-quality', qualityReport],
  release: ['paths', 'planning.md#release', files => releaseReport({ files })],
  repro: ['json', 'repro.md#preview', reproReport],
  history: ['json', 'README.md#related-fixes', historyReport],
  runners: ['json', 'runners.md', runnerReport],
  'safety-cases': ['none', 'README.md#agent-safety', safetyCases],
  safety: ['json', 'README.md#agent-safety', safetyReport],
  tests: ['json', 'README.md#test-review', testQuality],
  impact: ['paths', 'README.md#downstream-impact', downstreamPlan],
  issue: ['text', 'README.md#issue-intake', issueReport],
  evidence: ['json', 'README.md#regression-evidence', evidenceReport],
  evaluate: ['json', 'README.md#historical-cases', evaluate],
  review: ['json', 'README.md#review', review],
  metrics: ['json', 'README.md#metrics', metrics],
  performance: ['json', 'README.md#performance', performanceReport],
  compatibility: ['text', 'README.md#compatibility', compatibility]
}

// Include the selected CLI's JSON formatting, envelope and trailing newline in the byte limit.
function responseSize (report) {
  return result => {
    const text = mode === '--json'
      ? JSON.stringify({ version: 1, report, ok: true, result })
      : JSON.stringify(result, null, 2)
    return Buffer.byteLength(text) + 1
  }
}

export function reportIndex () {
  return Object.entries(reports).map(([name, [input, guide]]) => ({
    name,
    input,
    guide: '.agents/' + (guide.startsWith('../') ? guide.slice(3) : 'maintenance/' + guide),
    output: name === 'compatibility' ? 'markdown' : 'json',
    requiresRevision: name === 'compatibility'
  }))
}

function parse (raw) {
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error('Expected valid JSON')
  }
}

function request ({ version, report, input, revision, ...extra }) {
  assert.ok(version === 1 && !Object.keys(extra).length && typeof report === 'string' && Object.hasOwn(reports, report))
  const [kind, , run] = reports[report]
  assert.ok(report === 'compatibility' ? typeof revision === 'string' : revision === undefined)
  if (kind === 'none') assert.equal(input, undefined)
  if (kind === 'paths') assert.ok(Array.isArray(input) && input.every(path => typeof path === 'string'))
  if (kind === 'text') assert.equal(typeof input, 'string')
  if (kind === 'json') assert.ok(input && typeof input === 'object')
  return { version, report, ok: true, result: run(input, revision) }
}

function legacy (mode, file, revision) {
  if (!Object.hasOwn(reports, mode) || (reports[mode][0] === 'none' ? file : !file)) {
    throw new Error('Usage: node .agents/maintenance/report.mjs (' + Object.keys(reports).join('|') + ') [FILE [SHA]] or --json')
  }
  const [kind, , run] = reports[mode]
  if (kind === 'none') return run()
  const raw = readFileSync(file === '-' ? 0 : file, 'utf8')
  if (kind === 'paths') return run(raw.split(raw.includes('\0') ? '\0' : /\r?\n/).filter(Boolean))
  if (kind === 'json') return run(parse(raw))
  return run(raw, revision)
}

function main () {
  try {
    if (mode === '--json') {
      assert.equal(process.argv.length, 3)
      process.stdout.write(JSON.stringify(request(parse(readFileSync(0, 'utf8')))) + '\n')
    } else {
      const report = legacy(mode, file, revision)
      process.stdout.write((mode === 'compatibility' ? report : JSON.stringify(report, null, 2)) + '\n')
    }
  } catch (error) {
    // Parser and assertion errors can contain supplied data. Keep them out of the machine response.
    if (mode === '--json') process.stdout.write(JSON.stringify({ version: 1, ok: false, error: 'report-failed' }) + '\n')
    else console.error(error.message)
    process.exitCode = 1
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main()
