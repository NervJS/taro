import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'

import { fs } from '@tarojs/helper'
import { getMiniDefineConstants } from '@tarojs/runner-utils/bundler/utils'
import { transformSync } from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildSharedRuntime } from '../src/shared-runtime/build-shared-runtime'
import { SHARED_ASYNC_ROOT, SHARED_SYNC_CORE_NAME } from '../src/shared-runtime/constants'

const compile = vi.hoisted(() => vi.fn())
vi.mock('webpack', () => ({
  default: Object.assign(compile, {
    DefinePlugin: class {},
    NormalModuleReplacementPlugin: class {},
    optimize: { LimitChunkCountPlugin: class {} },
  }),
}))

const tempDirs: string[] = []
afterEach(() => {
  tempDirs.forEach(dir => fs.removeSync(dir))
  tempDirs.length = 0
  compile.mockReset()
})

describe('runtime manifest package version provenance', () => {
  it('labels project-root versions and does not present resolver aliases as bundled versions', async () => {
    const appPath = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-manifest-test-'))
    tempDirs.push(appPath)
    const outputDir = path.join(appPath, 'dist')
    const writeVersion = (pkg: string, version: string) => {
      fs.outputJSONSync(path.join(appPath, 'node_modules', pkg, 'package.json'), { version })
    }
    writeVersion('react', '18.0.0')
    writeVersion('@scope/async-extra', '1.2.3')
    writeVersion('@scope/sync-extra', '2.3.4')
    const aliasPath = path.join(appPath, 'aliased-react')
    fs.outputJSONSync(path.join(aliasPath, 'package.json'), { version: '19.0.0' })
    fs.writeFileSync(path.join(aliasPath, 'index.js'), 'module.exports = {}')

    // Stub compilation only: run the real build orchestration and manifest writer.
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      callback(null, { hasErrors: () => false })
    })
    await buildSharedRuntime({
      appPath,
      outputDir,
      config: {
        sharedRuntimeExtraPackages: ['@scope/async-extra/runtime'],
        sharedRuntimeSyncExtraPackages: ['@scope/sync-extra/runtime'],
        sharedRuntimeWebpackChain (chain: any) {
          chain.resolve.alias.set('react', aliasPath)
        },
      },
    } as any)

    const manifest = fs.readJSONSync(path.join(outputDir, SHARED_ASYNC_ROOT, 'runtime-manifest.json'))
    expect(manifest.packageVersionSource).toBe('project-root-node-modules')
    expect(manifest.reactFamilyVersions).toEqual({ react: '18.0.0' })
    expect(manifest.extraPackageVersions).toEqual({ '@scope/async-extra': '1.2.3' })
    expect(manifest.syncExtraPackageVersions).toEqual({ '@scope/sync-extra': '2.3.4' })
    expect(compile.mock.calls[0][0].every(config => config.resolve.alias.react === aliasPath)).toBe(true)
  })
})

describe('shared runtime reserved output protection', () => {
  it.each(['subPackages', 'subpackages'])('rejects an existing business root in %s before any output is written', async (key) => {
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-root-conflict-'))
    tempDirs.push(outputDir)
    const appConfig = { pages: [], [key]: [{ root: SHARED_ASYNC_ROOT, pages: ['index'] }] }
    const files = {
      'app.json': JSON.stringify(appConfig),
      [`${SHARED_ASYNC_ROOT}/index.js`]: 'Page({})',
      [`${SHARED_ASYNC_ROOT}/index.json`]: '{"navigationBarTitleText":"business"}',
      [`${SHARED_ASYNC_ROOT}/index.wxml`]: '<view>business</view>',
    }
    for (const [file, content] of Object.entries(files)) fs.outputFileSync(path.join(outputDir, file), content)
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      callback(null, { hasErrors: () => false })
    })
    await expect(buildSharedRuntime({ appPath: outputDir, outputDir, config: {} } as any)).rejects.toThrow(SHARED_ASYNC_ROOT)
    expect(compile).not.toHaveBeenCalled()
    for (const [file, content] of Object.entries(files)) expect(fs.readFileSync(path.join(outputDir, file), 'utf8')).toBe(content)
  })

  it('allows repeated builds of its own generated subpackage but rejects a conflicting source declaration', async () => {
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-root-repeat-'))
    tempDirs.push(outputDir)
    fs.writeJSONSync(path.join(outputDir, 'app.json'), { pages: ['pages/index/index'] })
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      callback(null, { hasErrors: () => false })
    })
    const combination: any = { appPath: outputDir, outputDir, config: {} }
    await buildSharedRuntime(combination)
    await buildSharedRuntime(combination)
    expect(compile).toHaveBeenCalledTimes(2)
    combination.miniPlugin = { appConfig: { pages: [], subPackages: [{ root: SHARED_ASYNC_ROOT, pages: ['index'] }] } }
    await expect(buildSharedRuntime(combination)).rejects.toThrow(SHARED_ASYNC_ROOT)
    expect(compile).toHaveBeenCalledTimes(2)
  })
})

