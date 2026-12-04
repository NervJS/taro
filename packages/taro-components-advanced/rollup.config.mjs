import { readFileSync } from 'node:fs'
import path from 'node:path'

import commonjs from '@rollup/plugin-commonjs'
import resolve from '@rollup/plugin-node-resolve'
import ts from '@rollup/plugin-typescript'
import externals from 'rollup-plugin-node-externals'
import postcss from 'rollup-plugin-postcss'

function importExtractedStyles () {
  return {
    name: 'import-extracted-styles',
    renderChunk (code, chunk) {
      if (!chunk.facadeModuleId?.endsWith('.css')) return null

      // Keep the extracted CSS reachable from the component's style import.
      const stylesheet = path.posix.relative(path.posix.dirname(chunk.fileName), 'index.css')
      const specifier = stylesheet.startsWith('.') ? stylesheet : `./${stylesheet}`
      return { code: `${code}\nimport ${JSON.stringify(specifier)};\n`, map: null }
    },
  }
}

function preserveStyles () {
  return {
    name: 'preserve-styles',
    resolveId (source, importer) {
      if (!importer || !source.startsWith('.') || !source.endsWith('.css')) return null

      const stylesheet = path.resolve(path.dirname(importer), source)
      this.addWatchFile(stylesheet)
      this.emitFile({
        type: 'asset',
        fileName: path.relative('src', stylesheet).split(path.sep).join('/'),
        source: readFileSync(stylesheet),
      })
      return { id: stylesheet, external: 'relative' }
    },
  }
}

function createConfig (dir, stylePlugins) {
  return {
    input: [
      'src/index.ts',
      'src/components/index.ts',
      'src/components/virtual-list/index.ts',
      'src/components/virtual-list/react/index.ts',
      'src/components/virtual-list/vue/index.ts',
      'src/components/virtual-waterfall/index.ts',
      'src/components/virtual-waterfall/react/index.ts',
      'src/components/virtual-waterfall/vue/index.ts',
    ],
    output: {
      dir,
      exports: 'named',
      preserveModules: true,
      preserveModulesRoot: 'src',
      sourcemap: true,
    },
    treeshake: false,
    plugins: [
      externals({
        deps: true,
        devDeps: false,
        include: ['react', 'react-dom', 'vue'],
      }),
      resolve({
        preferBuiltins: false,
        mainFields: ['browser', 'module', 'jsnext:main', 'main'],
      }),
      ts({ compilerOptions: { outDir: dir, declarationDir: dir } }),
      commonjs(),
      ...stylePlugins,
    ],
  }
}

export default [
  createConfig('dist', [
    postcss({ extract: path.resolve('dist/index.css'), minimize: true }),
    importExtractedStyles(),
  ]),
  createConfig('dist/original', [preserveStyles()]),
]
