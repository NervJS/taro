const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

const { checkTaro, checkHarmony } = require('../check-release-refs')

const version = '4.4.0-beta.7'
const tag = 'v' + version
const cppPath = 'library/src/main/cpp'

// The only remote is a local test repository. No credentials or network.
function repo (t, directory = fs.mkdtempSync(path.join(os.tmpdir(), 'release-refs-'))) {
  fs.mkdirSync(directory, { recursive: true })
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: directory, encoding: 'utf8' }).trim()
  git('init', '-b', 'main')
  git('remote', 'add', 'origin', directory)
  function write (file, data) {
    const target = path.join(directory, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, data)
    git('add', file)
  }
  write('package.json', JSON.stringify({ version }))
  git('commit', '-qm', 'base')
  return { directory, git, write }
}

test('fresh Taro release, annotated tag and release-only retry', t => {
  const { directory, git, write } = repo(t)
  assert.equal(checkTaro(directory, version), false)
  git('tag', '-a', tag, '-m', tag)
  const original = git('rev-parse', 'HEAD')
  assert.equal(checkTaro(directory, version), true)
  write('.github/workflows/publish.yml', 'retry')
  git('commit', '-qm', 'workflow only')
  assert.equal(checkTaro(directory, version), true)
  assert.equal(git('rev-parse', tag + '^{}'), original)
  write('packages/taro/index.js', 'changed')
  git('commit', '-qm', 'different package contents')
  assert.throws(() => checkTaro(directory, version), /package|changes/i)
})

test('shallow release checkout can verify an ancestor, and a failed lookup blocks', t => {
  const { directory, git, write } = repo(t)
  git('tag', tag)
  write('packages/taro-platform-harmony-cpp/scripts/ohpm-publish.ts', 'logging only')
  git('commit', '-qm', 'retry')
  const clone = path.join(directory, 'clone')
  git('clone', '-q', '--depth=1', 'file://' + directory, clone)
  assert.equal(checkTaro(clone, version), true)
  git('remote', 'set-url', 'origin', path.join(directory, 'missing'))
  assert.throws(() => checkTaro(directory, version), /lookup/)
})

test('unrelated tag target is rejected even for an identical tree', t => {
  const { directory, git } = repo(t)
  git('tag', tag, git('commit-tree', 'HEAD^{tree}', '-m', 'unrelated'))
  assert.throws(() => checkTaro(directory, version), /ancestor/)
})

test('Harmony requires the right version, C++ tag and matching submodule commit', t => {
  const { directory, git, write } = repo(t)
  fs.mkdirSync(path.join(directory, cppPath), { recursive: true })
  assert.throws(() => checkHarmony(directory, version, false), /repository root/)
  const cpp = repo(t, path.join(directory, cppPath))
  git('update-index', '--add', '--cacheinfo', '160000', cpp.git('rev-parse', 'HEAD'), cppPath)
  write('library/oh-package.json5', JSON.stringify({ name: '@taro-oh/library', version }))
  git('commit', '-qm', 'library')
  assert.deepEqual(checkHarmony(directory, version, false), { harmony: false, cpp: false })
  assert.throws(() => checkHarmony(directory, version, true), /missing/)
  cpp.git('tag', tag)
  assert.deepEqual(checkHarmony(directory, version, false), { harmony: false, cpp: true })
  git('tag', '-a', tag, '-m', tag)
  assert.deepEqual(checkHarmony(directory, version, true), { harmony: true, cpp: true })
  cpp.git('commit', '--allow-empty', '-qm', 'drift')
  assert.throws(() => checkHarmony(directory, version, true), /C\+\+/)
  git('commit', '--allow-empty', '-qm', 'drift')
  assert.throws(() => checkHarmony(directory, version, true), /Harmony/)
})

test('a Harmony tag with missing C++ tag or incorrect manifest cannot be reused', t => {
  const { directory, git, write } = repo(t)
  const cpp = repo(t, path.join(directory, cppPath))
  git('update-index', '--add', '--cacheinfo', '160000', cpp.git('rev-parse', 'HEAD'), cppPath)
  write('library/oh-package.json5', JSON.stringify({ name: '@taro-oh/library', version: '4.4.0-beta.6' }))
  git('commit', '-qm', 'wrong version')
  git('tag', tag)
  assert.throws(() => checkHarmony(directory, version, true), /C\+\+/)
  cpp.git('tag', tag)
  assert.throws(() => checkHarmony(directory, version, true), /version/)
})

test('workflow reuses all three tags and only rebuilds the tagged HAR on retry', t => {
  const workflow = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/publish.yml'), 'utf8')
  assert.match(workflow, /Create Git Tag\s+if: .*reuse_taro == 'false'/)
  assert.match(workflow, /OHPM_PUBLISH_CODE: \$\{\{ secrets.OHPM_PUBLISH_CODE \}\}/)
  assert.doesNotMatch(workflow, /ohpm-publish --|cancel-action@/)
  const start = workflow.indexOf('          cd packages/taro-platform-harmony-cpp\n')
  const end = workflow.indexOf('        shell: bash', start)
  assert.ok(start > 0 && end > start)
  const script = workflow.slice(start, end)
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'harmony-retry-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const plugin = path.join(cwd, 'packages/taro-platform-harmony-cpp')
  fs.mkdirSync(path.join(plugin, 'harmony_project'), { recursive: true })
  // Only expose fixture commands. Any attempt to commit, tag, push or regenerate must fail.
  for (const tool of ['mkdir', 'cmp', 'cp']) {
    fs.symlinkSync(fs.existsSync('/bin/' + tool) ? '/bin/' + tool : '/usr/bin/' + tool, path.join(cwd, tool))
  }
  fs.writeFileSync(path.join(cwd, 'hvigorw'), `#!/bin/bash
set -e
mkdir -p library/build/default/outputs/default
echo fixture > library/build/default/outputs/default/library.har
`, { mode: 0o755 })
  const env = { PATH: cwd, REUSE_HARMONY: 'true', REUSE_CPP: 'true', CURRENT_VERSION: version }
  execFileSync('/bin/bash', ['-e', '-c', script], { cwd, env })
  assert.equal(fs.readFileSync(path.join(plugin, 'static/@taro-oh/library-' + version + '.har'), 'utf8'), 'fixture\n')
})
