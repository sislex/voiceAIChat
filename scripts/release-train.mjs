// @ts-check
import { spawnSync } from 'node:child_process'
import { readFileSync, lstatSync, realpathSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function command(binary, args, cwd = root) {
  const result = spawnSync(binary, args, {
    cwd, encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
  })
  // Stderr can contain private URLs or credentials.
  if (result.error || result.status !== 0) throw Error(`${binary} read-only check failed`)
  return result.stdout.trim()
}

export function githubRepository(value) {
  if (typeof value !== 'string') return null
  return /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(value)?.[1] ?? null
}

export function nextPatch(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw Error('Invalid pinned patch version')
  const [major, minor, patch] = version.split('.')
  return `${major}.${minor}.${BigInt(patch) + 1n}`
}

export function githubClient(token, fetcher = fetch) {
  return async function get(path, optional = false) {
    let response
    try {
      response = await fetcher(`https://api.github.com${path}`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' }
      })
    } catch { throw Error('GitHub request failed') }
    if (optional && response.status === 404) return null
    if (!response.ok) throw Error(`GitHub HTTP ${response.status}`)
    try { return await response.json() } catch { throw Error('Invalid GitHub response') }
  }
}

export async function ownerChanges(repository, get) {
  // Pin both heads so pagination cannot mix moving branch snapshots.
  const main = await get(`/repos/${repository}/commits/main`)
  const dev = await get(`/repos/${repository}/commits/dev`)
  const commits = []
  let total = 0, status = ''
  for (let page = 1; ; page++) {
    const comparison = await get(`/repos/${repository}/compare/${main.sha}...${dev.sha}?per_page=100&page=${page}`)
    if (page === 1) { total = comparison.ahead_by; status = comparison.status }
    if (!Number.isSafeInteger(total) || total < 0 || !Array.isArray(comparison.commits)) throw Error('Invalid GitHub comparison')
    commits.push(...comparison.commits.map(commit => ({ commit: commit.sha, subject: commit.commit.message.split('\n')[0] })))
    if (commits.length >= total) break
    if (!comparison.commits.length) throw Error('Incomplete GitHub comparison')
  }
  if (commits.length !== total) throw Error('Inconsistent GitHub comparison')
  return { main: main.sha, dev: dev.sha, status, ahead: total > 0, count: total, commits }
}

export async function pinnedRelease(repository, version, commit, get) {
  const tag = `v${version}`
  const release = await get(`/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`, true)
  if (!release) return { tag, published: false, commit: null, matchesPinnedCommit: false }
  // target_commitish can be a moving branch. Resolve the actual tag, including annotated tags.
  const target = await get(`/repos/${repository}/commits/${encodeURIComponent(tag)}`)
  const published = !release.draft && Boolean(release.published_at)
  return { tag, published, commit: target.sha, matchesPinnedCommit: published && target.sha.toLowerCase() === commit.toLowerCase() }
}

class NewCodeAfterRelease extends Error {
  constructor(version, commit) {
    super(`Published v${version} has non-KB changes on dev; a new version is required`)
    this.release = { version, commit }
  }
}

export async function inspectRelease(repository, version, { main, dev }, get) {
  try {
    return { reuseRelease: await reusableRelease(repository, version, dev, get) }
  } catch (error) {
    if (!(error instanceof NewCodeAfterRelease)) throw error
    if (!/^[a-f0-9]{40}$/i.test(main) || error.release.commit !== main) throw Error(`Published v${version} tag does not match main`)
    return { reuseRelease: null, skippedRelease: error.release }
  }
}