describe('direct shared runtime build disk config validation', () => {
  const generatedDeclaration = { root: SHARED_ASYNC_ROOT, pages: ['placeholder'], independent: false }
  const declarations = [
    { ...generatedDeclaration, pages: ['index'] },
    { ...generatedDeclaration, pages: ['business'] },
    { ...generatedDeclaration, pages: [] },
    { ...generatedDeclaration, pages: ['placeholder', 'business'] },
    { root: SHARED_ASYNC_ROOT, pages: ['placeholder'] },
    { ...generatedDeclaration, independent: true },
    { ...generatedDeclaration, name: 'business' },
  ]

  const setup = (appConfig: any) => {
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-disk-config-'))
    tempDirs.push(outputDir)
    fs.outputJSONSync(path.join(outputDir, 'app.json'), appConfig)
    fs.outputFileSync(path.join(outputDir, SHARED_ASYNC_ROOT, 'index.js'), "require('./async-provider.js');\n")
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      callback(null, { hasErrors: () => false })
    })
    return { appPath: outputDir, outputDir, config: {} } as any
  }

  for (const key of ['subPackages', 'subpackages']) {
    it.each(declarations)('rejects non-generated declaration in ' + key + ': %j', async (declaration) => {
      const combination = setup({ pages: [], [key]: [declaration] })
      const appConfigPath = path.join(combination.outputDir, 'app.json')
      const before = fs.readFileSync(appConfigPath, 'utf8')
      await expect(buildSharedRuntime(combination)).rejects.toThrow(SHARED_ASYNC_ROOT)
      expect(compile).not.toHaveBeenCalled()
      expect(fs.readFileSync(appConfigPath, 'utf8')).toBe(before)
      expect(fs.readFileSync(path.join(combination.outputDir, SHARED_ASYNC_ROOT, 'index.js'), 'utf8')).toBe("require('./async-provider.js');\n")
    })

    it('accepts only the generated declaration in ' + key + ' and preserves unrelated config', async () => {
      const appConfig = {
        pages: ['pages/home/index'],
        components: ['components/card/index'],
        [key]: [
          { root: 'business', pages: ['index'] }, generatedDeclaration,
        ]
      }
      const combination = setup(appConfig)
      await buildSharedRuntime(combination)
      await buildSharedRuntime(combination)
      expect(compile).toHaveBeenCalledTimes(2)
      const written = fs.readJSONSync(path.join(combination.outputDir, 'app.json'))
      expect(written[key]).toEqual(appConfig[key])
      expect(written.components).toEqual(appConfig.components)
    })
  }

  it.each(['pages', 'components'])('still validates top-level %s with a generated entry and declaration', async (key) => {
    const combination = setup({ [key]: [SHARED_ASYNC_ROOT + '/business'], subPackages: [generatedDeclaration] })
    await expect(buildSharedRuntime(combination)).rejects.toThrow(SHARED_ASYNC_ROOT)
    expect(compile).not.toHaveBeenCalled()
  })

  it('does not exempt a second reserved declaration', async () => {
    const combination = setup({ subPackages: [generatedDeclaration], subpackages: [generatedDeclaration] })
    await expect(buildSharedRuntime(combination)).rejects.toThrow(SHARED_ASYNC_ROOT)
    expect(compile).not.toHaveBeenCalled()
  })

  it.each(['placeholder.js', 'placeholder.wxml', 'placeholder.json'])('rejects existing business %s without index.js or with matching index.js', async (filename) => {
    for (const hasMatchingEntry of [false, true]) {
      const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-placeholder-conflict-'))
      tempDirs.push(outputDir)
      fs.outputJSONSync(path.join(outputDir, 'app.json'), { pages: [] })
      if (hasMatchingEntry) {
        fs.outputFileSync(path.join(outputDir, SHARED_ASYNC_ROOT, 'index.js'), "require('./async-provider.js');\n")
      }
      const conflictPath = path.join(outputDir, SHARED_ASYNC_ROOT, filename)
      const original = 'business placeholder content'
      fs.outputFileSync(conflictPath, original)
      compile.mockImplementation((configs, callback) => {
        configs.forEach(config => fs.ensureDirSync(config.output.path))
        callback(null, { hasErrors: () => false })
      })
      await expect(buildSharedRuntime({ appPath: outputDir, outputDir, config: {} } as any)).rejects.toThrow(filename)
      expect(compile).not.toHaveBeenCalled()
      expect(fs.readFileSync(conflictPath, 'utf8')).toBe(original)
    }
  })
})

describe('split runtime polyfill configuration', () => {
  it.each([undefined, '"disabled"', '"Array.includes"'])('keeps the main build polyfill contract (%s)', async (support) => {
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-polyfill-test-'))
    tempDirs.push(outputDir)
    const env = support === undefined ? {} : { SUPPORT_TARO_POLYFILL: support }
    const expected = Object.assign({}, ...getMiniDefineConstants({ env: { ...env } }))['process.env.SUPPORT_TARO_POLYFILL']
    const captured: Record<string, any>[] = []
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      callback(null, { hasErrors: () => false })
    })
    await buildSharedRuntime({
      appPath: outputDir,
      outputDir,
      config: {
        env,
        sharedRuntimeWebpackChain (chain: any) { captured.push(chain.plugin('define').get('args')[0]) },
      }
    } as any)
    expect(captured).toHaveLength(2)
    for (const constants of captured) {
      expect(constants['process.env.SUPPORT_TARO_POLYFILL']).toBe(expected)
      const installer = vi.fn()
      const module = { exports: {} }
      const code = transformSync(fs.readFileSync(path.resolve(__dirname, '../../taro-runtime/src/polyfill/index.ts'), 'utf8'), {
        loader: 'ts',
        format: 'cjs',
        target: 'node18',
        define: {
          'process.env.SUPPORT_TARO_POLYFILL': constants['process.env.SUPPORT_TARO_POLYFILL'],
          'process.env.TARO_PLATFORM': '"mini"',
        },
      }).code
      vm.runInNewContext(code, {
        module,
        exports: module.exports,
        require: (name: string) => {
          if (name === '@tarojs/shared') return { isObject: () => false }
          if (name === './array') return { handleArrayIncludesPolyfill: installer }
          return {}
        }
      })
      expect(installer).toHaveBeenCalledTimes(support === '"Array.includes"' ? 1 : 0)
    }
  })
})

