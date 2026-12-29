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
  'src/history.ts',
  'src/pr-plan.ts',
  'src/preview.ts',
  'src/report.ts',
  'src/selection.ts',
  'tests/pr-plan.test.ts',
  'tests/selection.test.ts'
]

test('maintenance modules reject unchecked nulls and implicit any', () => {
  const ts = loadTypeScript()
  const root = fileURLToPath(new URL('../', import.meta.url))
  const config = ts.getParsedCommandLineOfConfigFile(resolve(root, 'tsconfig.strict.json'), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: error => assert.fail(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
  })
  assert.ok(config)
  assert.deepEqual(config.errors, [])
  assert.equal(config.options.noEmit, true)
  assert.equal(config.options.strictNullChecks, true)
  assert.equal(config.options.noImplicitAny, true)

  const project = ts.createProgram(config.fileNames, config.options)
  const files = entryPoints.map(file => resolve(root, file))
  const program = ts.createProgram(files, config.options)
  const diagnostics = [...ts.getPreEmitDiagnostics(project)]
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
