import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import resolve from '@rollup/plugin-node-resolve'
import { rollup } from 'rollup'
import postcss from 'rollup-plugin-postcss'

import configs from '../rollup.config.mjs'

function fixture (t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'taro-flow-'))
  const original = process.cwd()
  t.after(() => {
    process.chdir(original)
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('cached Rollup builds still watch and emit CSS after CSS-only edits', async t => {
  const dir = fixture(t)
  process.chdir(dir)
  mkdirSync('src')
  writeFileSync('src/index.js', "import './flow-section.css'")
  const plugin = configs[1].plugins.find(plugin => plugin.name === 'preserve-styles')
  const css = path.resolve('src/flow-section.css')
  let cache
  for (const gap of [1, 2, 3]) {
    const source = `.section { column-gap: ${gap}px }`
    writeFileSync(css, source)
    const bundle = await rollup({ input: 'src/index.js', plugins: [plugin], cache })
    try {
      const { output } = await bundle.generate({ format: 'es', preserveModules: true, preserveModulesRoot: 'src' })
      assert.ok(bundle.watchFiles.includes(css))
      assert.equal(output.find(file => file.fileName === 'flow-section.css')?.source.toString(), source)
      cache = bundle.cache
    } finally {
      await bundle.close()
    }
  }
})

test('a standalone production build retains FlowSection CSS from the packed package', async t => {
  const dir = fixture(t)
  const pkg = '@tarojs/components-advanced'
  const target = path.join(dir, 'node_modules', pkg)
  mkdirSync(target, { recursive: true })
  const archive = path.join(dir, 'components.tgz')
  const pack = ['pack', '--out', archive]
  if (process.env.npm_execpath) execFileSync(process.execPath, [process.env.npm_execpath, ...pack])
  else execFileSync('pnpm', pack)
  execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', target])
  for (const entry of [pkg, pkg + '/dist/components/water-flow/index.js', pkg + '/dist/original/components/water-flow/index.js']) {
    const input = path.join(dir, 'app.js')
    writeFileSync(input, `import { FlowSection } from '${entry}'; console.log(FlowSection)`)
    const bundle = await rollup({
      input,
      external: id => !id.startsWith('.') && !path.isAbsolute(id) && id !== entry,
      plugins: [resolve(), postcss({ extract: true, minimize: true })]
    })
    try {
      const { output } = await bundle.generate({ file: path.join(dir, 'bundle.js'), format: 'es' })
      const css = output.find(file => file.fileName === 'bundle.css')
      assert.ok(css, `Missing CSS for ${entry}`)
      assert.match(css.source.toString(), /\.taro-water-flow-section\{[^}]*column-gap:var\(--taro-water-flow-column-gap,/)
    } finally {
      await bundle.close()
    }
  }
})
