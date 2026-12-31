import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadTypeScript } from '../src/workspace-deps.ts'

test('all maintenance sources, tests and skill scripts pass strict type checking', () => {
  const ts = loadTypeScript()
  const root = fileURLToPath(new URL('../', import.meta.url))
  const strict = ts.getParsedCommandLineOfConfigFile(resolve(root, 'tsconfig.json'), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: error => assert.fail(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
  })
  assert.ok(strict)
  assert.deepEqual(strict.errors, [])
  assert.equal(strict.options.noEmit, true)
  assert.equal(strict.options.strict, true)
  assert.equal(strict.options.strictNullChecks, true)
  assert.equal(strict.options.noImplicitAny, true)
  assert.equal(strict.options.verbatimModuleSyntax, true)
  assert.equal(strict.options.isolatedModules, true)
  assert.equal(strict.options.noImplicitOverride, true)
  assert.equal(strict.options.noFallthroughCasesInSwitch, true)
  assert.notEqual(strict.options.strictFunctionTypes, false)
  assert.notEqual(strict.options.useUnknownInCatchVariables, false)
  const included = new Set(strict.fileNames)
  for (const file of ts.sys.readDirectory(root, ['.ts'], undefined, ['src/**/*', 'tests/**/*', '../skills/*/scripts/*'])) {
    assert.ok(included.has(file), 'Missing from the strict project: ' + file)
  }

  const project = ts.createProgram(strict.fileNames, strict.options)
  const diagnostics = ts.getPreEmitDiagnostics(project)
  assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: name => name,
    getCurrentDirectory: ts.sys.getCurrentDirectory,
    getNewLine: () => ts.sys.newLine
  }))
})