// GitHub compare returns at most 300 files; a saturated list cannot prove docs-only changes.
export async function reusableRelease(repository, version, dev, get) {
  const release = await pinnedRelease(repository, version, dev, get)
  if (!release.published) return null
  if (release.commit !== dev) {
    const comparison = await get(`/repos/${repository}/compare/${release.commit}...${dev}`)
    const { status, files } = comparison
    const valid = path => typeof path === 'string' && path.length > 0
    if (!['ahead', 'identical'].includes(status) || !Array.isArray(files) || files.length >= 300
      || files.some(file => !valid(file?.filename) || (file.previous_filename !== undefined && !valid(file.previous_filename))))
      throw Error(`Published v${version} has unverified changes on dev`)
    if (files.some(file => !file.filename.startsWith('docs/kb/') || (file.previous_filename && !file.previous_filename.startsWith('docs/kb/')))) {
      if (status !== 'ahead') throw Error('Inconsistent GitHub comparison')
      throw new NewCodeAfterRelease(version, release.commit)
    }
  }
  return { version, commit: release.commit }
}

export function protectedWorktrees(directory, run = command) {
  try {
    if (lstatSync(directory).isSymbolicLink() || realpathSync(directory) !== resolve(directory)) throw Error('Unsafe root')
    // Execution uses private journal clones, never the development copies here.
    if (!lstatSync(directory).isDirectory()) throw Error('Not a directory')
    return { ok: true, detail: 'Protected root exists; unrelated worktrees are not used by the train' }
  } catch { return { ok: false, detail: 'Protected root missing, unreadable or unsafe' } }
}

export function coreChanges(repository = root, run = command) {
  const main = run('git', ['rev-parse', '--verify', 'origin/main^{commit}'], repository)
  const dev = run('git', ['rev-parse', '--verify', 'origin/dev^{commit}'], repository)
  const log = run('git', ['log', '--reverse', '--format=%H%x09%s', `${main}..${dev}`, '--'], repository)
  const commits = log ? log.split('\n').map(line => {
    const tab = line.indexOf('\t')
    return { commit: line.slice(0, tab), subject: line.slice(tab + 1) }
  }) : []
  return { range: 'origin/main..origin/dev', main, dev, count: commits.length, commits }
}

// Resolve without creating directories: plan remains read-only.
export function sislexaPaths({ env = process.env, home = homedir(), resume, warn = console.warn } = {}) {
  const root = resolve(env.SISLEXA_HOME?.trim() || join(home, '.sislexa'))
  const legacy = []
  const choose = (preferred, previous, journal) => {
    const probe = journal ? path => join(path, `${journal}.json`) : path => path
    if (!existsSync(probe(preferred)) && existsSync(probe(previous))) {
      legacy.push(`${previous} (new location: ${preferred})`)
      return previous
    }
    return preferred
  }
  const worktreeRoot = choose(join(root, 'worktrees'), join(home, 'sislexa-worktrees'))
  const journalDirectory = choose(join(root, 'state/release-train'), join(home, '.local/state/sislexa/release-train'), resume)
  if (legacy.length) warn(`Release train: using legacy paths: ${legacy.join('; ')}. Move them under SISLEXA_HOME when no train is running.`)
  return { root, worktreeRoot, journalDirectory, envDirectory: join(root, 'env'), configDirectory: join(root, 'config') }
}