describe('sync core business output protection', () => {
  function setup (appConfig: any) {
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-sync-conflict-'))
    tempDirs.push(outputDir)
    fs.writeJSONSync(path.join(outputDir, 'app.json'), appConfig)
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      fs.writeFileSync(path.join(outputDir, `${SHARED_SYNC_CORE_NAME}.js`), `framework build ${compile.mock.calls.length}`)
      callback(null, { hasErrors: () => false })
    })
    return { appPath: outputDir, outputDir, config: {} } as any
  }

  it.each(['pages', 'components'])('rejects a disk %s declaration without replacing its business script', async (key) => {
    const combination = setup({ [key]: [SHARED_SYNC_CORE_NAME] })
    const file = path.join(combination.outputDir, `${SHARED_SYNC_CORE_NAME}.js`)
    const original = 'Page({ onLoad() {} });'
    fs.writeFileSync(file, original)
    await expect(buildSharedRuntime(combination)).rejects.toThrow(`${SHARED_SYNC_CORE_NAME}.js`)
    expect(compile).not.toHaveBeenCalled()
    expect(fs.readFileSync(file, 'utf8')).toBe(original)
  })

  it('protects the sync copy inside a mainPackageRoot using the source declaration', async () => {
    const combination = setup({ pages: [] })
    const relative = `pages/business/${SHARED_SYNC_CORE_NAME}`
    combination.miniPlugin = { appConfig: { pages: [relative] } }
    combination.subPackageIndiePlugin = { getAllMainPackageRoots: () => ['pages/business'] }
    const file = path.join(combination.outputDir, `${relative}.js`)
    fs.outputFileSync(file, 'Page({})')
    await expect(buildSharedRuntime(combination)).rejects.toThrow(`${relative}.js`)
    expect(compile).not.toHaveBeenCalled()
    expect(fs.readFileSync(file, 'utf8')).toBe('Page({})')
  })

  it('rejects an undeclared target emitted by the current main compilation', async () => {
    const combination = setup({ pages: [] })
    const name = `${SHARED_SYNC_CORE_NAME}.js`
    fs.writeFileSync(path.join(combination.outputDir, name), 'business entry')
    await expect(buildSharedRuntime(combination, [name])).rejects.toThrow(name)
    expect(compile).not.toHaveBeenCalled()
    expect(fs.readFileSync(path.join(combination.outputDir, name), 'utf8')).toBe('business entry')
  })

  it('updates its own sync output on repeated builds without confusing a similar business name', async () => {
    const combination = setup({ pages: [`${SHARED_SYNC_CORE_NAME}-extra`] })
    const assets = [`${SHARED_SYNC_CORE_NAME}-extra.js`]
    await buildSharedRuntime(combination, assets)
    await buildSharedRuntime(combination, assets)
    expect(compile).toHaveBeenCalledTimes(2)
    expect(fs.readFileSync(path.join(combination.outputDir, `${SHARED_SYNC_CORE_NAME}.js`), 'utf8')).toBe('framework build 2')
  })
})

