import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import test from 'ava'

const windows = process.platform === 'win32'
const binding = fileURLToPath(new URL('../binding.js', import.meta.url))
const templateRoot = fileURLToPath(new URL('../../../packages/taro-cli', import.meta.url))
const workspaceFile = 'pnpm-workspace.yaml'

function outsideWorkspace (dir) {
  let current = realpathSync(dir)
  while (!existsSync(join(current, workspaceFile))) {
    const parent = dirname(current)
    if (parent === current) return true
    current = parent
  }
  return false
}

function createFixture (t) {
  // TMPDIR may itself be inside a checkout with a pnpm workspace.
  const base = [tmpdir(), windows ? homedir() : '/tmp'].find(outsideWorkspace)
  if (!base) throw new Error('No temporary directory outside a pnpm workspace')
  const cwd = mkdtempSync(join(base, 'taro-pnpm-'))
  t.teardown(() => rmSync(cwd, { recursive: true, force: true }))
  const projectRoot = join(cwd, 'target')
  mkdirSync(projectRoot)
  return { cwd, projectRoot, project: join(projectRoot, 'demo') }
}

function stubPnpm (cwd) {
  const command = windows ? '@echo off\r\n"%NODE_BIN%" "%~dp0probe.cjs" %1\r\n' : '#!/bin/sh\nexec "$NODE_BIN" "$STUB" "$1"\n'
  writeFileSync(join(cwd, windows ? 'pnpm.cmd' : 'pnpm'), command, { mode: 0o755 })
  writeFileSync(join(cwd, 'probe.cjs'), `
    const fs = require('node:fs')
    const arg = process.argv[2]
    const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'))
    const manager = manifest.packageManager || JSON.parse(fs.readFileSync('../package.json', 'utf8')).packageManager
    const version = manager.split('@')[1]
    fs.appendFileSync(process.env.CALL_LOG, arg + ' ' + version + '\\n')
    if (arg === 'install') process.exit(process.env.COREPACK_ENABLE_AUTO_PIN === '1' ? 0 : 2)
    if (arg !== '--version') process.exit(2)
    if (process.env.COREPACK_ENABLE_AUTO_PIN !== '0') fs.writeFileSync('auto-pinned', version)
    if (version === 'fail') { console.error('Corepack refused pnpm'); process.exit(1) }
    console.log(version)
  `)
}

function pinPnpm (dir, version) {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ packageManager: 'pnpm@' + version }))
}

function createProject (fixture, { caller = '10.0.0', target = '12.0.0', autoInstall = false, npm = 'Pnpm', handlers = true } = {}) {
  const { cwd, projectRoot, project } = fixture
  pinPnpm(cwd, caller)
  pinPnpm(projectRoot, target)
  const bin = join(cwd, 'tools')
  mkdirSync(bin)
  stubPnpm(bin)
  const options = {
    projectRoot,
    projectName: 'demo',
    templateRoot,
    template: 'default',
    autoInstall,
    npm,
    compiler: 'Webpack5',
    framework: 'React',
    typescript: true,
    platforms: ['weapp'],
    css: 'None',
    period: 'CreateAPP',
    version: '4.4.0'
  }
  // Binding initialization changes cwd during git init. Keep each case in its own process.
  const log = join(cwd, 'calls')
  const result = spawnSync(process.execPath, ['-e', `
    const options = JSON.parse(process.argv[1])
    const { handler } = require(options.templateRoot + '/templates/default/template_creator')
    require(process.argv[2]).createProject(options, process.argv[3] === 'true' ? handler : {}).catch(error => {
      console.error(error.message)
      process.exitCode = 1
    })
  `, JSON.stringify(options), binding, String(handlers)], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    env: {
      ...process.env,
      PATH: (windows ? 'tools' : bin) + delimiter + process.env.PATH,
      COREPACK_ENABLE_AUTO_PIN: '1',
      CALL_LOG: log,
      NODE_BIN: process.execPath,
      STUB: join(bin, 'probe.cjs')
    }
  })
  if (result.error) throw result.error
  return { ...result, project, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] }
}

