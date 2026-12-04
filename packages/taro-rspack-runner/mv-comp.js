const fs = require('node:fs')
const path = require('node:path')

const srcDir = path.resolve(__dirname, 'src/template')
const distDir = path.resolve(__dirname, 'dist/template')

fs.mkdirSync(distDir, { recursive: true })

for (const name of ['comp', 'comp-new-blended', 'custom-wrapper']) {
  fs.copyFileSync(
    path.join(srcDir, `${name}.ts`),
    path.join(distDir, `${name}.js`)
  )
}
