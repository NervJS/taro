import { resolve } from 'node:path'

import * as ts from 'typescript'

it.each(['performance.types.ts', 'performance.h5.types.ts'])('compiles %s under strict null checking', filename => {
  const fixture = resolve(__dirname, filename)
  const program = ts.createProgram([fixture], {
    noEmit: true,
    strictNullChecks: true,
    skipLibCheck: true,
    esModuleInterop: true,
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    types: [],
  })
  const source = program.getSourceFile(fixture)!
  const diagnostics = [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source),
  ]
  expect(diagnostics.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))).toEqual([])
})
