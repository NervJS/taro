import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, expect, test, vi } from 'vitest'

import { TaroCompilerContext } from '../../src/utils/compiler/mini'
import { componentConfig } from '../../src/utils/component'
import { logger } from '../../src/utils/logger'

import type { ViteMiniBuildConfig } from '@tarojs/taro/types/compile/viteCompilerContext'

const pluginPath = 'plugin://demo/probe'

afterEach(() => {
  vi.restoreAllMocks()
  componentConfig.thirdPartyComponents.clear()
})

function createContext (appComponents: Record<string, string>, pageComponents: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'taro-vite-plugin-'))
  try {
    const app = { pages: ['index'], usingComponents: appComponents }
    writeFileSync(path.join(root, 'app.config.js'), `export default ${JSON.stringify(app)}`)
    writeFileSync(path.join(root, 'index.js'), '')
    writeFileSync(path.join(root, 'index.config.js'), `export default ${JSON.stringify({ usingComponents: pageComponents })}`)
    return new TaroCompilerContext(root, {
      entry: { app: [path.join(root, 'app.js')] },
      sourceRoot: '.'
    } as ViteMiniBuildConfig)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('registers app and page plugin components without loading their URLs from disk', () => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
  const ctx = createContext({ 'global-probe': pluginPath }, { 'local-probe': pluginPath })

  expect(warn).not.toHaveBeenCalled()
  expect(ctx.app.config.usingComponents).toEqual({ 'global-probe': pluginPath })
  expect(ctx.pages[0].config.usingComponents).toEqual({ 'local-probe': pluginPath })
  expect(ctx.nativeComponents.size).toBe(0)
  expect(componentConfig.thirdPartyComponents.get('global-probe')).toEqual(new Set())
  expect(componentConfig.thirdPartyComponents.get('local-probe')).toEqual(new Set())
})

test('keeps previously collected attributes and still warns about missing local files', () => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
  const attrs = new Set(['label'])
  componentConfig.thirdPartyComponents.set('global-probe', attrs)
  createContext({ 'global-probe': pluginPath }, { 'missing-probe': './missing' })

  expect(componentConfig.thirdPartyComponents.get('global-probe')).toBe(attrs)
  expect(warn).toHaveBeenCalledTimes(1)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('missing'))
  expect(componentConfig.thirdPartyComponents.has('missing-probe')).toBe(false)
})

test('normalizes tuple entries and skips template registration for native pages', () => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
  const ctx = createContext({}, {})
  const page = ctx.pages[0]
  page.config.usingComponents = { 'tuple-probe': [pluginPath, 'placeholder'] }

  expect(ctx.collectNativeComponents(page)).toEqual([])
  expect(page.config.usingComponents['tuple-probe']).toBe(pluginPath)
  expect(componentConfig.thirdPartyComponents.has('tuple-probe')).toBe(true)

  ctx.collectNativeComponents({ ...page, isNative: true, config: { usingComponents: { 'native-probe': pluginPath } } })
  expect(componentConfig.thirdPartyComponents.has('native-probe')).toBe(false)
  expect(warn).not.toHaveBeenCalled()
})
