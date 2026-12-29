import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadTypeScript } from '../src/workspace-deps.ts'

// These entry points still import modules outside the strict project. Check
// them against real dependencies, then move them to the config as each tree
// becomes clean under tsc.
const entryPoints = [
  'src/context.ts',
  'src/coverage.ts',
  'src/feedback.ts',
  'src/pr-plan.ts',
  'src/preview.ts',
  'src/report.ts',
  'src/selection.ts',
  'tests/adaptive.test.ts',
  'tests/catalog.test.ts',
  'tests/config.test.ts',
  'tests/diagnostics.test.ts',
  'tests/improvement.test.ts',
  'tests/planning.test.ts',
  'tests/pr-plan.test.ts',
  'tests/selection.test.ts',
  'tests/test-ranking.test.ts'
]

test('maintenance modules pass strict checks and migration entries reject unchecked nulls and implicit any', () => {
  const ts = loadTypeScript()
  const root = fileURLToPath(new URL('../', import.meta.url))
  function config (name: string) {
    const parsed = ts.getParsedCommandLineOfConfigFile(resolve(root, name), {}, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: error => assert.fail(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
    })
    assert.ok(parsed)
    assert.deepEqual(parsed.errors, [])
    assert.equal(parsed.options.noEmit, true)
    return parsed
  }

  const strict = config('tsconfig.strict.json')
  assert.equal(strict.options.strict, true)
  assert.equal(strict.options.strictNullChecks, true)
  assert.equal(strict.options.noImplicitAny, true)
  const project = ts.createProgram(strict.fileNames, strict.options)
  const diagnostics = [...ts.getPreEmitDiagnostics(project)]

  // Apply the two migration checks on top of the normal project settings.
  const files = entryPoints.map(file => resolve(root, file))
  const program = ts.createProgram(files, {
    ...config('tsconfig.json').options,
    strictNullChecks: true,
    noImplicitAny: true
  })
  for (const path of files) {
    const file = program.getSourceFile(path)
    assert.ok(file, path)
    diagnostics.push(...ts.getPreEmitDiagnostics(program, file))
  }
  assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: name => name,
    getCurrentDirectory: ts.sys.getCurrentDirectory,
    getNewLine: () => ts.sys.newLine
  }))
})