function checkProject (t, result, workspace) {
  t.is(result.status, 0, result.stderr || result.stdout)
  const yaml = join(result.project, workspaceFile)
  t.is(existsSync(yaml), workspace)
  const manifest = JSON.parse(readFileSync(join(result.project, 'package.json'), 'utf8'))
  if (workspace) {
    t.false('pnpm' in manifest)
    const entries = Object.entries(manifest.overrides).map(([selector, version]) => `  '${selector}': ${version}`)
    const contents = readFileSync(yaml, 'utf8').replace(/\r\n/g, '\n')
    t.true(contents.includes(['overrides:', ...entries].join('\n') + '\n'))
  } else {
    t.deepEqual(manifest.pnpm.overrides, manifest.overrides)
  }
}

test('pnpm 10 target keeps package.json overrides when launched from pnpm 12', t => {
  const result = createProject(createFixture(t), { caller: '12.0.0', target: '10.0.0' })
  checkProject(t, result, false)
  t.deepEqual(result.calls, ['--version 10.0.0'])
})

test('pnpm 12 target gets workspace settings when launched from pnpm 10', t => {
  const result = createProject(createFixture(t), { autoInstall: true })
  checkProject(t, result, true)
  t.deepEqual(result.calls, ['--version 12.0.0', 'install 12.0.0'])
  t.regex(result.stdout, /安装项目依赖成功/)
})

test('a version probe cannot auto-pin Corepack in the parent directory', t => {
  const fixture = createFixture(t)
  const result = createProject(fixture)
  checkProject(t, result, true)
  t.false(existsSync(join(fixture.projectRoot, 'auto-pinned')))
})

test('without auto-install a failed version probe warns and still generates the project', t => {
  const result = createProject(createFixture(t), { target: 'fail' })
  checkProject(t, result, false)
  t.regex(result.stderr, /Corepack refused pnpm/)
  t.deepEqual(result.calls, ['--version fail'])
})

test('with auto-install a failed version probe stops before installing', t => {
  const result = createProject(createFixture(t), { target: 'fail', autoInstall: true })
  t.is(result.status, 1)
  t.regex(result.stderr, /Corepack refused pnpm/)
  t.false(existsSync(join(result.project, 'package.json')))
  t.deepEqual(result.calls, ['--version fail'])
})

test('without handlers npm preserves an existing workspace file', t => {
  const fixture = createFixture(t)
  mkdirSync(fixture.project)
  const yaml = join(fixture.project, workspaceFile)
  const original = "packages: ['keep/*']\n"
  writeFileSync(yaml, original)
  const result = createProject(fixture, { npm: 'Npm', handlers: false })
  t.is(result.status, 0, result.stderr)
  t.is(readFileSync(yaml, 'utf8'), original)
  t.deepEqual(result.calls, [])
})

test('without handlers a parent workspace skips probing and nested workspace generation', t => {
  const fixture = createFixture(t)
  writeFileSync(join(fixture.cwd, workspaceFile), "packages: ['target/*']\n")
  const result = createProject(fixture, { handlers: false })
  checkProject(t, result, false)
  t.deepEqual(result.calls, [])
})

test('a linked project root inherits its real parent workspace', t => {
  const fixture = createFixture(t)
  const packages = join(fixture.projectRoot, 'packages')
  mkdirSync(packages)
  writeFileSync(join(fixture.projectRoot, workspaceFile), "packages: ['packages/*']\n")
  const link = join(fixture.cwd, 'linked')
  symlinkSync(packages, link, windows ? 'junction' : 'dir')
  const result = createProject({ ...fixture, projectRoot: link, project: join(link, 'demo') })
  checkProject(t, result, false)
  t.deepEqual(result.calls, [])
})

for (const [oldVersion, target] of [['10.0.0', '12.0.0'], ['12.0.0', '10.0.0']]) {
  test(`in-place init ignores the pnpm ${oldVersion} manifest being replaced`, t => {
    const fixture = createFixture(t)
    mkdirSync(fixture.project)
    pinPnpm(fixture.project, oldVersion)
    const result = createProject(fixture, { target, autoInstall: true })
    checkProject(t, result, target === '12.0.0')
    t.deepEqual(result.calls, ['--version ' + target, 'install ' + target])
  })
}
