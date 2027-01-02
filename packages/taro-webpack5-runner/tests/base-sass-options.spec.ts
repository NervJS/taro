import { getBaseSassOptions } from '@tarojs/runner-utils/bundler/utils'
import { describe, expect, it } from 'vitest'

describe('getBaseSassOptions', () => {
  const modernCompilerSass = {
    info: 'dart-sass\t1.86.2',
    compileStringAsync: () => Promise.resolve({ css: '' }),
    initAsyncCompiler: () => Promise.resolve({ compileStringAsync: () => Promise.resolve({ css: '' }), dispose: () => Promise.resolve() })
  }
  const modernOnlySass = {
    info: 'dart-sass\t1.50.0',
    compileStringAsync: () => Promise.resolve({ css: '' })
  }
  const legacyOnlySass = {
    info: 'dart-sass\t1.43.0',
    render: () => {}
  }

  it('activates modern-compiler API when implementation provides initAsyncCompiler', () => {
    const defaultScss = getBaseSassOptions(modernCompilerSass)
    expect(defaultScss.api).toBe('modern-compiler')
    expect(defaultScss.sassOptions.style).toBe('expanded')
    expect(defaultScss.sassOptions.outputStyle).toBeUndefined()
    expect(Array.isArray(defaultScss.sassOptions.importers)).toBe(true)
    expect(defaultScss.sassOptions.importers).toHaveLength(1)

    const defaultSass = getBaseSassOptions(modernCompilerSass, undefined, true)
    expect(defaultSass.api).toBe('modern-compiler')
    expect(defaultSass.sassOptions.syntax).toBe('indented')
    expect(defaultSass.sassOptions.indentedSyntax).toBeUndefined()
  })

  it('falls back to modern API when compileStringAsync exists but initAsyncCompiler is absent', () => {
    const res = getBaseSassOptions(modernOnlySass)
    expect(res.api).toBe('modern')
    expect(res.sassOptions.style).toBe('expanded')
    expect(res.sassOptions.importers).toHaveLength(1)
  })

  it('falls back to legacy API when implementation lacks compileStringAsync (e.g. sass@1.3.0-1.44.x or node-sass)', () => {
    const res = getBaseSassOptions(legacyOnlySass, undefined, true)
    expect(res.api).toBe('legacy')
    expect(res.sassOptions.outputStyle).toBe('expanded')
    expect(res.sassOptions.indentedSyntax).toBe(true)
    expect(typeof res.sassOptions.importer).toBe('function')
    expect(res.sassOptions.importers).toBeUndefined()

    const overriddenImpl = getBaseSassOptions(modernCompilerSass, {
      implementation: legacyOnlySass
    })
    expect(overriddenImpl.api).toBe('legacy')
    expect(overriddenImpl.implementation).toBe(legacyOnlySass)
  })

  it('normalizes outputStyle and indentedSyntax (both true and false) in modern mode', () => {
    const customImporter = { canonicalize: () => null, load: () => null }
    const normalizedTrue = getBaseSassOptions(modernCompilerSass, {
      sassOptions: {
        outputStyle: 'compressed',
        indentedSyntax: true,
        importers: [customImporter]
      }
    })
    expect(normalizedTrue.api).toBe('modern-compiler')
    expect(normalizedTrue.sassOptions.style).toBe('compressed')
    expect(normalizedTrue.sassOptions.outputStyle).toBeUndefined()
    expect(normalizedTrue.sassOptions.syntax).toBe('indented')
    expect(normalizedTrue.sassOptions.indentedSyntax).toBeUndefined()
    expect(normalizedTrue.sassOptions.importers).toHaveLength(2)
    expect(normalizedTrue.sassOptions.importers[0]).toBe(customImporter)

    const normalizedFalse = getBaseSassOptions(modernCompilerSass, {
      sassOptions: {
        indentedSyntax: false
      }
    }, true)
    expect(normalizedFalse.api).toBe('modern-compiler')
    expect(normalizedFalse.sassOptions.syntax).toBe('scss')
    expect(normalizedFalse.sassOptions.indentedSyntax).toBeUndefined()

    const normalizedUndefined = getBaseSassOptions(modernCompilerSass, {
      sassOptions: {
        indentedSyntax: undefined
      }
    }, true)
    expect(normalizedUndefined.api).toBe('modern-compiler')
    expect(normalizedUndefined.sassOptions.syntax).toBe('indented')
    expect(normalizedUndefined.sassOptions.indentedSyntax).toBeUndefined()
  })

  it('falls back to legacy API for importer, includePaths, functions, fiber, or explicit api: "legacy"', () => {
    const legacyImporter = () => null
    const withImporter = getBaseSassOptions(modernCompilerSass, {
      sassOptions: { importer: legacyImporter }
    })
    expect(withImporter.api).toBe('legacy')
    expect(withImporter.sassOptions.outputStyle).toBe('expanded')
    expect(withImporter.sassOptions.silenceDeprecations).toEqual(['legacy-js-api'])
    expect(withImporter.sassOptions.importer).toBe(legacyImporter)
    expect(withImporter.sassOptions.importers).toBeUndefined()

    const withIncludePaths = getBaseSassOptions(modernCompilerSass, {
      sassOptions: { includePaths: ['/tmp/styles'] }
    }, true)
    expect(withIncludePaths.api).toBe('legacy')
    expect(withIncludePaths.sassOptions.indentedSyntax).toBe(true)

    const withFunctions = getBaseSassOptions(modernCompilerSass, {
      sassOptions: { functions: { 'pow($base, $exp)': () => {} } }
    })
    expect(withFunctions.api).toBe('legacy')
    expect(typeof withFunctions.sassOptions.importer).toBe('function')

    const withFiber = getBaseSassOptions(modernCompilerSass, {
      sassOptions: { fiber: {} }
    })
    expect(withFiber.api).toBe('legacy')

    const explicitModernWithFunctions = getBaseSassOptions(modernCompilerSass, {
      api: 'modern',
      sassOptions: { functions: { 'pow($base, $exp)': () => {} } }
    })
    expect(explicitModernWithFunctions.api).toBe('modern')
    expect(Array.isArray(explicitModernWithFunctions.sassOptions.importers)).toBe(true)

    const explicitLegacy = getBaseSassOptions(modernCompilerSass, { api: 'legacy' })
    expect(explicitLegacy.api).toBe('legacy')
    expect(typeof explicitLegacy.sassOptions.importer).toBe('function')
  })

  it('conservatively falls back to legacy for function-form sassOptions unless modern api is explicitly set', () => {
    const implicitLegacyFnOpts = getBaseSassOptions(modernCompilerSass, {
      sassOptions: (loaderContext: any) => ({
        includePaths: [loaderContext.rootContext]
      })
    }, true)
    expect(implicitLegacyFnOpts.api).toBe('legacy')
    expect(typeof implicitLegacyFnOpts.sassOptions).toBe('function')

    const implicitLegacyResult = implicitLegacyFnOpts.sassOptions({ rootContext: '/project' })
    expect(implicitLegacyResult.outputStyle).toBe('expanded')
    expect(implicitLegacyResult.indentedSyntax).toBe(true)
    expect(implicitLegacyResult.silenceDeprecations).toEqual(['legacy-js-api'])
    expect(typeof implicitLegacyResult.importer).toBe('function')
    expect(implicitLegacyResult.includePaths).toEqual(['/project'])

    const customImporter = { canonicalize: () => null, load: () => null }
    const explicitModernCompilerFnOpts = getBaseSassOptions(modernCompilerSass, {
      api: 'modern-compiler',
      sassOptions: (loaderContext: any) => ({
        outputStyle: loaderContext.mode === 'production' ? 'compressed' : 'expanded',
        indentedSyntax: false,
        importers: [customImporter]
      })
    }, true)
    expect(explicitModernCompilerFnOpts.api).toBe('modern-compiler')
    expect(typeof explicitModernCompilerFnOpts.sassOptions).toBe('function')

    const modernResult = explicitModernCompilerFnOpts.sassOptions({ mode: 'production' })
    expect(modernResult.style).toBe('compressed')
    expect(modernResult.outputStyle).toBeUndefined()
    expect(modernResult.syntax).toBe('scss')
    expect(modernResult.indentedSyntax).toBeUndefined()
    expect(modernResult.importers).toHaveLength(2)
    expect(modernResult.importers[0]).toBe(customImporter)

    const explicitModernFnOpts = getBaseSassOptions(modernCompilerSass, {
      api: 'modern',
      sassOptions: () => ({ outputStyle: 'compressed' })
    })
    expect(explicitModernFnOpts.api).toBe('modern')
    expect(typeof explicitModernFnOpts.sassOptions).toBe('function')
    expect(explicitModernFnOpts.sassOptions({}).style).toBe('compressed')
  })

  it('legacy static asset importer calls done(null) instead of hanging when a .wxss file does not exist', async () => {
    const legacyOpts = getBaseSassOptions(legacyOnlySass)
    const importer = legacyOpts.sassOptions.importer
    expect(typeof importer).toBe('function')

    const result = await new Promise((resolve) => {
      importer('./non-existent-file.wxss', __filename, (res: any) => {
        resolve(res)
      })
    })
    expect(result).toBeNull()
  })
})
