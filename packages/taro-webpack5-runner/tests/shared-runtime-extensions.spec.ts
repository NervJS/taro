import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'

import { fs } from '@tarojs/helper'
import { afterEach, describe, expect, it } from 'vitest'

import { buildSharedRuntime } from '../src/shared-runtime/build-shared-runtime'
import { SHARED_ASYNC_ROOT, SHARED_GLOBAL_ASYNC } from '../src/shared-runtime/constants'

const dirs: string[] = []
afterEach(() => {
  dirs.forEach(dir => fs.removeSync(dir))
  dirs.length = 0
})

describe('shared runtime extensions', () => {
  it.each([[false, false, 'main'], [true, false, 'main'], [false, true, 'main'], [false, false, 'browser'], [false, false, 'module'], [true, false, 'exports']])('shares sync extensions and core instances across packages (hoisted=%s, alias=%s, entry=%s)', async (hoisted, customAlias, entryField) => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-extra-test-'))
    dirs.push(workspace)
    const appPath = path.join(workspace, 'apps/business')
    fs.ensureDirSync(appPath)
    fs.writeFileSync(path.join(appPath, 'babel.config.js'), 'module.exports = {}')
    const nodeModules = path.join(hoisted ? workspace : appPath, 'node_modules')
    const fixtures: Record<string, string> = {
      '@tarojs/shared': 'module.exports={hooks:{count:0,isExist:function(){return false}}};',
      '@tarojs/runtime': 'var s=require("@tarojs/shared");module.exports={Current:{},hooks:s.hooks};',
      '@tarojs/plugin-platform-weapp/dist/runtime': 'var s=require("@tarojs/shared");s.hooks.count++;module.exports={};',
      react: 'module.exports={Component:function(){}};',
      'aliased-react': 'module.exports={Component:function(){},aliased:true};',
      'aliased-react/jsx-runtime': 'module.exports={jsx:function(){}};',
      'aliased-react/jsx-dev-runtime': 'module.exports={jsxDEV:function(){}};',
      'react/jsx-runtime': 'module.exports={jsx:function(){}};',
      'react/jsx-dev-runtime': 'module.exports={jsxDEV:function(){}};',
      '@tarojs/react': 'module.exports={};',
      '@tarojs/plugin-framework-react/dist/runtime': 'module.exports={createReactApp:function(){return {}}};',
      '@tarojs/taro': 'module.exports={showToast:function(){},initPxTransform:function(){}};',
      'react-reconciler': 'module.exports={};',
      scheduler: 'module.exports={};',
      'sync-extra-a': 'var r=require("@tarojs/runtime");r.hooks.extraLoads=(r.hooks.extraLoads||0)+1;module.exports={runtime:r,react:require("react")};',
      'sync-extra-b': 'module.exports={runtime:require("@tarojs/runtime"),react:require("react")};',
      'async-extra': 'module.exports={sync:require("sync-extra-a")};',
    }
    for (const [request, source] of Object.entries(fixtures)) {
      const parts = request.split('/')
      const count = request.startsWith('@') ? 2 : 1
      const packageName = parts.slice(0, count).join('/')
      const subpath = parts.slice(count).join('/')
      const packageDir = path.join(nodeModules, packageName)
      fs.outputJSONSync(path.join(packageDir, 'package.json'), { name: packageName, version: '1.0.0', main: 'index.js' })
      fs.outputFileSync(path.join(packageDir, subpath ? subpath + '.js' : 'index.js'), source)
    }
    const reactDir = path.join(nodeModules, 'react')
    if (entryField !== 'main') {
      const metadata = fs.readJSONSync(path.join(reactDir, 'package.json'))
      if (entryField === 'browser') metadata.browser = 'browser.js'
      else if (entryField === 'module') metadata.module = 'browser.js'
      else {
        metadata.exports = {
          '.': { browser: './browser.js', default: './index.js' },
          './jsx-runtime': './jsx-runtime.js',
          './jsx-dev-runtime': './jsx-dev-runtime.js',
        }
      }
      fs.writeJSONSync(path.join(reactDir, 'package.json'), metadata)
      fs.writeFileSync(path.join(reactDir, 'browser.js'), 'module.exports={Component:function(){},browserEntry:true};')
    }
    const tempEntries: string[] = []
    const build = async (name: string, syncExtras: string[]) => {
      const outputDir = path.join(appPath, name)
      await buildSharedRuntime({
        appPath,
        outputDir,
        config: {
          sharedRuntimeSyncExtraPackages: syncExtras,
          sharedRuntimeExtraPackages: ['async-extra'],
          sharedRuntimeWebpackChain (chain: any) {
            chain.optimization.minimize(false)
            chain.devtool('source-map')
            if (customAlias) chain.resolve.alias.set('react', path.join(nodeModules, 'aliased-react'))
            tempEntries.push(...Object.values(chain.toConfig().entry).flat() as string[])
          },
        },
      } as any)
      return outputDir
    }
    const a = await build('dist-a', ['sync-extra-a'])
    const syncMap = fs.readJSONSync(path.join(a, 'taro-shared-sync.js.map'))
    const bridgeSources = syncMap.sources.map((source: string, index: number) => ({ source, content: syncMap.sourcesContent[index] }))
      .filter((item: any) => /core-\d+\.js/.test(item.source))
    expect(bridgeSources.length).toBeGreaterThan(0)
    expect.soft(bridgeSources.every((item: any) => !item.content.includes(workspace))).toBe(true)
    for (const mapFile of [path.join(a, 'taro-shared-sync.js.map'), path.join(a, SHARED_ASYNC_ROOT, 'async-provider.js.map')]) {
      const map = fs.readJSONSync(mapFile)
      const generated = map.sources.map((source: string, index: number) => ({ source, content: map.sourcesContent[index] }))
        .filter((item: any) => /(?:core-\d+|sync-entry|async-entry)\.js/.test(item.source))
      expect(generated.length).toBeGreaterThan(0)
      expect.soft(generated.every((item: any) => !/require\(["'](?:\/|[A-Za-z]:[\\/])/.test(item.content))).toBe(true)
    }
    const b = await build('dist-b', ['sync-extra-a', 'sync-extra-b'])
    const wx: any = {}
    const context = vm.createContext({ wx, Promise, console, require: { async: () => new Promise(() => {}) } })
    const execute = (file: string) => vm.runInContext(fs.readFileSync(file, 'utf8'), context)
    // Prewarming must not execute extras before the sync core exists.
    execute(path.join(a, SHARED_ASYNC_ROOT, 'async-provider.js'))
    expect(wx[SHARED_GLOBAL_ASYNC]['async-extra']).toBeUndefined()
    execute(path.join(a, 'taro-shared-sync.js'))
    const shared = wx[SHARED_GLOBAL_ASYNC]
    const firstRuntime = shared['@tarojs/runtime']
    const firstReact = shared.react
    if (entryField !== 'main') expect.soft(firstReact.browserEntry).toBe(true)
    const syncA = shared['sync-extra-a']
    expect(shared.__activateAsync()).toBe(true)
    expect.soft(shared['async-extra'].sync).toBe(syncA)
    execute(path.join(b, 'taro-shared-sync.js'))
    expect.soft(shared['sync-extra-b']?.runtime).toBe(firstRuntime)
    expect.soft(shared['sync-extra-b']?.react).toBe(firstReact)
    expect.soft(shared['sync-extra-a']).toBe(syncA)
    expect.soft(firstRuntime.hooks.count).toBe(1)
    expect.soft(firstRuntime.hooks.extraLoads).toBe(1)
    expect(tempEntries).toHaveLength(4)
    expect(tempEntries.every(file => !fs.existsSync(path.dirname(file)))).toBe(true)
  }, 30000)
})
