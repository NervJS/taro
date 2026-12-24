const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const cppPath = 'library/src/main/cpp'
// A failed publish can leave all three tags in place. Only release tooling
// outside the shipped packages may differ from the tagged source on retry.
const retryFiles = new Set([
  '.github/workflows/publish.yml',
  'scripts/check-release-refs.js',
  'scripts/__tests__/check-release-refs.test.js',
  'packages/taro-platform-harmony-cpp/scripts/ohpm-publish.ts',
  'packages/taro-platform-harmony-cpp/__tests__/ohpm-publish.test.js'
])

function git (cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trimEnd()
}

function remoteTag (cwd, version) {
  if (git(cwd, 'rev-parse', '--show-prefix')) throw new Error('Expected repository root at ' + cwd)
  const ref = 'refs/tags/v' + version
  const result = spawnSync('git', ['ls-remote', '--exit-code', 'origin', ref, ref + '^{}'], { cwd, encoding: 'utf8' })
  if (result.status === 2) return null
  if (result.status !== 0) throw new Error('Remote tag lookup failed in ' + cwd)
  const refs = new Map(result.stdout.trim().split('\n').map(line => {
    const [sha, name] = line.split('\t')
    return [name, sha]
  }))
  const target = refs.get(ref + '^{}') || refs.get(ref)
  if (!target || !/^[0-9a-f]{40}$/.test(target)) throw new Error('Invalid remote tag ' + ref)
  return target
}

function checkTaro (cwd, version) {
  const target = remoteTag(cwd, version)
  if (!target) return false
  const head = git(cwd, 'rev-parse', 'HEAD')
  if (head !== target) {
    const isAncestor = () => spawnSync('git', ['merge-base', '--is-ancestor', target, head], { cwd }).status === 0
    if (!isAncestor() && git(cwd, 'rev-parse', '--is-shallow-repository') === 'true') {
      git(cwd, 'fetch', '--no-tags', '--unshallow', 'origin', head)
    }
    if (!isAncestor()) throw new Error('Taro tag is not an ancestor of HEAD')
    const changes = git(cwd, 'diff', '--no-renames', '--name-only', '-z', target, head).split('\0')
    if (changes.some(file => file && !retryFiles.has(file))) throw new Error('Unexpected changes since Taro tag')
  }
  if (JSON.parse(git(cwd, 'show', target + ':package.json')).version !== version) {
    throw new Error('Taro tag version mismatch')
  }
  return true
}

function checkHarmony (cwd, version, reuseTaro) {
  const harmony = remoteTag(cwd, version)
  const cppDir = path.join(cwd, cppPath)
  const cpp = remoteTag(cppDir, version)
  if (reuseTaro && !harmony) throw new Error('Harmony tag missing for existing Taro tag')
  if (harmony) {
    if (harmony !== git(cwd, 'rev-parse', 'HEAD')) throw new Error('Harmony tag mismatch')
    if (!cpp || cpp !== git(cwd, 'rev-parse', 'HEAD:' + cppPath) || cpp !== git(cppDir, 'rev-parse', 'HEAD')) {
      throw new Error('C++ tag does not match the Harmony submodule')
    }
    const pkg = JSON.parse(git(cwd, 'show', 'HEAD:library/oh-package.json5'))
    if (pkg.name !== '@taro-oh/library' || pkg.version !== version) throw new Error('Harmony library version mismatch')
  } else {
    git(cppDir, 'fetch', '--no-tags', 'origin', 'main')
    const main = git(cppDir, 'rev-parse', 'FETCH_HEAD')
    if (cpp && cpp !== main) throw new Error('C++ tag does not match main')
    git(cppDir, 'checkout', '--detach', main)
  }
  return { harmony: Boolean(harmony), cpp: Boolean(cpp) }
}

if (require.main === module) {
  const { CURRENT_VERSION: version, GITHUB_OUTPUT: output, REUSE_TARO: reuse } = process.env
  if (!version || version !== require('../package.json').version) throw new Error('Unexpected release version')
  const mode = process.argv[2]
  let plan
  if (mode === 'taro') {
    plan = { taro: checkTaro(process.cwd(), version) }
  } else if (mode === 'harmony' && ['true', 'false'].includes(reuse)) {
    plan = checkHarmony(path.resolve('packages/taro-platform-harmony-cpp/harmony_project'), version, reuse === 'true')
  } else {
    throw new Error('Missing release tag check inputs')
  }
  for (const [name, exists] of Object.entries(plan)) {
    fs.appendFileSync(output, 'reuse_' + name + '=' + exists + '\n')
    process.stdout.write(name + ' v' + version + (exists ? ' verified, reusing tag' : ' not yet tagged') + '\n')
  }
}

module.exports = { checkTaro, checkHarmony }
