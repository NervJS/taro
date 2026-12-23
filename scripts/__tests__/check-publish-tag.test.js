const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

const guard = path.resolve(__dirname, '../check-publish-tag.js')
const beta = '4.4.0-beta.7'
const title = `chore(release): publish ${beta}`

// Exercise only the gate. No registry client, git remote or CI credentials.
function check (t, message, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taro-tag-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const version = options.version || beta
  const pkg = path.join(dir, 'packages/runner')
  const output = path.join(dir, 'outputs')
  fs.mkdirSync(pkg, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ private: true, version }))
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'runner', version, ...options.manifest }))
  const result = spawnSync(process.execPath, [guard], {
    cwd: dir,
    env: {
      GITHUB_OUTPUT: output,
      GITHUB_EVENT_NAME: options.event || 'push',
      PR_MERGED: String(options.merged || false),
      COMMIT_MESSAGE: message,
      MOCK_PUBLISH: String(options.mock || false)
    },
    encoding: 'utf8'
  })
  assert.ifError(result.error)
  const abort = !options.tag
  assert.equal(result.status, options.invalid ? 1 : 0, result.stderr)
  assert.match(result.stdout, new RegExp('Final ABORT value: ' + abort))
  const lines = fs.readFileSync(output, 'utf8').trim().split('\n')
  assert.deepEqual(lines, abort ? ['ABORT=true'] : ['ABORT=false', 'PUBLISH_TAG=' + options.tag])
}

test('accepts exactly one beta tag on a matching push', t => {
  check(t, title + ' --tag=beta', { tag: 'beta' })
})

for (const suffix of [
  '--tag=latest', '--tag=alpha', '--tag=Beta', '--tag=beta2', '--tag=',
  '--tag=beta --tag=beta', '--tag=beta --tag=latest', '--tag=latest --tag=beta',
  '--tag=beta -t latest', '--tag=beta --access=public', '--tag beta', '--tag==beta', ''
]) {
  test('blocks ' + (suffix || 'missing tag'), t => {
    check(t, (title + ' ' + suffix).trim(), { invalid: true })
  })
}

test('blocks malformed titles, mismatched versions and beta on a stable version', t => {
  check(t, 'chore(release): not-a-release --tag=beta', { invalid: true })
  check(t, 'chore(release): publish 4.4.0-beta.6 --tag=beta', { invalid: true })
  check(t, 'chore(release): publish 4.4.0 --tag=latest', { invalid: true })
  check(t, 'chore(release): publish 4.4.0 --tag=beta', { version: '4.4.0', invalid: true })
})

test('blocks stale package versions and package-level tag overrides', t => {
  for (const manifest of [{ version: '4.3.3' }, { tag: 'latest' }, { publishConfig: { tag: 'latest' } }]) {
    check(t, title + ' --tag=beta', { manifest, invalid: true })
  }
})

test('a merged PR can only select latest for a stable version', t => {
  const pr = { event: 'pull_request', merged: true }
  check(t, title + ' (#123)', { ...pr, invalid: true })
  check(t, title + ' --tag=beta', { ...pr, invalid: true })
  check(t, 'chore(release): publish 4.4.0 (#123)', { ...pr, version: '4.4.0', tag: 'latest' })
})

test('keeps alpha and stable push tags explicit', t => {
  check(t, 'chore(release): publish 4.4.0-alpha.1 --tag=alpha', { version: '4.4.0-alpha.1', tag: 'alpha' })
  check(t, 'chore(release): publish 4.4.0 --tag=latest', { version: '4.4.0', tag: 'latest' })
  check(t, 'chore(release): publish 3.6.0 --tag=v3-latest', { version: '3.6.0', tag: 'v3-latest' })
})

test('skips ordinary commits, --skip, unmerged PRs and mock runs', t => {
  check(t, 'fix(cli): ordinary change')
  check(t, title + ' --tag=beta --skip')
  check(t, title, { event: 'pull_request' })
  check(t, title + ' --tag=beta', { mock: true })
})

test('Rspack opts into public access without pinning a dist-tag', () => {
  const runner = require('../../packages/taro-rspack-runner/package.json')
  assert.equal(runner.publishConfig?.access, 'public')
  assert.equal(runner.publishConfig.tag, undefined)
  assert.equal(runner.tag, undefined)
  assert.notEqual(runner.private, true)
})

test('the workflow passes a required validated tag to a single npm publish path', () => {
  const workflow = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/publish.yml'), 'utf8')
  assert.doesNotMatch(workflow, /PUBLISH_PARAMS/)
  assert.match(workflow, /PUBLISH_TAG: \$\{\{ steps\.guard\.outputs\.PUBLISH_TAG \}\}/)
  assert.match(workflow, /PUBLISH_TAG: \$\{\{ needs\.need-publish\.outputs\.PUBLISH_TAG \}\}/)
  const commands = workflow.match(/pnpm publish\b.*/g) || []
  assert.equal(commands.length, 1)
  assert.match(commands[0], / --tag="\$\{PUBLISH_TAG:\?[^}]+\}"$/)
})
