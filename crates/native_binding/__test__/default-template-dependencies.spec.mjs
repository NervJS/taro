import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import test from 'ava'

import binding from '../binding.js'

const { CompilerType, Creator, FrameworkType } = binding
const packagesDir = fileURLToPath(new URL('../../../packages/', import.meta.url))

async function renderManifest (assert, framework, compiler) {
  const destination = await mkdtemp(join(tmpdir(), 'taro-default-template-'))
  assert.teardown(() => rm(destination, { recursive: true, force: true }))

  const creator = new Creator(join(packagesDir, 'taro-cli'), destination)
  await creator.createFileFromTemplate('default', 'package.json.tmpl', 'package.json', {
    template: 'default',
    projectName: 'demo',
    framework,
    compiler,
    typescript: true,
    platforms: ['h5', 'weapp']
  })
  return JSON.parse(await readFile(join(destination, 'package.json'), 'utf8'))
}

for (const compiler of [CompilerType.Webpack5, CompilerType.Vite]) {
  test(`React + ${compiler} pins lint dependencies for Node 20.19.0`, async assert => {
    const manifest = await renderManifest(assert, FrameworkType.React, compiler)

    assert.is(manifest.devDependencies.stylelint, '16.25.0')
    assert.is(manifest.overrides?.['flat-cache@^6.1.13'], '6.1.13')
    assert.is(manifest.pnpm?.overrides?.['flat-cache@^6.1.13'], '6.1.13')
    assert.false('solid-js' in manifest.dependencies)
  })
}

test('components-react makes solid-js optional for React consumers', async assert => {
  const manifestPath = join(packagesDir, 'taro-components-react', 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))

  assert.true(manifest.peerDependenciesMeta?.['solid-js']?.optional)
})

test('the Solid template still installs solid-js directly', async assert => {
  const manifest = await renderManifest(assert, FrameworkType.Solid, CompilerType.Webpack5)

  assert.truthy(manifest.dependencies['solid-js'])
})