describe('async provider business output protection', () => {
  function setup () {
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-async-conflict-'))
    tempDirs.push(outputDir)
    fs.writeJSONSync(path.join(outputDir, 'app.json'), { pages: [] })
    return { appPath: outputDir, outputDir, config: {} } as any
  }

  function mockProviderAssets (assets: string[]) {
    compile.mockImplementation((configs, callback) => {
      const provider = configs.find(config => config.name === 'async-provider')
      for (const name of assets) fs.outputFileSync(path.join(provider.output.path, name), '// generated ' + name)
      const compilation = {
        name: provider.name,
        entries: new Map(),
        getAssets: () => assets.map(name => ({ name })),
      }
      callback(null, { hasErrors: () => false, stats: [{ compilation: { name: configs[0].name } }, { compilation }] })
    })
  }

  it.each([
    `${SHARED_ASYNC_ROOT}/async-provider.js`,
    `./${SHARED_ASYNC_ROOT}/async-provider.js`,
    `business/../${SHARED_ASYNC_ROOT}/async-provider.js`,
    `${SHARED_ASYNC_ROOT}/runtime-manifest.json`,
    `${SHARED_ASYNC_ROOT}/chunks/extra.js`,
    `${SHARED_ASYNC_ROOT}\\async-provider.js`,
  ])('rejects a current business asset without replacing its contents: %s', async (asset) => {
    const combination = setup()
    const file = path.join(combination.outputDir, asset.replace(/\\/g, '/'))
    const original = 'business output'
    fs.outputFileSync(file, original)
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      fs.writeFileSync(file, 'framework output')
      callback(null, { hasErrors: () => false })
    })
    await expect(buildSharedRuntime(combination, [asset])).rejects.toThrow(asset.replace(/\\/g, '/'))
    expect(compile).not.toHaveBeenCalled()
    expect(fs.readFileSync(file, 'utf8')).toBe(original)
  })

  it('updates its own provider on repeated builds and permits a similarly named business directory', async () => {
    const combination = setup()
    const file = path.join(combination.outputDir, SHARED_ASYNC_ROOT, 'async-provider.js')
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      fs.writeFileSync(file, `framework build ${compile.mock.calls.length}`)
      callback(null, { hasErrors: () => false })
    })
    const assets = [`${SHARED_ASYNC_ROOT}-extra/business.js`]
    await buildSharedRuntime(combination, assets)
    await buildSharedRuntime(combination, assets)
    expect(fs.readFileSync(file, 'utf8')).toBe('framework build 2')
  })

  it('removes confirmed legacy index template/config files during migration and rejects unknown ones', async () => {
    const combination = setup()
    const asyncDir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    fs.outputFileSync(path.join(asyncDir, 'index.js'), "require('./async-provider.js');\n")
    fs.outputFileSync(path.join(asyncDir, 'index.wxml'), '<view/>\n')
    fs.outputFileSync(path.join(asyncDir, 'index.json'), '{"usingComponents":{}}\n')
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      callback(null, { hasErrors: () => false })
    })
    await buildSharedRuntime(combination)
    expect(fs.existsSync(path.join(asyncDir, 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(asyncDir, 'index.wxml'))).toBe(false)
    expect(fs.existsSync(path.join(asyncDir, 'index.json'))).toBe(false)
    expect(fs.existsSync(path.join(asyncDir, 'placeholder.js'))).toBe(true)
    expect(fs.existsSync(path.join(asyncDir, 'placeholder.wxml'))).toBe(true)
    expect(fs.existsSync(path.join(asyncDir, 'placeholder.json'))).toBe(true)

    const legacyDeclDir = setup()
    const legacyDeclAsyncDir = path.join(legacyDeclDir.outputDir, SHARED_ASYNC_ROOT)
    fs.writeJSONSync(path.join(legacyDeclDir.outputDir, 'app.json'), {
      pages: ['pages/index/index'],
      subPackages: [{ root: SHARED_ASYNC_ROOT, pages: ['index'], independent: false }],
    })
    fs.outputFileSync(path.join(legacyDeclAsyncDir, 'index.js'), "require('./async-provider.js');\n")
    fs.outputFileSync(path.join(legacyDeclAsyncDir, 'index.wxml'), '<view/>\n')
    fs.outputFileSync(path.join(legacyDeclAsyncDir, 'index.json'), '{"usingComponents":{}}\n')
    await buildSharedRuntime(legacyDeclDir)
    expect(fs.readJSONSync(path.join(legacyDeclDir.outputDir, 'app.json')).subPackages).toEqual([
      { root: SHARED_ASYNC_ROOT, pages: ['placeholder'], independent: false },
    ])
    expect(fs.existsSync(path.join(legacyDeclAsyncDir, 'index.wxml'))).toBe(false)
    expect(fs.existsSync(path.join(legacyDeclAsyncDir, 'index.json'))).toBe(false)

    const unknownDir = setup()
    const unknownAsyncDir = path.join(unknownDir.outputDir, SHARED_ASYNC_ROOT)
    const unknownWxml = path.join(unknownAsyncDir, 'index.wxml')
    fs.outputFileSync(path.join(unknownAsyncDir, 'index.js'), "require('./async-provider.js');\n")
    fs.outputFileSync(unknownWxml, '<view>custom business</view>\n')
    compile.mockClear()
    await expect(buildSharedRuntime(unknownDir)).rejects.toThrow('index.wxml')
    expect(compile).not.toHaveBeenCalled()
    expect(fs.readFileSync(unknownWxml, 'utf8')).toBe('<view>custom business</view>\n')
  })

  it('refuses to delete owned asyncDir when businessAssets occupy shared-async-v1 on disable', async () => {
    const combination = setup()
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      callback(null, { hasErrors: () => false })
    })
    await buildSharedRuntime(combination)
    const asyncDir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    const businessFile = path.join(asyncDir, 'business-page.js')
    fs.writeFileSync(businessFile, 'Page({})')
    combination.config = { sharedRuntimeEmitAsyncProvider: false }
    await expect(buildSharedRuntime(combination, [`${SHARED_ASYNC_ROOT}/business-page.js`])).rejects.toThrow('business-page.js')
    expect(fs.existsSync(businessFile)).toBe(true)
    expect(fs.readFileSync(businessFile, 'utf8')).toBe('Page({})')
  })

  it('preserves unknown host-written files inside owned asyncDir when provider emission is disabled', async () => {
    const combination = setup()
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      callback(null, { hasErrors: () => false })
    })
    await buildSharedRuntime(combination)
    const asyncDir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    const hostDataFile = path.join(asyncDir, 'host-data.json')
    fs.writeFileSync(hostDataFile, '{"host":true}\n')
    combination.config = { sharedRuntimeAsyncRequest: `../${SHARED_ASYNC_ROOT}/index` }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime(combination)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('host-data.json'))
    } finally {
      warnSpy.mockRestore()
    }
    expect(fs.existsSync(hostDataFile)).toBe(true)
    expect(fs.readFileSync(hostDataFile, 'utf8')).toBe('{"host":true}\n')
    expect(fs.existsSync(path.join(asyncDir, 'index.js'))).toBe(false)
    expect(fs.existsSync(path.join(asyncDir, 'placeholder.js'))).toBe(false)
    expect(fs.existsSync(path.join(asyncDir, 'runtime-manifest.json'))).toBe(true)

    const retryWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime(combination)
      expect(retryWarnSpy).toHaveBeenCalledWith(expect.stringContaining('host-data.json'))
    } finally {
      retryWarnSpy.mockRestore()
    }
  })

  it.each([true, false])('preserves modified files and only keeps default templates for registered host pages (registered=%s)', async registered => {
    const combination = setup()
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      callback(null, { hasErrors: () => false })
    })
    await buildSharedRuntime(combination)
    const asyncDir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    if (!registered) fs.writeJSONSync(path.join(combination.outputDir, 'app.json'), { pages: [] })
    const customWxml = path.join(asyncDir, 'index.wxml')
    const customPlaceholder = path.join(asyncDir, 'placeholder.js')
    fs.writeFileSync(customWxml, '<view>custom host</view>\n')
    fs.writeFileSync(customPlaceholder, 'Page({ custom: true })\n')
    combination.config = { sharedRuntimeAsyncRequest: `../${SHARED_ASYNC_ROOT}/index` }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime(combination)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('index.wxml'))
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('placeholder.js'))
    } finally {
      warnSpy.mockRestore()
    }
    expect(fs.readFileSync(customWxml, 'utf8')).toBe('<view>custom host</view>\n')
    expect(fs.readFileSync(customPlaceholder, 'utf8')).toBe('Page({ custom: true })\n')
    expect(fs.existsSync(path.join(asyncDir, 'index.js'))).toBe(false)
    expect(fs.existsSync(path.join(asyncDir, 'placeholder.wxml'))).toBe(registered)
  })

  it('preserves host-placed async-provider.js.map not recorded in manifest generatedFiles when disabling provider', async () => {
    const combination = setup()
    mockProviderAssets(['async-provider.js'])
    await buildSharedRuntime(combination)
    const asyncDir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    const hostMapPath = path.join(asyncDir, 'async-provider.js.map')
    fs.writeFileSync(hostMapPath, '{"version":3,"sources":["host"]}\n')
    combination.config = { sharedRuntimeAsyncRequest: `../${SHARED_ASYNC_ROOT}/index` }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime(combination)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('async-provider.js.map'))
    } finally {
      warnSpy.mockRestore()
    }
    expect(fs.existsSync(hostMapPath)).toBe(true)
    expect(fs.readFileSync(hostMapPath, 'utf8')).toBe('{"version":3,"sources":["host"]}\n')
    expect(fs.existsSync(path.join(asyncDir, 'async-provider.js'))).toBe(false)
    expect(fs.existsSync(path.join(asyncDir, 'index.js'))).toBe(false)
  })

  it('preserves host-owned legacy index declaration and preloadRule when index files are replaced', async () => {
    const combination = setup()
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      callback(null, { hasErrors: () => false })
    })
    await buildSharedRuntime(combination)
    const asyncDir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    fs.writeFileSync(path.join(asyncDir, 'index.js'), 'Page({ host: true })\n')
    fs.writeFileSync(path.join(asyncDir, 'index.wxml'), '<view>host</view>\n')
    fs.writeFileSync(path.join(asyncDir, 'index.json'), '{"navigationBarTitleText":"host"}\n')
    const appJsonPath = path.join(combination.outputDir, 'app.json')
    fs.writeJSONSync(appJsonPath, {
      pages: ['pages/home/index'],
      subPackages: [{ root: SHARED_ASYNC_ROOT, pages: ['index'], independent: false }],
      preloadRule: { 'pages/home/index': { network: 'all', packages: [SHARED_ASYNC_ROOT] } },
    })
    combination.config = { sharedRuntimeAsyncRequest: `../${SHARED_ASYNC_ROOT}/index` }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime(combination)
    } finally {
      warnSpy.mockRestore()
    }
    expect(fs.readFileSync(path.join(asyncDir, 'index.js'), 'utf8')).toBe('Page({ host: true })\n')
    expect(fs.readFileSync(path.join(asyncDir, 'index.wxml'), 'utf8')).toBe('<view>host</view>\n')
    expect(fs.readFileSync(path.join(asyncDir, 'index.json'), 'utf8')).toBe('{"navigationBarTitleText":"host"}\n')
    const appJson = fs.readJSONSync(appJsonPath)
    expect(appJson.subPackages).toEqual([{ root: SHARED_ASYNC_ROOT, pages: ['index'], independent: false }])
    expect(appJson.preloadRule).toEqual({ 'pages/home/index': { network: 'all', packages: [SHARED_ASYNC_ROOT] } })
  })

  it('preserves tampered async-provider.js.map even when recorded in manifest generatedFiles', async () => {
    const combination = setup()
    mockProviderAssets(['async-provider.js', 'async-provider.js.map'])
    await buildSharedRuntime(combination)
    const asyncDir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    const mapPath = path.join(asyncDir, 'async-provider.js.map')
    const manifest = fs.readJSONSync(path.join(asyncDir, 'runtime-manifest.json'))
    expect(manifest.generatedFiles?.['async-provider.js.map']).toBeDefined()
    fs.writeFileSync(mapPath, '{"version":3,"sources":["tampered"]}\n')
    combination.config = { sharedRuntimeAsyncRequest: `../${SHARED_ASYNC_ROOT}/index` }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime(combination)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('async-provider.js.map'))
    } finally {
      warnSpy.mockRestore()
    }
    expect(fs.readFileSync(mapPath, 'utf8')).toBe('{"version":3,"sources":["tampered"]}\n')
    expect(fs.existsSync(path.join(asyncDir, 'async-provider.js'))).toBe(false)
    expect(fs.existsSync(path.join(asyncDir, 'index.js'))).toBe(false)
  })

  it('preserves async-provider.js when legacy runtime-manifest.json lacks generatedFiles', async () => {
    const combination = setup()
    compile.mockImplementation((configs, callback) => {
      configs.forEach(config => fs.ensureDirSync(config.output.path))
      const asyncCfg = configs.find((c: any) => c.name === 'async-provider')
      if (asyncCfg) {
        fs.writeFileSync(path.join(asyncCfg.output.path, 'async-provider.js'), '/* legacy provider */\n')
      }
      callback(null, { hasErrors: () => false })
    })
    await buildSharedRuntime(combination)
    const asyncDir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    const manifestPath = path.join(asyncDir, 'runtime-manifest.json')
    const manifest = fs.readJSONSync(manifestPath)
    delete manifest.generatedFiles
    fs.writeJSONSync(manifestPath, manifest)
    combination.config = { sharedRuntimeAsyncRequest: `../${SHARED_ASYNC_ROOT}/index` }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime(combination)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('async-provider.js'))
    } finally {
      warnSpy.mockRestore()
    }
    expect(fs.readFileSync(path.join(asyncDir, 'async-provider.js'), 'utf8')).toBe('/* legacy provider */\n')
    expect(fs.existsSync(path.join(asyncDir, 'index.js'))).toBe(false)
  })

  it('tracks the provider even when both child compilers have the same name', async () => {
    const combination = setup()
    combination.config.sharedRuntimeWebpackChain = chain => chain.name('custom')
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    const hostFile = path.join(dir, 'taro-shared-sync.js')
    fs.outputFileSync(hostFile, 'host')
    compile.mockImplementation((configs, callback) => {
      const stats = configs.map(config => {
        const name = config.output.filename
        fs.outputFileSync(path.join(config.output.path, name), 'generated')
        return { compilation: { name: config.name, entries: new Map(), getAssets: () => [{ name }] } }
      })
      callback(null, { hasErrors: () => false, stats })
    })
    await buildSharedRuntime(combination)
    const { generatedFiles } = fs.readJSONSync(path.join(dir, 'runtime-manifest.json'))
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    expect(fs.readFileSync(hostFile, 'utf8')).toBe('host')
    expect(generatedFiles['taro-shared-sync.js']).toBeUndefined()
    expect(generatedFiles['async-provider.js']).toBeDefined()
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(false)
  })

  it.each(['banner', 'helper', 'helper.min', 'nested', 'unrelated'])('checks retained page dependencies through %s', async scenario => {
    const combination = setup()
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js', 'async-provider.js.map'])
    await buildSharedRuntime(combination)
    const placeholder = path.join(dir, 'placeholder.js')
    if (scenario === 'banner') {
      fs.appendFileSync(placeholder, '// host\n')
      fs.appendFileSync(path.join(dir, 'index.js'), '// host\n')
    } else {
      const helper = scenario === 'helper' || scenario === 'helper.min' ? scenario : 'pages/helper'
      fs.writeFileSync(placeholder, `Page({ onLoad () { require('./${helper}') } })`)
      const request = scenario === 'nested' ? '../index' : './index'
      fs.outputFileSync(path.join(dir, helper + '.js'), `require('${request}')`)
      if (scenario === 'unrelated') fs.outputFileSync(path.join(dir, 'pages/index.js'), '// unrelated')
    }
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    expect(fs.existsSync(placeholder)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'async-provider.js.map'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'index.js'))).toBe(scenario !== 'unrelated')
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(scenario !== 'unrelated')
  })

  it.each(['usingComponents', 'template-literal', 'parent-cycle', 'trailing-slash-root'])('preserves retained runtime deps through %s', async scenario => {
    const combination = setup()
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js', 'async-provider.js.map'])
    await buildSharedRuntime(combination)
    const placeholder = path.join(dir, 'placeholder.js')
    const placeholderJson = path.join(dir, 'placeholder.json')
    if (scenario === 'usingComponents') {
      fs.writeFileSync(placeholder, 'Page({})\n')
      fs.writeFileSync(placeholderJson, JSON.stringify({ usingComponents: { card: './card' } }))
      fs.outputFileSync(path.join(dir, 'card.js'), "require('./index.js')\n")
      fs.outputFileSync(path.join(dir, 'card.json'), '{"component":true}\n')
      fs.outputFileSync(path.join(dir, 'card.wxml'), '<view/>\n')
    } else if (scenario === 'template-literal') {
      fs.writeFileSync(placeholder, 'Page({ onLoad () { require(`./index.js`) } })\n')
    } else if (scenario === 'parent-cycle') {
      fs.writeFileSync(placeholder, `Page({ onLoad () { require('../${SHARED_ASYNC_ROOT}/index.js') } })\n`)
    } else if (scenario === 'trailing-slash-root') {
      const appPath = path.join(combination.outputDir, 'app.json')
      fs.writeJSONSync(appPath, {
        pages: ['pages/home'],
        subPackages: [{ root: `${SHARED_ASYNC_ROOT}/`, pages: ['placeholder'], independent: false }],
      })
      fs.appendFileSync(placeholder, '// host\n')
    }
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    expect(fs.existsSync(placeholder)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'async-provider.js.map'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(true)
  })

  it.each(['require-async', 'absolute-using-components'])('preserves retained runtime deps through %s', async scenario => {
    const combination = setup()
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js', 'async-provider.js.map'])
    await buildSharedRuntime(combination)
    if (scenario === 'require-async') {
      fs.writeFileSync(path.join(dir, 'placeholder.js'), "Page({ onLoad () { require.async('./index') } })\n")
    } else {
      fs.writeFileSync(path.join(dir, 'placeholder.js'), 'Page({})\n')
      fs.writeJSONSync(path.join(dir, 'placeholder.json'), { usingComponents: { card: `/${SHARED_ASYNC_ROOT}/card` } })
      fs.outputFileSync(path.join(dir, 'card.js'), "Component({ methods: { f () { require('./index.js') } } })\n")
      fs.outputFileSync(path.join(dir, 'card.json'), '{"component":true}\n')
      fs.outputFileSync(path.join(dir, 'card.wxml'), '<view/>\n')
    }
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    expect(fs.existsSync(path.join(dir, 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(true)
  })

  it('preserves retained runtime deps through app.json global usingComponents', async () => {
    const combination = setup()
    fs.writeJSONSync(path.join(combination.outputDir, 'app.json'), {
      pages: [],
      usingComponents: { card: `/${SHARED_ASYNC_ROOT}/card` },
    })
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js', 'async-provider.js.map'])
    await buildSharedRuntime(combination)
    fs.outputFileSync(path.join(dir, 'card.js'), "Component({ methods: { f () { require('./index.js') } } })\n")
    fs.outputFileSync(path.join(dir, 'card.json'), '{"component":true}\n')
    fs.outputFileSync(path.join(dir, 'card.wxml'), '<view/>\n')
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    expect(fs.existsSync(path.join(dir, 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(true)
  })

  it('aborts cleanup when a retained script has an unresolvable require', async () => {
    const combination = setup()
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js', 'async-provider.js.map'])
    await buildSharedRuntime(combination)
    fs.writeFileSync(path.join(dir, 'placeholder.js'), 'Page({ onLoad () { require(moduleName) } })\n')
    combination.config.sharedRuntimeEmitAsyncProvider = false
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await buildSharedRuntime(combination)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('无法确认'))
    } finally {
      warnSpy.mockRestore()
    }
    expect(fs.existsSync(path.join(dir, 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(true)
  })

  it('accepts an existing generated declaration with a trailing-slash root on repeated enabled builds', async () => {
    const combination = setup()
    const appJsonPath = path.join(combination.outputDir, 'app.json')
    mockProviderAssets(['async-provider.js'])
    await buildSharedRuntime(combination)
    fs.writeJSONSync(appJsonPath, {
      pages: [],
      subPackages: [{ root: `${SHARED_ASYNC_ROOT}/`, pages: ['placeholder'], independent: false }],
    })
    await buildSharedRuntime(combination)
    const appJson = fs.readJSONSync(appJsonPath)
    expect(appJson.subPackages).toHaveLength(1)
    expect(appJson.preloadRule?.[`${SHARED_ASYNC_ROOT}/placeholder`]).toBeUndefined()
  })

  it.each(['transitive-static-import', 'static-import', 'export-star', 'export-named'])('preserves retained runtime deps through %s', async scenario => {
    const combination = setup()
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js', 'async-provider.js.map'])
    await buildSharedRuntime(combination)
    if (scenario === 'transitive-static-import') {
      fs.writeFileSync(path.join(dir, 'placeholder.js'), "Page({ onLoad () { require('./helper.js') } })\n")
      fs.writeFileSync(path.join(dir, 'helper.js'), "import './index.js'\nexport const active = true\n")
    } else if (scenario === 'static-import') {
      fs.writeFileSync(path.join(dir, 'placeholder.js'), "import './index.js'\nexport default true\n")
    } else if (scenario === 'export-star') {
      fs.writeFileSync(path.join(dir, 'placeholder.js'), "export * from './index.js'\n")
    } else {
      fs.writeFileSync(path.join(dir, 'placeholder.js'), "export { active } from './index.js'\n")
    }
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    expect(fs.existsSync(path.join(dir, 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(true)
  })

  it('preserves retained runtime deps referenced by a host page usingComponents', async () => {
    const combination = setup()
    const appJsonPath = path.join(combination.outputDir, 'app.json')
    fs.writeJSONSync(appJsonPath, { pages: ['pages/home'] })
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js', 'async-provider.js.map'])
    await buildSharedRuntime(combination)
    fs.outputJSONSync(path.join(combination.outputDir, 'pages/home.json'), {
      usingComponents: { card: `/${SHARED_ASYNC_ROOT}/card` },
      componentPlaceholder: { card: 'view' },
    })
    fs.outputFileSync(path.join(dir, 'card.js'), "Component({ methods: { f () { require('./index.js') } } })\n")
    fs.outputFileSync(path.join(dir, 'card.json'), '{"component":true}\n')
    fs.outputFileSync(path.join(dir, 'card.wxml'), '<view/>\n')
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    expect(fs.existsSync(path.join(dir, 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(true)
  })

  it('preserves runtime when a registered host page requires shared runtime, then cleans once removed', async () => {
    const combination = setup()
    const appJsonPath = path.join(combination.outputDir, 'app.json')
    fs.writeJSONSync(appJsonPath, { pages: ['pages/home/index'] })
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js', 'async-provider.js.map'])
    await buildSharedRuntime(combination)
    fs.writeJSONSync(appJsonPath, {
      pages: ['pages/home/index'],
      subPackages: [{ root: SHARED_ASYNC_ROOT, pages: ['owned'], independent: false }],
    })
    fs.outputFileSync(path.join(dir, 'owned.js'), 'Page({})\n')
    fs.outputFileSync(path.join(dir, 'owned.json'), '{}\n')
    fs.outputFileSync(path.join(dir, 'owned.wxml'), '<view/>\n')
    const hostPageScript = path.join(combination.outputDir, 'pages/home/index.js')
    fs.outputFileSync(hostPageScript, "Page({ onLoad () { return require.async('../../shared-async-v1/index') } })\n")
    combination.config.sharedRuntimeAsyncRequest = '../external/index'

    await buildSharedRuntime(combination)
    expect(fs.existsSync(path.join(dir, 'index.js'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'owned.js'))).toBe(true)

    fs.writeFileSync(hostPageScript, 'Page({})\n')
    await buildSharedRuntime(combination)
    expect(fs.existsSync(path.join(dir, 'index.js'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'owned.js'))).toBe(true)
  })

  it('does not claim host maps or licenses on a second enabled build', async () => {
    const combination = setup()
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js'])
    await buildSharedRuntime(combination)
    const hostFiles = ['async-provider.js.map', 'async-provider.js.LICENSE.txt']
    for (const name of hostFiles) fs.writeFileSync(path.join(dir, name), 'host')
    await buildSharedRuntime(combination)
    const manifest = fs.readJSONSync(path.join(dir, 'runtime-manifest.json'))
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    for (const name of hostFiles) {
      expect(manifest.generatedFiles[name]).toBeUndefined()
      expect(fs.readFileSync(path.join(dir, name), 'utf8')).toBe('host')
    }
    expect(fs.existsSync(path.join(dir, 'async-provider.js'))).toBe(false)
  })

  it('cleans emitted custom map names and retains other files in the same directory', async () => {
    const combination = setup()
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    const names = ['async-provider.js', 'async-provider.js.custom.map', 'maps/provider.map']
    mockProviderAssets(names)
    await buildSharedRuntime(combination)
    fs.outputFileSync(path.join(dir, 'maps/host.map'), 'host')
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    for (const name of names) expect(fs.existsSync(path.join(dir, name))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'maps/host.map'), 'utf8')).toBe('host')
  })

  it('remembers the last emitted map hash when source maps are turned off before the provider', async () => {
    const combination = setup()
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js', 'async-provider.js.map', 'maps/changed.map'])
    await buildSharedRuntime(combination)
    fs.writeFileSync(path.join(dir, 'maps/changed.map'), 'host')
    mockProviderAssets(['async-provider.js'])
    await buildSharedRuntime(combination)
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    expect(fs.existsSync(path.join(dir, 'async-provider.js.map'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'maps/changed.map'), 'utf8')).toBe('host')
  })

  it.each(['index', 'placeholder'])('keeps the registered host %s page intact when templates match defaults', async page => {
    const combination = setup()
    const dir = path.join(combination.outputDir, SHARED_ASYNC_ROOT)
    mockProviderAssets(['async-provider.js'])
    await buildSharedRuntime(combination)
    const appPath = path.join(combination.outputDir, 'app.json')
    const config = {
      pages: ['pages/home'],
      subPackages: [{ root: SHARED_ASYNC_ROOT, pages: [page], independent: false }],
      preloadRule: { 'pages/home': { packages: [SHARED_ASYNC_ROOT], network: 'all' } },
    }
    fs.writeJSONSync(appPath, config)
    const files = {
      js: 'Page({ host: true })',
      wxml: '<view/>\n',
      json: page === 'index' ? '{"usingComponents":{}}\n' : '{}\n',
    }
    for (const [ext, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, page + '.' + ext), content)
    combination.config.sharedRuntimeEmitAsyncProvider = false
    await buildSharedRuntime(combination)
    expect(fs.readJSONSync(appPath)).toEqual(config)
    for (const [ext, content] of Object.entries(files)) {
      expect(fs.readFileSync(path.join(dir, page + '.' + ext), 'utf8')).toBe(content)
    }
  })
})
