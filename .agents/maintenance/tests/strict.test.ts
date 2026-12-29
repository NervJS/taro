import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadTypeScript } from '../src/workspace-deps.ts'

// These entry points still import modules outside the strict project. Check
// them against real dependencies, then move them to the config as each tree
// becomes clean under tsc.
const entryPoints = [
  'src/coverage.ts',
  'src/pr-plan.ts',
  'src/preview.ts',
  'src/report.ts',
  'src/run.ts',
  'src/selection.ts',
  'tests/catalog.test.ts',
  'tests/config.test.ts',
  'tests/diagnostics.test.ts',
  'tests/improvement.test.ts',
  'tests/planning.test.ts',
  'tests/pr-plan.test.ts',
  'tests/run.test.ts',
  'tests/selection.test.ts',
  'tests/test-ranking.test.ts'
]

test('maintenance modules and migration entries pass the same strict checks', () => {
  const ts = loadTypeScript()
  const root = fileURLToPath(new URL('../', import.meta.url))
  const strict = ts.getParsedCommandLineOfConfigFile(resolve(root, 'tsconfig.strict.json'), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: error => assert.fail(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
  })
  assert.ok(strict)
  assert.deepEqual(strict.errors, [])
  assert.equal(strict.options.noEmit, true)
  assert.equal(strict.options.strict, true)
  assert.equal(strict.options.strictNullChecks, true)
  assert.equal(strict.options.noImplicitAny, true)
  assert.notEqual(strict.options.strictFunctionTypes, false)
  assert.notEqual(strict.options.useUnknownInCatchVariables, false)
  const project = ts.createProgram(strict.fileNames, strict.options)
  const diagnostics = [...ts.getPreEmitDiagnostics(project)]

  const files = entryPoints.map(file => resolve(root, file))
  const program = ts.createProgram(files, strict.options)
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