export async function planReleaseTrain({ repository = root, worktreeRoot, env = process.env, run = command, fetcher = fetch, fromDev = false } = {}) {
  worktreeRoot ??= sislexaPaths({ env }).worktreeRoot
  const token = env.GH_TOKEN?.trim() || env.GITHUB_TOKEN?.trim()
  const prerequisites = {
    token: { ok: Boolean(token), detail: token ? 'GitHub token present' : 'GH_TOKEN or GITHUB_TOKEN required' },
    docker: { ok: false, detail: 'Docker daemon unreachable' },
    worktrees: protectedWorktrees(worktreeRoot, run),
    dependencies: { ok: existsSync(join(repository, 'node_modules/.bin/tsx')),
      detail: 'Core checkout requires node_modules/.bin/tsx; install dependencies before running the release train' }
  }
  try { run('docker', ['info', '--format', '{{.ServerVersion}}'], repository); prerequisites.docker = { ok: true, detail: 'Docker daemon reachable' } } catch {}
  const errors = [], applications = [], steps = []
  const lock = JSON.parse(readFileSync(join(repository, 'deploy/tools.lock.json'), 'utf8'))
  if (!lock.tools || typeof lock.tools !== 'object' || Array.isArray(lock.tools)) throw Error('Invalid tools lock')
  // These owners are also embedded as immutable package archives. Pinning only tools.lock
  // would make Core internally inconsistent, so keep them out of an automated train until
  // the pin step knows how to rebuild every coupled artifact and lock.
  const artifactPath = join(repository, 'deploy/s3-provider-artifacts.json')
  const artifactManifest = existsSync(artifactPath) ? JSON.parse(readFileSync(artifactPath, 'utf8')) : { providers: [] }
  const embeddedOwners = new Set((artifactManifest.providers ?? []).map(row => githubRepository(row.repository)).filter(Boolean))
  const get = githubClient(token ?? '', fetcher)
  const comparisons = new Map(), releases = new Map(), reusable = new Map(), scheduled = new Set(), ownerPins = new Map()
  for (const [application, pin] of Object.entries(lock.tools)) {
    const owner = githubRepository(pin.repository)
    if (!owner) continue
    const item = { application, repository: owner, pinnedVersion: pin.version, pinnedCommit: pin.commit, proposedVersion: null, changes: null, release: null, error: null }
    try {
      item.proposedVersion = nextPatch(pin.version)
      if (!/^[a-f0-9]{40}$/i.test(pin.commit)) throw Error('Invalid pinned commit')
      const identity = `${pin.version}:${pin.commit}`
      if (ownerPins.has(owner) && ownerPins.get(owner) !== identity) throw Error('Applications sharing an owner repository have inconsistent pins')
      ownerPins.set(owner, identity)
      if (!token) throw Error('GitHub token required for owner inspection')
      if (!comparisons.has(owner)) comparisons.set(owner, await ownerChanges(owner, get))
      item.changes = comparisons.get(owner)
      const key = `${owner}@${pin.version}:${pin.commit}`
      if (!releases.has(key)) releases.set(key, await pinnedRelease(owner, pin.version, pin.commit, get))
      item.release = releases.get(key)
      if (item.changes.status === 'diverged') throw Error('Owner main and dev diverged; reconcile before release')
      if (item.release.published && !item.release.matchesPinnedCommit) throw Error('Published tag does not match pinned commit')
      if (item.changes.ahead && embeddedOwners.has(owner))
        throw Error('Owner is embedded in deploy/s3-provider-artifacts.json; release train cannot pin it until the embedded archives, package lock and required sources are updated')
      if (item.changes.ahead || item.changes.dev !== pin.commit) {
        if (!reusable.has(owner)) {
          let candidate = item.proposedVersion
          if (fromDev) {
            // More than one publication can separate the Core pin and the current dev head.
            const pkg = await get(`/repos/${owner}/contents/package.json?ref=${item.changes.dev}`, true)
            if (pkg?.content) {
              const { version } = JSON.parse(Buffer.from(pkg.content, 'base64').toString())
              if (typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version)
                && version.localeCompare(candidate, 'en', { numeric: true }) > 0) candidate = version
            }
          }
          let release = await inspectRelease(owner, candidate, item.changes, get)
          if (!release.reuseRelease && !release.skippedRelease && candidate !== item.proposedVersion)
            release = await inspectRelease(owner, item.proposedVersion, item.changes, get)
          reusable.set(owner, release)
        }
        Object.assign(item, reusable.get(owner))
        if (item.skippedRelease) {
          if (item.changes.status !== 'ahead' || !item.changes.ahead) throw Error('Inconsistent owner history')
          item.proposedVersion = nextPatch(item.skippedRelease.version)
        }
      }
      if (item.reuseRelease && !scheduled.has(owner)) {
        scheduled.add(owner)
        steps.push(`${owner}: reuse published ${item.reuseRelease.version} at ${item.reuseRelease.commit}; verify GitHub release and image (no prepare/push)`)
      } else if (item.changes.ahead && !scheduled.has(owner)) {
        scheduled.add(owner)
        steps.push(fromDev
          ? `${owner}: bump to ${item.proposedVersion} on dev; gate:quick -- --base ${pin.commit} (fallback affected-check, then gate); push dev without force; publish dev commit from clean clone; verify GitHub release and image`
          : `${owner}: bump to ${item.proposedVersion}; run owner full gate; merge release/${item.proposedVersion} into main; sync dev; publish from clean clone; verify GitHub release and image`)
      } else if (!item.changes.ahead && !item.release.matchesPinnedCommit && !scheduled.has(owner)) {
        scheduled.add(owner)
        steps.push(`${owner}: publish pinned ${pin.version} at ${pin.commit} from clean clone; verify GitHub release and image`)
      }
    } catch (error) { item.error = error.message; errors.push(`${application}: ${error.message}`) }
    applications.push(item)
  }
  let core = null
  try { core = coreChanges(repository, run) } catch { errors.push('Core origin/main or origin/dev unavailable; refresh refs outside the planner') }
  if (steps.length) steps.push('Core: pin verified owner versions and images; update deploy KB and log/index')
  if (steps.length || core?.count) steps.push(fromDev
    ? 'Core: pin on dev; gate:quick -- --base origin/main; push dev; verify origin/dev still equals pin; Release Center preflight; create Core release branch from dev with fast: true; no PR to main'
    : 'Core: run full gate; merge dev into main; Release Center preflight; create Core release branch', 'Production deploy requires a separate explicit operator action')
  return { schemaVersion: 1, mode: 'plan', fromDev, ready: Object.values(prerequisites).every(check => check.ok) && !errors.length, prerequisites, applications, core, steps, errors }
}

