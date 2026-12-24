const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

const root = path.resolve(__dirname, '..')
const expectPath = execFileSync('which', ['expect'], { encoding: 'utf8' }).trim()
const beta = '4.4.0-beta.7'
const dummy = 'fixture-only'

function createHar (dir, file, version, mode) {
  const pkg = path.join(dir, 'package')
  fs.mkdirSync(pkg)
  const manifest = {
    name: '@taro-oh/library',
    version,
    author: 'Taro Team',
    license: 'MIT',
    dependencies: { 'libTaroHarmonyLibrary.so': 'file:./src/main/cpp/types/taro-native-node' }
  }
  if (mode === 'wrong-version') manifest.version = '4.4.0-beta.6'
  fs.writeFileSync(path.join(pkg, 'oh-package.json5'), JSON.stringify(manifest))
  for (const name of ['README.md', 'LICENSE', 'CHANGELOG.md', 'Index.js']) {
    fs.writeFileSync(path.join(pkg, name), mode === 'empty-readme' && name === 'README.md' ? '' : name)
  }
  execFileSync('tar', ['-czf', file, '-C', dir, 'package'])
}

// Use a real PTY but never inherit the developer's PATH, home or credentials.
function run (t, mode, { version = beta, code = dummy, args = ['--', code], har = true, fromEnv = false } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ohpm-test-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.mkdirSync(path.join(dir, 'scripts'))
  fs.mkdirSync(path.join(dir, 'src/utils'), { recursive: true })
  for (const name of ['src/utils/constant.ts', 'scripts/ohpm-publish.ts']) {
    fs.copyFileSync(path.join(root, name), path.join(dir, name))
  }
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }))
  const file = path.join(dir, 'static', '@taro-oh', 'library-' + version + '.har')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (har) createHar(dir, file, version, mode)
  const original = har && fs.readFileSync(file)
  fs.symlinkSync(process.execPath, path.join(bin, 'node'))
  for (const name of ['tar', 'gzip']) {
    fs.symlinkSync(execFileSync('which', [name], { encoding: 'utf8' }).trim(), path.join(bin, name))
  }
  // Compress only Expect's timers, without adding a production test switch.
  fs.writeFileSync(path.join(bin, 'expect'), `#!/usr/bin/env node
const args = process.argv.slice(2)
// Expect rounds to seconds. One-second deadlines can expire at a clock boundary.
const deadlines = { 120: 3, 10: 2, 300: process.env.MODE === 'slow' ? 6 : 2 }
const input = require('node:fs').readFileSync(0, 'utf8').replace(/set timeout ([0-9]+)/g, (_, seconds) =>
  'set timeout ' + deadlines[seconds])
const result = require('node:child_process').spawnSync(${JSON.stringify(expectPath)}, args, { input, stdio: ['pipe', 'inherit', 'inherit'] })
process.exit(result.status ?? 1)
`, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'ohpm'), `#!/usr/bin/env node
const fs = require('node:fs')
const { HOME, MODE, INPUT } = process.env
const args = process.argv.slice(2)
fs.appendFileSync(HOME + '/calls', JSON.stringify(args) + '\\n')
if (MODE === 'missing') fs.renameSync(process.argv[1], process.argv[1] + '.disabled')
if (args[0] === 'config') process.exit(MODE === 'config' ? 8 : 0)
fs.copyFileSync(args[3], HOME + '/submitted.har')
if (MODE === 'diagnostic-early') {
  process.stderr.write('ohpm ERROR: Invalid package version\\n')
  process.exit(19)
}
if (MODE === 'premature') process.exit(0)
if (MODE === 'early') process.exit(17)
if (MODE === 'signal') process.kill(process.pid, 'SIGTERM')
if (MODE === 'silent') setInterval(() => {}, 500)
else {
  process.stdin.setRawMode(true)
  const prompt = 'what is your passphrase of the private key: '
  process.stdout.write(prompt.slice(0, 18))
  setTimeout(() => process.stdout.write(prompt.slice(18)), 20)
  process.stdin.on('data', chunk => {
    if (chunk.toString() === INPUT) {
      if (MODE !== 'no-mask') setTimeout(() => process.stdout.write('*'), 300)
      return
    }
    if (chunk.toString() !== '\\r') process.exit(22)
    if (MODE === 'repeat') return process.stdout.write(prompt)
    if (MODE === 'stall') return
    if (MODE === 'slow') return setTimeout(() => process.exit(0), 3500)
    if (MODE === 'tag-conflict') {
      process.stderr.write('\\r\\nohpm ERROR: HttpCode 400 Tag already exists\\n')
      process.exit(1)
    }
    if (MODE === 'validation') {
      process.stderr.write([
        '\\r\\nohpm \\u001b[91mERROR: \\u001b[39mHttpCode 400 Multiple OHPM package validation errors:',
        '1. Missing author url or author email',
        '\\t- Invalid repository in oh-package.json5',
        'OHPM package metadata is incomplete',
        'The URL of the repository must start with https',
        '2. Authorization: Bearer fake-auth',
        '3. ::warning::untrusted',
        '4. https://example.org/?value=hidden-query',
        '5. ' + INPUT,
        'ohpm INFO: unrelated info',
        'unrelated continuation',
        'ohpm ERROR: Publish failed',
        '6. unrelated trailing output'
      ].join('\\r\\n') + '\\n')
      process.exit(1)
    }
    if (MODE === 'diagnostic') {
      process.stderr.write('\\r\\nohpm \\u001b[91mERROR: \\u001b[39m403 Forbidden: package permission denied\\n')
      process.stderr.write('ohpm ERROR: Authorization: Bearer secret-auth\\n')
      process.stderr.write('ohpm ERROR: --publish_id=' + INPUT + ' token=hidden-value\\n')
      process.stderr.write('ohpm ERROR: https://example.org/api?secret=signed-url\\n')
      process.stderr.write('ohpm ERROR: ::warning::untrusted\\n')
      process.stderr.write('ohpm ERROR: ' + INPUT + '\\n')
      process.stderr.write('ohpm ERROR: request failed with E403\\n')
      process.stderr.write('internal debug secret-debug\\n')
      process.exit(1)
    }
    process.stderr.write(INPUT)
    process.exit(MODE === 'failure' ? 23 : 0)
  })
}
`, { mode: 0o755 })
  const result = spawnSync(process.execPath, [
    '-r', require.resolve('ts-node/register/transpile-only'), 'scripts/ohpm-publish.ts', ...args
  ], {
    cwd: dir,
    env: {
      HOME: dir,
      PATH: bin,
      MODE: mode,
      INPUT: code,
      OHPM_PUBLISH_CODE: fromEnv ? code : undefined,
      TS_NODE_PROJECT: path.join(root, 'tsconfig.json')
    },
    encoding: 'utf8',
    timeout: 10000
  })
  assert.ifError(result.error)
  const log = result.stdout + result.stderr
  const calls = path.join(dir, 'calls')
  const commands = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  if (har) assert.deepEqual(fs.readFileSync(file), original)
  const submitted = path.join(dir, 'submitted.har')
  if (fs.existsSync(submitted)) {
    assert.equal(path.basename(commands[1][3]), path.basename(file))
    if (commands[1][3] !== file) assert.ok(!fs.existsSync(commands[1][3]), 'temporary HAR was not cleaned up')
  }
  return { status: result.status, commands, file: commands[1]?.[3], log, submitted }
}

