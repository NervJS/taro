import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { apiAudit, apiReport } from './api.ts'
import { artifacts } from './artifacts.ts'
import { automationAudit } from './automation-audit.ts'
import { blindCheck, caseCheck } from './benchmark.ts'
import { buildDiff, lifecycle, routes, watchAssets } from './build-checks.ts'
import { catalog, describe, discover, route } from './catalog.ts'
import { metrics, performanceReport, review } from './checks.ts'
import { compatibility } from './compatibility.ts'
import { contextReplay, guideBundle } from './context.ts'
import { apiKnowledge, selectTests } from './coverage.ts'
import { delta } from './delta.ts'
import { budgetReport, diagnose } from './diagnose.ts'
import { evaluate, questions } from './evaluation.ts'
import { brief, coach, qualityTrend } from './feedback.ts'
import { graphReport } from './graph.ts'
import { acceptance, conflicts, privacy, recovery } from './handoffs.ts'
import { caseDrafts, historyReport } from './history.ts'
import { downstreamPlan, instructionCoverage, validationPlan } from './instructions.ts'
import { evidenceReport, issueReport } from './intake.ts'
import { issuePlan } from './issue-plan.ts'
import { migrationReport } from './migration.ts'
import { findingsReport, monthly, phaseTimes, skillCosts } from './monthly.ts'
import { deviceEvidence, nativeTrace } from './native-trace.ts'
import { contextReport, releaseReport } from './planning.ts'
import { platformReport } from './platform.ts'
import { prPlan } from './pr-plan.ts'
import { preview } from './preview.ts'
import { qualityReport } from './quality.ts'
import { releaseDraft } from './release-draft.ts'
import { experiment, replay, replaySource } from './replay.ts'
import { reproReport } from './repro.ts'
import { testSummary } from './results.ts'
import { runnerMatrix, runnerReport } from './runners.ts'
import { safetyCases, safetyReport } from './safety.ts'
import { loadedArtifacts, recall, stability, testBudget } from './selection.ts'
import { failureContext, failures, symbols } from './source.ts'
import { testQuality } from './test-quality.ts'
import { triageMetrics } from './triage-metrics.ts'
import { triageReplay } from './triage-replay.ts'
import { compareReads, readTrace, trialPlan, trialReview } from './trials.ts'
import { triggerCases, triggerLanguages, triggers } from './triggers.ts'
import { workflow, workflowNames } from './workflows.ts'

const [mode, file, revision] = process.argv.slice(2)