export function formatPlan(plan) {
  return ['Release train plan (read-only)', ...Object.entries(plan.prerequisites).map(([name, check]) => `${check.ok ? 'OK' : 'BLOCKED'} ${name}: ${check.detail}`),
    ...plan.applications.flatMap(app => [
      `${app.application} (${app.repository}): pinned ${app.pinnedVersion} @ ${app.pinnedCommit}; next patch ${app.proposedVersion ?? 'unknown'}`,
      `  dev ahead: ${app.changes ? `${app.changes.ahead} (${app.changes.count}; ${app.changes.status})` : 'unknown'}; published pinned release: ${app.release ? app.release.matchesPinnedCommit : 'unknown'}`,
      ...(app.changes?.commits ?? []).map(commit => `  ${commit.commit} ${commit.subject}`)
    ]), `Core origin/main..origin/dev: ${plan.core?.count ?? 'unknown'}`,
    ...(plan.core?.commits ?? []).map(commit => `  ${commit.commit} ${commit.subject}`),
    ...plan.errors.map(error => `BLOCKED: ${error}`),
    plan.ready ? 'Proposed order:' : 'Blocked; proposed order after resolving blockers:',
    ...plan.steps.map((step, index) => `${index + 1}. ${step}`), ...(plan.steps.length ? [] : ['No release actions identified.'])].join('\n')
}

export async function main(args = process.argv.slice(2)) {
  if (args[0] === 'run') {
    const { runCli } = await import('./release-train-run.mjs')
    return runCli(args.slice(1))
  }
  if (args[0] !== 'plan' || args.slice(1).some(arg => !['--json', '--from-dev'].includes(arg))) throw Error('Usage: node scripts/release-train.mjs plan [--json] [--from-dev] | run [--apps a,b|core] [--deploy] [--from-dev [--no-tests]] | run --resume <id>')
  const plan = await planReleaseTrain({ fromDev: args.includes('--from-dev') })
  console.log(args.includes('--json') ? JSON.stringify(plan, null, 2) : formatPlan(plan))
  if (!plan.ready) process.exitCode = 1
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
