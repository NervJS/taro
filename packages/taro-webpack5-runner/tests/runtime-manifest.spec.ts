import os from 'node:os'
import path from 'node:path'

import { fs } from '@tarojs/helper'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildSharedRuntime } from '../src/shared-runtime/build-shared-runtime'
import { SHARED_ASYNC_ROOT } from '../src/shared-runtime/constants'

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