for (const [mode, status] of [['early', 17], ['failure', 23], ['config', 8], ['signal', 1], ['repeat', 1], ['missing', 1], ['premature', 1]]) {
  test('propagates ' + mode, t => {
    const result = run(t, mode)
    assert.equal(result.status, status, result.log)
    assert.equal(result.commands.length, ['config', 'missing'].includes(mode) ? 1 : 2)
    assert.ok(!result.log.includes(dummy))
  })
}

for (const [mode, stage] of [['silent', 'prompt'], ['no-mask', 'input'], ['stall', 'completion']]) {
  test('times out at ' + stage, t => {
    const result = run(t, mode)
    assert.equal(result.status, 124, result.log)
    assert.match(result.log, new RegExp('timeout.*' + stage))
    assert.ok(!result.log.includes(dummy))
  })
}

test('allows a slow completion beyond the initial prompt deadline', t => {
  const result = run(t, 'slow')
  assert.equal(result.status, 0, result.log)
  assert.equal(result.commands.length, 2)
})

test('avoids the occupied OHPM beta tag and passes special characters literally without logging them', t => {
  const code = 'dummy$[x];"\\value'
  const result = run(t, 'success', { code })
  assert.equal(result.status, 0, result.log)
  assert.deepEqual(result.commands[1], ['publish', '--publish_id', code, result.file, '--tag', 'taro-4.4.0-beta.7'])
  assert.ok(!result.log.includes('dummy'))
})

