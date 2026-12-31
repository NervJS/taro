import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

interface Release {
  version: string
  repository: string
  commit: string
  packages: string[]
  stable: boolean
  verify?: boolean
}

const npmRetryIntervalMs = 60_000
const npmMaxRetries = 15

function readTag (repo: string, tag: string): string {
  // An annotated tag has an extra peeled ref pointing to the commit.
  const ref = `refs/tags/${tag}`
  const output = execFileSync('git', ['ls-remote', '--tags', `https://github.com/${repo}.git`, ref, ref + '^{}'], { encoding: 'utf8' })
  const refs = new Map(output.trim().split('\n').map(line => {
    const [sha, name] = line.split('\t')
    return [name, sha]
  }))
  return refs.get(ref + '^{}') ?? refs.get(ref) ?? ''
}

async function metadata (url: string, request: (url: string) => Promise<Response>) {
  const response = await request(url)
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`)
  const body = await response.json()
  if (!body || typeof body !== 'object') throw new Error(`Invalid metadata from ${url}`)
  return body
}

function requestMetadata (url: string) {
  const headers: Record<string, string> = {}
  if (url.startsWith('https://api.github.com/') && process.env.GH_TOKEN) {
    headers.Authorization = 'Bearer ' + process.env.GH_TOKEN
  }
  return fetch(url, { headers, signal: AbortSignal.timeout(30000) })
}

async function missingNpmPackages (packages: string[], version: string, request: typeof requestMetadata) {
  const missing: string[] = []
  const batchSize = 8
  for (let index = 0; index < packages.length; index += batchSize) {
    await Promise.all(packages.slice(index, index + batchSize).map(async name => {
      const pkg = await metadata(`https://registry.npmjs.org/${name.replace('/', '%2f')}/${version}`, request)
      if (pkg && pkg.version !== version) throw new Error(`Unexpected npm metadata for ${name}`)
      if (!pkg) missing.push(name)
    }))
  }
  return missing
}

/** Only an entirely absent version is safe to publish. Never repair partial releases by overwriting tags. */
export async function checkRelease (
  release: Release,
  tagFor = readTag,
  request = requestMetadata,
  wait: (ms: number) => Promise<void> = delay
) {
  const { version, repository, commit, packages, stable } = release
  if (!packages.length) throw new Error('No publishable workspace packages found')
  const tag = 'v' + version
  const state = new Map<string, boolean>()
  const target = tagFor(repository, tag)
  state.set(repository, Boolean(target))
  for (const repo of ['NervJS/taro-harmony-project', 'NervJS/taro-harmony-capi-library']) {
    state.set(repo, Boolean(tagFor(repo, tag)))
  }

  const ohpm = await metadata('https://ohpm.openharmony.cn/ohpm/@taro-oh%2Flibrary', request)
  if (!ohpm?.versions || typeof ohpm.versions !== 'object') throw new Error('Cannot read OHPM @taro-oh/library versions')
  state.set('OHPM @taro-oh/library', Object.hasOwn(ohpm.versions, version))

  if (stable) {
    const notes = await metadata(`https://api.github.com/repos/${repository}/releases/tags/${tag}`, request)
    if (notes && notes.tag_name !== tag) throw new Error('Unexpected GitHub Release metadata')
    state.set('GitHub Release', Boolean(notes && !notes.draft && !notes.prerelease))
  }

  // npm's publish-time scan can temporarily hide a successfully published version.
  let pending = await missingNpmPackages(packages, version, request)
  if (release.verify && target === commit && [...state.values()].every(Boolean)) {
    for (let retry = 1; pending.length && retry <= npmMaxRetries; retry++) {
      console.log(`Waiting for ${pending.length} npm package(s) to become visible (retry ${retry}/${npmMaxRetries})`)
      await wait(npmRetryIntervalMs)
      pending = await missingNpmPackages(pending, version, request)
    }
  }
  for (const name of packages) state.set('npm ' + name, !pending.includes(name))

  const missing = [...state.keys()].filter(name => !state.get(name))
  if (missing.length === state.size) return 'new'
  const problems = []
  if (target && target !== commit) problems.push(`${tag} points to ${target}, expected ${commit}`)
  if (missing.length) problems.push('Missing: ' + missing.sort().join(', '))
  if (problems.length) {
    throw new Error(`Incomplete or conflicting release ${tag}. ${problems.join('. ')}. Check the original run and recover only missing items. Do not move tags.`)
  }
  return 'complete'
}

async function main () {
  const { GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_EVENT_NAME, CURRENT_VERSION, GITHUB_OUTPUT } = process.env
  if (!GITHUB_REPOSITORY || !GITHUB_SHA || !GITHUB_EVENT_NAME || !CURRENT_VERSION || !GITHUB_OUTPUT) throw new Error('Missing workflow release context')
  const workspace: { name: string, version: string, private: boolean }[] = JSON.parse(
    execFileSync('pnpm', ['-r', 'list', '--depth', '-1', '--json'], { encoding: 'utf8' })
  )
  const packages = workspace.filter(pkg => !pkg.private && pkg.version === CURRENT_VERSION).map(pkg => pkg.name)
  const verify = process.argv.includes('--verify')
  const status = await checkRelease({
    repository: GITHUB_REPOSITORY, commit: GITHUB_SHA, version: CURRENT_VERSION,
    packages, stable: GITHUB_EVENT_NAME === 'pull_request', verify
  })
  console.log(`Release v${CURRENT_VERSION}: ${status} (${packages.length} npm packages)`)
  if (verify && status !== 'complete') throw new Error('No published version found')
  appendFileSync(GITHUB_OUTPUT, `should_publish=${status === 'new'}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