// Both interfaces dispatch through this table. Guide paths are relative to this file.
const reports = {
  'automation-audit': ['none', 'docs/automation-audit.md', automationAudit],
  'release-draft': ['json', 'docs/release-draft.md', releaseDraft],
  'triage-replay': ['json', 'docs/triage-replay.md', triageReplay],
  'triage-metrics': ['json', 'docs/triage.md#feedback', triageMetrics],
  'pr-plan': ['json', 'docs/pr-plan.md', prPlan],
  'issue-plan': ['json', 'docs/triage.md#issue-plan', issuePlan],
  privacy: ['json', 'docs/operations.md#handoff-checks', privacy],
  recovery: ['json', 'docs/operations.md#handoff-checks', recovery],
  acceptance: ['json', 'docs/operations.md#handoff-checks', acceptance],
  conflicts: ['json', 'docs/operations.md#handoff-checks', conflicts],
  recall: ['json', 'docs/operations.md#test-selection', recall],
  'test-budget': ['json', 'docs/operations.md#test-selection', testBudget],
  stability: ['json', 'docs/operations.md#test-selection', stability],
  'loaded-artifacts': ['json', 'docs/operations.md#test-selection', loadedArtifacts],
  'native-trace': ['json', 'docs/operations.md#platform-evidence', nativeTrace],
  'device-evidence': ['json', 'docs/operations.md#platform-evidence', deviceEvidence],
  'build-diff': ['json', 'docs/operations.md#build-evidence', buildDiff],
  'watch-assets': ['json', 'docs/operations.md#build-evidence', watchAssets],
  routes: ['json', 'docs/operations.md#build-evidence', routes],
  lifecycle: ['json', 'docs/operations.md#build-evidence', lifecycle],
  findings: ['json', 'docs/operations.md#quality-and-cost', findingsReport],
  'skill-costs': ['json', 'docs/operations.md#quality-and-cost', skillCosts],
  'phase-times': ['json', 'docs/operations.md#quality-and-cost', phaseTimes],
  monthly: ['json', 'docs/operations.md#quality-and-cost', monthly],
  'failure-context': ['json', 'docs/adaptive.md#failure-windows', failureContext],
  'guide-bundle': ['json', 'docs/adaptive.md#shared-paragraphs', guideBundle],
  'trigger-languages': ['json', 'docs/adaptive.md#language-variants', triggerLanguages],
  'context-replay': ['json', 'docs/adaptive.md#read-costs', contextReplay],
  'case-check': ['json', 'docs/trials.md#case-admission', caseCheck],
  'blind-check': ['json', 'docs/trials.md#blind-materials', blindCheck],
  'read-trace': ['json', 'docs/trials.md#read-evidence', readTrace],
  'compare-reads': ['json', 'docs/trials.md#read-evidence', compareReads],
  'trial-plan': ['json', 'docs/trials.md#balanced-trials', trialPlan],
  'trial-review': ['json', 'docs/trials.md#acceptance', trialReview],
  'case-drafts': ['json', 'docs/improvement.md#case-drafts', caseDrafts],
  coach: ['json', 'docs/improvement.md#skill-feedback', coach],
  brief: ['json', 'docs/improvement.md#budgeted-brief', input => brief(input, responseSize('brief'))],
  'select-tests': ['json', 'docs/improvement.md#test-selection', selectTests],
  'api-knowledge': ['json', 'docs/improvement.md#api-knowledge', apiKnowledge],
  'runner-matrix': ['json', 'docs/improvement.md#runner-matrix', runnerMatrix],
  'quality-trend': ['json', 'docs/improvement.md#monthly-quality', qualityTrend],
  'trigger-cases': ['none', 'docs/experiments.md#skill-selection', triggerCases],
  triggers: ['json', 'docs/experiments.md#skill-selection', triggers],
  replay: ['json', 'docs/experiments.md#historical-replay', replay],
  'replay-source': ['json', 'docs/experiments.md#historical-replay', replaySource],
  experiment: ['json', 'docs/experiments.md#paired-runs', experiment],
  delta: ['json', 'docs/sessions.md#incremental-context', delta],
  symbols: ['json', 'docs/sessions.md#source-references', symbols],
  failures: ['json', 'docs/sessions.md#failure-locations', failures],
  discover: ['none', 'docs/progressive.md#discovery', () => discover(Object.keys(reports), workflowNames)],
  describe: ['json', 'docs/progressive.md#details', query => describe(query, reportIndex())],
  workflow: ['json', 'docs/progressive.md#workflows', query => workflow(query, catalog(reportIndex()))],
  'test-summary': ['json', 'docs/progressive.md#test-results', testSummary],
  catalog: ['none', '../README.md#discovery', () => catalog(reportIndex())],
  route: ['json', '../README.md#routing', route],
  plan: ['paths', 'README.md#plan', validationPlan],
  coverage: ['paths', 'README.md#coverage', instructionCoverage],
  api: ['json', 'docs/api.md', apiReport],
  'api-audit': ['none', 'docs/api.md#batch-audit', apiAudit],
  artifacts: ['none', 'README.md#artifacts', artifacts],
  budgets: ['json', 'docs/diagnose.md#build-budgets', budgetReport],
  cases: ['none', 'README.md#historical-cases', questions],
  context: ['json', 'docs/planning.md#context', input => contextReport(input, responseSize('context'))],
  diagnose: ['text', 'docs/diagnose.md#failure-triage', diagnose],
  graph: ['json', 'docs/graph.md', graphReport],
  migration: ['json', 'docs/planning.md#migration', migrationReport],
  platforms: ['none', 'docs/platform.md', platformReport],
  quality: ['json', 'docs/planning.md#contribution-quality', qualityReport],
  release: ['paths', 'docs/planning.md#release', files => releaseReport({ files })],
  repro: ['json', 'docs/repro.md#preview', reproReport],
  history: ['json', 'README.md#related-fixes', historyReport],
  runners: ['json', 'docs/runners.md', runnerReport],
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
  return Object.entries(reports).map(([name, [input, guide]]: [string, any]) => ({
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

function request (payload) {
  if (payload?.dryRun === true) return preview(payload, reports)
  const { version, report, input, revision, ...extra } = payload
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
    throw new Error('Usage: node .agents/maintenance/src/report.ts (' + Object.keys(reports).join('|') + ') [FILE [SHA]] or --json')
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
    if (mode === '--dry-run') {
      assert.equal(process.argv.length, 5)
      const [report, path] = process.argv.slice(3)
      const input = parse(readFileSync(path === '-' ? 0 : path, 'utf8'))
      const output = request({ version: 1, dryRun: true, report, input })
      process.stdout.write(JSON.stringify(output) + '\n')
    } else if (mode === '--json') {
      assert.equal(process.argv.length, 3)
      process.stdout.write(JSON.stringify(request(parse(readFileSync(0, 'utf8')))) + '\n')
    } else {
      const report = legacy(mode, file, revision)
      process.stdout.write((mode === 'compatibility' ? report : JSON.stringify(report, null, 2)) + '\n')
    }
  } catch (error) {
    // Parser and assertion errors can contain supplied data. Keep them out of the machine response.
    if (mode === '--json' || mode === '--dry-run') {
      process.stdout.write(JSON.stringify({ version: 1, ok: false, error: 'report-failed' }) + '\n')
    } else console.error(error.message)
    process.exitCode = 1
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main()