test('uses distinct OHPM tags for subsequent prereleases and patches', t => {
  for (const version of ['4.4.0-beta.8', '4.4.0-beta.7-patch.1', '4.4.0-alpha.1']) {
    const result = run(t, 'success', { version, args: [], fromEnv: true })
    assert.equal(result.status, 0, result.log)
    assert.deepEqual(result.commands[1], ['publish', '--publish_id', dummy, result.file, '--tag', 'taro-' + version])
  }
})

test('a conflict on the version-specific tag still blocks publication without retrying', t => {
  const result = run(t, 'tag-conflict')
  assert.equal(result.status, 1, result.log)
  assert.match(result.log, /HttpCode 400 Tag already exists/)
  assert.equal(result.commands.length, 2)
})

test('retains multiline OHPM validation details without exposing sensitive or unrelated output', t => {
  const result = run(t, 'validation')
  assert.equal(result.status, 1, result.log)
  assert.match(result.log, /HttpCode 400 Multiple OHPM package validation errors/)
  assert.match(result.log, /Missing author url or author email/)
  assert.match(result.log, /Invalid repository in oh-package.json5/)
  assert.match(result.log, /OHPM package metadata is incomplete/)
  assert.match(result.log, /The URL of the repository must start with https/)
  assert.match(result.log, /Publish failed/)
  assert.doesNotMatch(result.log, /fixture-only|fake-auth|::warning::|hidden-query|unrelated/)
})

test('supplies contact and repository metadata only in the OHPM copy of the HAR', t => {
  const result = run(t, 'success', { args: [], fromEnv: true })
  assert.equal(result.status, 0, result.log)
  const read = name => execFileSync('tar', ['-xOzf', result.submitted, 'package/' + name], { encoding: 'utf8' })
  const manifest = JSON.parse(read('oh-package.json5'))
  assert.equal(manifest.version, beta)
  assert.equal(manifest.name, '@taro-oh/library')
  assert.equal(manifest.author.name, 'Taro Team')
  assert.match(manifest.author.url, /^https:\/\//)
  assert.equal(manifest.author.email, 'taro@jd.com')
  assert.equal(manifest.repository, 'https://github.com/NervJS/taro-harmony-project')
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.dependencies['libTaroHarmonyLibrary.so'], 'file:./src/main/cpp/types/taro-native-node')
  assert.equal(read('Index.js'), 'Index.js')
})

test('rejects mismatched versions and empty required documents before invoking OHPM', t => {
  for (const mode of ['wrong-version', 'empty-readme']) {
    const result = run(t, mode)
    assert.equal(result.status, 1, result.log)
    assert.deepEqual(result.commands, [])
    assert.match(result.log, mode === 'wrong-version' ? /version/ : /README.md/)
  }
})

test('does not attach a tag to a stable version', t => {
  const result = run(t, 'success', { version: '4.4.0' })
  assert.equal(result.status, 0, result.log)
  assert.deepEqual(result.commands[1], ['publish', '--publish_id', dummy, result.file])
  assert.ok(!result.log.includes(dummy))
})

test('rejects missing arguments, control characters and missing HAR before invoking OHPM', t => {
  for (const options of [{ args: [] }, { code: 'bad\ninput' }, { har: false }]) {
    const result = run(t, 'success', options)
    assert.equal(result.status, 1, result.log)
    assert.deepEqual(result.commands, [])
  }
})

test('keeps actionable OHPM errors and hides credentials, URLs and runner commands', t => {
  const result = run(t, 'diagnostic', { args: [], fromEnv: true })
  assert.equal(result.status, 1)
  assert.match(result.log, /exit 1 during completion/)
  assert.match(result.log, /403 Forbidden: package permission denied/)
  assert.match(result.log, /request failed with E403/)
  assert.doesNotMatch(result.log, /fixture-only|secret-auth|hidden-value|signed-url|::warning::|secret-debug/)
})

test('also reports a rejection before the password prompt', t => {
  const result = run(t, 'diagnostic-early')
  assert.equal(result.status, 19)
  assert.match(result.log, /exit 19 during prompt/)
  assert.match(result.log, /Invalid package version/)
})
