import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import test from 'ava'

// The stub models Corepack's directory-dependent selection with a POSIX executable.
const testPnpm = process.platform === 'win32' ? test.skip : test
const binding = fileURLToPath(new URL('../binding.js', import.meta.url))
const templateRoot = fileURLToPath(new URL('../../../packages/taro-cli', import.meta.url))

function createProject (t, callerVersion, targetVersion, autoInstall = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'taro-pnpm-'))
  t.teardown(() => rmSync(cwd, { recursive: true, force: true }))
  const projectRoot = join(cwd, 'target')
  mkdirSync(projectRoot)
  writeFileSync(join(cwd, 'version'), callerVersion)
  writeFileSync(join(projectRoot, 'version'), targetVersion)
  writeFileSync(join(cwd, 'pnpm'), `#!/bin/sh
    echo "$1" >> "$CALL_LOG"
    [ "$1" = "--version" ] || exit 2
    if [ -f version ]; then version=$(cat version); else version=$(cat ../version); fi
    if [ "$version" = "fail" ]; then echo "Corepack refused pnpm" >&2; exit 1; fi
    echo "$version"
  `, { mode: 0o755 })

  const options = {
    projectRoot,
    projectName: 'demo',
    templateRoot,
    template: 'default',
    autoInstall,
    npm: 'Pnpm',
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
    require(process.argv[2]).createProject(options, handler).catch(error => {
      console.error(error.message)
      process.exitCode = 1
    })
  `, JSON.stringify(options), binding], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    env: { ...process.env, PATH: cwd + delimiter + process.env.PATH, CALL_LOG: log }
  })
  if (result.error) throw result.error
  t.is(readFileSync(log, 'utf8'), '--version\n')
  return { ...result, project: join(projectRoot, 'demo') }
}

function checkProject (t, result, workspace) {
  t.is(result.status, 0, result.stderr || result.stdout)
  t.is(existsSync(join(result.project, 'pnpm-workspace.yaml')), workspace)
  const manifest = JSON.parse(readFileSync(join(result.project, 'package.json'), 'utf8'))
  if (workspace) t.false('pnpm' in manifest)
  else t.is(manifest.pnpm.overrides['flat-cache@^6.1.13'], '6.1.13')
}

testPnpm('pnpm 10 target keeps package.json overrides when launched from pnpm 12', t => {
  checkProject(t, createProject(t, '12.0.0', '10.0.0'), false)
})

testPnpm('pnpm 12 target gets workspace settings when launched from pnpm 10', t => {
  checkProject(t, createProject(t, '10.0.0', '12.0.0'), true)
})

testPnpm('without auto-install a failed version probe warns and still generates the project', t => {
  const result = createProject(t, 'fail', 'fail')
  checkProject(t, result, false)
  t.regex(result.stderr, /Corepack refused pnpm/)
})

testPnpm('with auto-install a failed version probe stops before installing', t => {
  const result = createProject(t, 'fail', 'fail', true)
  t.is(result.status, 1)
  t.regex(result.stderr, /Corepack refused pnpm/)
  t.false(existsSync(join(result.project, 'package.json')))
})
