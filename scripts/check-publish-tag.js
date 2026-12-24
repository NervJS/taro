const fs = require('node:fs')
const { discoverPackages } = require('./check-node-engines')

function getPublishTag (version, subject, event) {
  const release = /^(\d+)\.\d+\.\d+(?:-([a-z][a-z0-9-]*)\.\d+(?:-patch\.\d+)?)?$/.exec(version)
  if (!release) throw new Error('Unsupported release version')
  const [, major, channel] = release
  const title = `chore(release): publish ${version}`

  // A merged stable release normally has a squash suffix, e.g. "(#19652)".
  if (event === 'pull_request') {
    if (channel || subject.replace(/ \(#\d+\)$/, '') !== title) {
      throw new Error('Only a matching stable release can use the merged PR path')
    }
    return 'latest'
  }

  const match = /^(.*?) --tag=([a-z][a-z0-9-]*)$/.exec(subject)
  if (event !== 'push' || !match || match[1] !== title) {
    throw new Error(`Expected "${title} --tag=<tag>" with no extra arguments`)
  }
  const tag = match[2]
  const expected = channel || 'latest'
  // Keep the legacy 3.x namespace, never accept a second channel for Beta.
  const legacy = major === '3' && channel !== 'beta' && tag === `v3-${expected}`
  if (tag !== expected && !legacy) throw new Error(`Expected --tag=${expected} for ${version}`)
  return tag
}

function checkRelease () {
  const { COMMIT_MESSAGE: subject, GITHUB_EVENT_NAME: event, PR_MERGED, MOCK_PUBLISH } = process.env
  if (MOCK_PUBLISH === 'true' || !subject.startsWith('chore(release):') || subject.includes('--skip')) return
  if (event === 'pull_request' && PR_MERGED !== 'true') return

  const { packages } = discoverPackages(process.cwd())
  const { version } = packages.find(pkg => pkg.group === 'root')
  const tag = getPublishTag(version, subject, event)
  const publishable = packages.filter(pkg => !pkg.private)
  if (!publishable.length) throw new Error('No publishable packages found')
  for (const pkg of publishable) {
    if (pkg.version !== version) throw new Error(`${pkg.name} does not match release ${version}`)
    if (pkg.manifest.tag != null || pkg.manifest.publishConfig?.tag != null) {
      throw new Error(`${pkg.name} must not override the release tag`)
    }
  }
  return tag
}

let tag
try {
  tag = checkRelease()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
const output = tag ? `ABORT=false\nPUBLISH_TAG=${tag}\n` : 'ABORT=true\n'
fs.appendFileSync(process.env.GITHUB_OUTPUT, output)
console.log(`Final ABORT value: ${!tag}`) // eslint-disable-line no-console
