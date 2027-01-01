// @ts-check
import { execFile, spawnSync } from 'node:child_process'
import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, renameSync, rmSync, openSync, closeSync, statSync, statfsSync, symlinkSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { buildCliDownload } from './build-cli-download.mjs'
import { withReleaseDocker } from './release-train-docker.mjs'
import { githubClient, planReleaseTrain, nextPatch, pinnedRelease, inspectRelease, sislexaPaths } from './release-train.mjs'
import { vendorArchives, removeUnusedVendorArchives } from './vendor-archives.mjs'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
export function redact(value, env = process.env, secrets = []) {
  let text = String(value)
  for (const secret of [...Object.entries(env).filter(([key]) => /token|secret|password|credential|api_key/i.test(key)).map(([, value]) => value), ...secrets]) {
    if (secret) text = text.replaceAll(secret, '[redacted]')
  }
  return text.replace(/(Bearer\s+)[^\s"']+/gi, '$1[redacted]')
    .replace(/((?:token|password|secret|api_key)["']?\s*[:=]\s*["']?)[^\s,"']+/gi, '$1[redacted]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g, '[redacted]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[redacted]@')
}

export function requireDependencies(repository) {
  if (!existsSync(join(repository, 'node_modules/.bin/tsx'))) throw Error('Core checkout dependencies missing: node_modules/.bin/tsx; install dependencies in the Core checkout before running the release train')
}

export function execute(binary, args, cwd, options = {}) {
  const result = spawnSync(binary, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    timeout: options.timeout ?? 3600000, env: { ...process.env, ...options.env }, input: options.input })
  if (result.error || result.status !== 0) {
    const output = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join('\n').trimEnd().split(/\r?\n/).slice(-40).join('\n')
    throw Error(redact(`${[binary, ...args].join(' ')} failed (exit code ${result.status ?? 'unavailable'}${result.signal ? `, signal ${result.signal}` : ''})\n${output}`,
      { ...process.env, ...options.env }, [options.input?.trim()]))
  }
  return result.stdout.trim()
}

// Non-blocking commands let independent owner checkouts build and publish concurrently.
export function executeAsync(binary, args, cwd, options = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
      timeout: options.timeout ?? 3600000, env: { ...process.env, ...options.env } }, (error, stdout, stderr) => {
      if (error) {
        const output = [stdout, stderr, error.message].filter(Boolean).join('\n').trimEnd().split(/\r?\n/).slice(-40).join('\n')
        reject(Error(redact(`${[binary, ...args].join(' ')} failed (exit code ${error.code ?? 'unavailable'}${error.signal ? `, signal ${error.signal}` : ''})\n${output}`,
          { ...process.env, ...options.env }, [options.input?.trim()])))
      } else resolve(stdout.trim())
    })
    child.stdin.on('error', () => {}) // Early child exit is reported by execFile.
    child.stdin.end(options.input)
  })
}

export function parseRunArgs(args) {
  const options = { apps: [], deploy: false, fromDev: false, noTests: false, resume: undefined }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--deploy') options.deploy = true
    else if (args[i] === '--from-dev') options.fromDev = true
    else if (args[i] === '--no-tests') options.noTests = true
    else if (['--apps', '--resume'].includes(args[i]) && args[i + 1] && !args[i + 1].startsWith('-')) {
      const flag = args[i++], value = args[i]
      if (flag === '--apps') options.apps = value.split(',')
      else options.resume = value
    } else throw Error('Usage: release-train.mjs run [--apps a,b|core] [--deploy] [--from-dev [--no-tests]] | run --resume <id>')
  }
  if (options.resume && (options.deploy || options.fromDev || options.noTests || options.apps.length)) throw Error('Resume uses the journal selection, from-dev mode and deploy intent')
  // Dev releases only: a main release keeps its full gates.
  if (options.noTests && !options.fromDev) throw Error('--no-tests requires --from-dev')
  if (options.apps.includes('core') && options.apps.length > 1) throw Error('--apps core releases Core alone; list owner apps without core')
  if (options.resume && !/^[a-zA-Z0-9-]+$/.test(options.resume)) throw Error('Invalid journal id')
  return options
}

const pairedApps = new Set(['make', 'web-reader', 'playwright-reader', 'image-studio'])
const pairFor = owner => owner.applications.find(app => pairedApps.has(app))
const packageNames = app => [`@sislexa/${app}`, `@voicechat/${app}-contracts`]

// Owners without set-version also pin their contracts in sibling workspaces.
function bumpContracts(cwd, app, version, files) {
  const [, name] = packageNames(app)
  const file = `packages/${app}-contracts/package.json`
  const contracts = json(join(cwd, file))
  if (contracts.name !== name) throw Error(`Expected ${name} in ${file}`)
  const previous = contracts.version
  write(join(cwd, file), { ...contracts, version })
  files.push(file)
  for (const workspace of ['', ...json(join(cwd, 'package.json')).workspaces]) {
    const path = join(workspace, 'package.json')
    const pkg = json(join(cwd, path))
    let changed = false
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      if (pkg[field]?.[name] !== previous) continue
      pkg[field][name] = version
      changed = true
    }
    if (changed) {
      write(join(cwd, path), pkg)
      if (!files.includes(path)) files.push(path)
    }
  }
}

function checkCorePairs(cwd, owners) {
  const inventory = join(cwd, 'vendor/owner-artifacts.json')
  const rows = existsSync(inventory) ? json(inventory).packages : []
  const snapshots = join(cwd, 'dependency-snapshots.json')
  const pinned = existsSync(snapshots) ? json(snapshots).packages : []
  const lock = json(join(cwd, 'package-lock.json')).packages
  const apps = new Set(owners.map(pairFor).filter(Boolean))
  if (packageNames('make').some(name => lock?.[`node_modules/${name}`] || [...rows, ...pinned].some(row => row.name === name))) apps.add('make')
  for (const app of apps) {
    const names = packageNames(app)
    const [main, contracts] = names.map(name => rows.find(row => row.name === name))
    if (!main?.version || !main.commit || main.version !== contracts?.version || main.commit !== contracts.commit)
      throw Error(`Core package mismatch: ${names[0]}@${main?.version} (${main?.commit}) vs ${names[1]}@${contracts?.version} (${contracts?.commit})`)
    for (const row of [main, contracts]) {
      const snapshot = pinned.find(pkg => pkg.name === row.name)
      if ((snapshot || app !== 'image-studio') &&
          (snapshot?.version !== row.version || snapshot.commit !== row.commit || snapshot.asset !== row.asset))
        throw Error(`Core dependency-snapshots.json mismatch: expected ${row.name}@${row.version}, found ${snapshot?.version}`)
      const installed = lock?.[`node_modules/${row.name}`]
      if (installed?.version !== row.version || !installed.resolved?.endsWith(`/vendor/${row.asset}`))
        throw Error(`Core package-lock.json mismatch: expected ${row.name}@${row.version}, found ${installed?.version}`)
    }
  }
}

/** Owners that keep several workspace versions in lockstep (Make) publish a `set-version` script;
 * it validates and rewrites manifests and the lock itself, so the train must not bump them directly. */
export function ownerVersionCommand(pkg, version) {
  return pkg.scripts?.['set-version'] ? ['npm', ['run', 'set-version', '--', version]] : null
}

/** Knowledge topics (`<kbDir>/*.md` frontmatter `areas`) that cover any of the given repository files. */
export function topicsCoveringFiles(kbDir, files) {
  if (!existsSync(kbDir)) return []
  const covers = (area, file) => area === file || file.startsWith(area.replace(/\/+$/, '') + '/')
  return readdirSync(kbDir).filter(name => name.endsWith('.md') && name !== 'README.md').sort().filter(name => {
    const text = readFileSync(join(kbDir, name), 'utf8'), front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ''
    const areas = /(?:^|\n)areas:\n((?:[ \t]+- .*\n?)*)/.exec(front)?.[1] ?? ''
    return areas.split('\n').map(line => line.replace(/^[ \t]+- /, '').trim()).filter(Boolean).some(area => files.some(file => covers(area, file)))
  })
}

// Some owner KB contracts require full SHAs, while the shared touch CLI abbreviates HEAD.
export function recordFullKnowledgeCommit(path, commit) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw Error('Knowledge review requires a full commit SHA')
  const source = readFileSync(path, 'utf8'), front = /^---\n([\s\S]*?)\n---/.exec(source)
  if (!front || !/^checked: [a-f0-9]{7,40}$/m.test(front[1])) throw Error('Knowledge review metadata missing or invalid')
  const metadata = front[0].replace(/^checked: [a-f0-9]{7,40}$/m, `checked: ${commit}`)
  writeFileSync(path, metadata + source.slice(front[0].length))
}

export async function inspectCliDownload(pinned, get) {
  const base = '/repos/sislex/cli'
  try {
    const { sha } = await get(base + '/commits/dev')
    if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Invalid CLI commit')
    if (sha === pinned) return { status: 'unchanged', sha }
    const { workflow_runs } = await get(base + '/actions/workflows/ci.yml/runs?branch=dev&event=push&head_sha=' + sha)
    const run = workflow_runs.find(row => row.head_sha === sha)
    if (!run || run.status !== 'completed') return { status: 'ci-pending', sha }
    return { status: run.conclusion === 'success' ? 'update' : 'ci-failed', sha }
  } catch {
    // Never persist response bodies or authentication errors in the journal.
    return { status: 'ci-unavailable', sha: pinned }
  }
}

export function createJournal(plan, options, repository) {
  if (options.apps.includes('desktop')) throw Error('Desktop is frozen and excluded from release trains')
  // `--apps core` selects no owner: Core is released with its current pins.
  const coreOnly = options.apps.length === 1 && options.apps[0] === 'core'
  if (!coreOnly) for (const app of options.apps) if (!plan.applications.some(row => row.application === app)) throw Error(`Unknown app: ${app}`)
  const selected = coreOnly ? [] : plan.applications.filter(row => row.application !== 'desktop' && row.repository !== 'sislex/desktop'
    && (!options.apps.length || options.apps.includes(row.application)))
  // With --apps only the selected owners must be releasable: blockers of unrelated owners
  // (for example a stale pin of an application that is not released) do not stop the train.
  const selectedRepositories = new Set(selected.map(row => row.repository))
  const blockers = []
  if (options.apps.length) {
    for (const [name, check] of Object.entries(plan.prerequisites ?? {})) {
      if (!check.ok) blockers.push(name)
    }
    if (!plan.core) blockers.push('missing core')
  }
  const ready = options.apps.length
    ? !blockers.length && !plan.applications.some(row => selectedRepositories.has(row.repository) && row.error)
    : plan.ready
  if (!ready) {
    // Name what blocks: the caller often sees only the last lines of the job log.
    const failed = plan.applications.filter(row => selectedRepositories.has(row.repository) && row.error)
      .map(row => `${row.application}: ${row.error}`)
    const reason = coreOnly ? `: ${blockers.join(', ')}`
      : blockers.length || failed.length ? `: ${[...blockers, ...failed].join('; ')}` : ''
    throw Error(`Release plan blocked${reason}; run plan --json for prerequisites`)
  }
  const owners = []
  for (const row of selected) {
    if (owners.some(owner => owner.repository === row.repository)) continue
    if (!row.changes.ahead && row.release.matchesPinnedCommit && !row.reuseRelease) continue
    owners.push({ repository: row.repository, version: row.reuseRelease?.version ?? (row.changes.ahead ? row.proposedVersion : row.pinnedVersion),
      source: row.reuseRelease?.commit ?? (row.changes.ahead ? row.changes.dev : row.pinnedCommit), pinnedCommit: row.pinnedCommit, main: row.changes.main, bump: row.changes.ahead && !row.reuseRelease,
      reuseRelease: Boolean(row.reuseRelease),
      ...(row.skippedRelease && { skippedRelease: row.skippedRelease }),
      applications: plan.applications.filter(app => app.repository === row.repository).map(app => app.application) })
  }
  return { schemaVersion: 1, id: randomUUID(), repository: resolve(repository), deploy: options.deploy, fromDev: Boolean(options.fromDev), noTests: Boolean(options.noTests),
    core: plan.core, owners, results: Object.fromEntries(owners.flatMap((owner, index) => owner.reuseRelease ? [[`owner-${index}-publish`, owner.source]] : [])), status: 'running', pending: null }
}

// Use the last checkpoint's age, including legacy journals without timestamps.
// Acquire the runner's lock before inspecting status: a failed train may be resuming.
function cleanupFailedWorkspaces(directory, now = Date.now()) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-zA-Z0-9-]+$/.test(entry.name)) continue
    const file = join(directory, entry.name + '.json'), lock = file + '.lock'
    let fd
    try { fd = openSync(lock, 'wx', 0o600) } catch (error) {
      if (error.code === 'EEXIST') continue
      throw error
    }
    try {
      let saved, modified
      try { saved = json(file); modified = statSync(file).mtimeMs } catch { continue }
      if (saved?.id === entry.name && saved.status === 'failed' && now - modified > 2 * 24 * 60 * 60 * 1000)
        rmSync(join(directory, entry.name), { recursive: true, force: true })
    } finally { closeSync(fd); rmSync(lock, { force: true }) }
  }
}

// Atomic checkpoints plus an exclusive process lock. In-flight operations must reconcile
// their external result before retrying (PRs, pushes, release branches and deployments).
function ownerSteps(owner, fromDev) {
  return owner.bump
    ? [...(owner.skippedRelease ? ['verifySkipped'] : []), 'prepare', 'gate', ...(fromDev ? ['push'] : ['merge', 'sync']), 'publish', 'verify']
    : ['publish', 'verify']
}

// Check the persisted snapshot under the same lock that protects checkpoint writes.
export function checkOperatorResume(journal, project) {
  if (!project || journal.target?.project !== project) throw Error('project_mismatch')
  const { results, owners } = journal
  if (journal.status !== 'failed' || journal.pending !== 'branch' || journal.fromDev !== true ||
      journal.deploy !== false || !Array.isArray(owners) || (!owners.length && !journal.core?.count && journal.cli?.status !== 'update') ||
      Object.keys(journal.ownerPending ?? {}).length || !results || Object.hasOwn(results, 'branch') ||
      Object.hasOwn(results, 'deploy') || Object.hasOwn(results, 'health')) throw Error('not_resumable')
  if (!/^[a-f0-9]{40}$/.test(results.pin) || results.corePush !== results.pin ||
      !Object.hasOwn(results, 'coreGate') || !/^\d+\.\d+\.\d+$/.test(results.preflight?.version) ||
      owners.some((owner, i) => ownerSteps(owner, true).some(step => !Object.hasOwn(results, `owner-${i}-${step}`))))
    throw Error('incomplete_checkpoints')
}

export async function executeJournal(journal, directory, adapter, operatorProject = undefined) {
  if (!/^[a-zA-Z0-9-]+$/.test(journal.id)) throw Error('Invalid journal id')
  if (journal.owners.some(owner => owner.repository === 'sislex/desktop' || owner.applications.includes('desktop')))
    throw Error('Desktop is frozen and excluded from release trains')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const file = join(directory, `${journal.id}.json`), lock = `${file}.lock`
  const fd = openSync(lock, 'wx', 0o600)
  const save = () => { write(`${file}.tmp`, journal); renameSync(`${file}.tmp`, file) }
  try {
    if (operatorProject !== undefined) {
      if (JSON.stringify(json(file)) !== JSON.stringify(journal)) throw Error('journal_changed')
      checkOperatorResume(journal, operatorProject)
    }
    save()
    // Keep legacy pending for Core checkpoints; migrate old owner checkpoints on resume.
    journal.ownerPending ??= {}
    if (journal.pending?.startsWith('owner-')) {
      journal.ownerPending[journal.pending.split('-')[1]] = journal.pending
      journal.pending = null
    }
    delete journal.error
    journal.status = 'running'
    let failure
    const step = async (action, owner, index = null) => {
      const key = owner ? `owner-${index}-${action}` : action
      if (Object.hasOwn(journal.results, key)) return
      const retry = (owner ? journal.ownerPending[index] : journal.pending) === key
      if (owner) journal.ownerPending[index] = key
      else journal.pending = key
      save()
      try {
        journal.results[key] = await adapter(action, owner, journal, { retry, save }) ?? null
      } catch (error) {
        const message = redact(error.message)
        failure ??= Error(`Release train ${journal.id} stopped at ${key}; run --resume ${journal.id}\n${message}`)
        journal.status = 'failed'; journal.error ??= message; save()
        throw failure
      }
      if (owner) delete journal.ownerPending[index]
      else journal.pending = null
      save()
    }
    // Drain in-flight work before releasing the lock. After a failure no new owner
    // step starts; successful checkpoints remain available to the next resume.
    const owners = await Promise.allSettled(journal.owners.map(async (owner, index) => {
      for (const action of ownerSteps(owner, journal.fromDev)) {
        if (failure) break
        await step(action, owner, index)
      }
    }))
    if (failure) throw failure
    const rejected = owners.find(result => result.status === 'rejected')
    if (rejected?.status === 'rejected') throw rejected.reason
    if (journal.owners.length || journal.core.count || journal.cli?.status === 'update') {
      for (const action of ['pin', 'coreGate', journal.fromDev ? 'corePush' : 'coreMerge', 'preflight', 'branch',
        ...(journal.deploy ? ['deploy', 'health'] : [])]) await step(action, null)
    }
    journal.status = 'completed'; save()
    rmSync(join(directory, journal.id), { recursive: true, force: true })
    cleanupFailedWorkspaces(directory)
    return journal
  } finally { closeSync(fd); rmSync(lock, { force: true }) }
}

export const GIT_NETWORK_FAILURE = /timed out|failed to connect|recv failure|could not resolve host|connection reset|early eof|remote end hung up|could not fetch .* from promisor remote/i

export function concreteAdapter({ repository, directory, pushLog = undefined, env = process.env, run = executeAsync, fetcher = fetch,
  sleep = ms => new Promise(done => setTimeout(done, ms)), now = Date.now, log = console.log }) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN
  const timing = new AsyncLocalStorage()
  const remaining = () => {
    if (now() >= timing.getStore().deadline) throw Error('Verification deadline reached')
    return Math.max(1, Math.min(30000, timing.getStore().deadline - now()))
  }
  const request = async (base, path, method = 'GET', body = undefined, secret = token) => {
    const github = base === 'https://api.github.com'
    for (let attempt = 0; ; attempt++) {
      let response, data, failure
      try {
        response = await fetcher(`${base}${path}`, { method, redirect: 'error', signal: AbortSignal.timeout(remaining()),
          headers: { Authorization: `Bearer ${secret}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
        data = await response.json()
      } catch (error) { failure = error }
      if (response?.ok && !failure) return data
      const status = response?.status
      const message = redact(`${github ? 'GitHub' : 'Release API'} HTTP ${status ?? 'unavailable'}: ${data?.message ?? data?.error ?? failure?.message ?? 'Request failed'}${data?.errors ? `; errors: ${JSON.stringify(data.errors)}` : ''}`, env)
      if (!github || attempt >= 5 || (status !== undefined && status !== 422 && status < 500) || now() >= timing.getStore().deadline)
        throw Object.assign(Error(message), { status, transient: Boolean(failure && !(failure instanceof SyntaxError) && (!response || response.ok)) })
      await sleep(Math.min(1000 * 2 ** attempt, Math.max(0, timing.getStore().deadline - now())))
      if (now() >= timing.getStore().deadline) throw Object.assign(Error(message), { status, transient: Boolean(failure && !(failure instanceof SyntaxError) && (!response || response.ok)) })
    }
  }
  const gh = (path, method = 'GET', body = undefined) => request('https://api.github.com', path, method, body)
  const get = async (path, optional = false) => {
    try { return await gh(path) } catch (error) { if (optional && error.status === 404) return null; throw error }
  }
  const rc = (path, method = 'GET', body = undefined) => request(env.RELEASE_CENTER_URL,
    `/api/projects/${encodeURIComponent(env.RELEASE_CENTER_PROJECT_ID)}/releases${path}`, method, body, env.RELEASE_CENTER_TOKEN)
  const preflightRead = async path => {
    const attempts = 3
    for (let attempt = 1; ; attempt++) {
      try {
        return await rc(path)
      } catch (error) {
        const detail = `Release Center preflight GET ${path.split('?')[0]} attempt ${attempt}/${attempts}: ${error.message}`
        if (!error.transient && ![408, 502, 503, 504].includes(error.status)) throw Error(detail)
        if (attempt === attempts) throw Error(detail)
        const delay = 1000 * 2 ** (attempt - 1)
        log(`${detail}. Retrying in ${delay}ms`)
        await sleep(delay)
      }
    }
  }
  const checkPreflight = async () => {
    const query = env.RELEASE_CENTER_AGENT_ID ? `?agentId=${encodeURIComponent(env.RELEASE_CENTER_AGENT_ID)}` : ''
    const response = await preflightRead('/preflight' + query)
    if (response?.ok !== true) throw Error('Release Center preflight blocked')
  }
  // GitHub connections drop for minutes; network git operations (including partial-clone
  // object fetches during checkout) retry instead of stopping the train mid-way.
  const git = async (cwd, ...args) => {
    for (let attempt = 1; ; attempt += 1) {
      try { return await run('git', args, cwd) } catch (error) {
        if (attempt >= 4 || !GIT_NETWORK_FAILURE.test(String(error?.message ?? error))) throw error
        log(`git ${args[0]}: network failure, retry ${attempt}/3 in 20s`)
        await sleep(20_000)
      }
    }
  }
  const kbIndex = 'docs/kb/README.md'
  const continueWithKbIndex = async (cwd, topics = []) => {
    await run('npm', ['run', 'kb:index'], cwd)
    await git(cwd, 'add', '--', kbIndex, ...topics)
    await run('git', ['-c', 'core.editor=true', 'rebase', '--continue'], cwd)
  }
  const refreshCore = async (cwd, journal) => {
    await git(cwd, 'fetch', 'origin')
    const previousPin = journal.results.pin
    const previousBase = await git(cwd, 'rev-parse', `${previousPin}^`)
    const dev = await git(cwd, 'rev-parse', 'origin/dev')
    let rebased = false
    if (dev !== previousBase && dev !== previousPin) {
      try { await git(cwd, 'rebase', '--onto', 'origin/dev', previousBase, previousPin) }
      catch (rebaseError) {
        try {
          const conflicts = await git(cwd, 'diff', '--name-only', '--diff-filter=U')
          if (conflicts !== kbIndex) throw rebaseError
          await git(cwd, 'checkout', '--ours', '--', kbIndex)
          await continueWithKbIndex(cwd)
        } catch (resolutionError) {
          await git(cwd, 'rebase', '--abort')
          throw resolutionError
        }
      }
      journal.results.pin = (await git(cwd, 'rev-parse', 'HEAD'))
      delete journal.results.coreGate
      rebased = true
    } else await git(cwd, 'checkout', '--detach', previousPin)

    const packageFilesChanged = rebased && (await git(cwd, 'diff', '--name-only', previousBase, dev)).split('\n')
      .some(file => /(^|\/)package(?:-lock)?\.json$/.test(file))
    const tracked = new Set((await git(cwd, 'ls-files', '--cached', '--', 'vendor')).split('\n').filter(Boolean))
    const candidates = vendorArchives(cwd).filter(file => !tracked.has(file))
    const removed = removeUnusedVendorArchives(cwd, candidates)
    log(`Core refresh: dev ${dev}; pin ${rebased ? `${previousPin} → ${journal.results.pin}` : 'already current'}; dependencies ${packageFilesChanged ? 'reinstall required' : 'unchanged'}; vendor archives removed ${removed.length}${removed.length ? ` (${removed.map(row => row.file).join(', ')})` : ''}`)
    return { packageFilesChanged }
  }
  const downloadAsset = async asset => {
    if (!asset.url.startsWith('https://api.github.com/')) throw Error('Untrusted release asset URL')
    let response = await fetcher(asset.url, { redirect: 'manual', signal: AbortSignal.timeout(remaining()), headers: { Authorization: `Bearer ${token}`, Accept: 'application/octet-stream' } })
    if (response.status === 302) {
      const url = new URL(response.headers.get('location'))
      if (url.protocol !== 'https:' || !url.hostname.endsWith('.githubusercontent.com')) throw Error('Untrusted release asset redirect')
      response = await fetcher(url.href, { redirect: 'error', signal: AbortSignal.timeout(remaining()) })
    }
    if (!response.ok) throw Error('Release asset download failed')
    return response
  }
  const clone = async (remote, source, cwd) => {
    if (!existsSync(join(cwd, '.git'))) {
      // An interrupted clone is disposable; only train-owned directories are passed here.
      rmSync(cwd, { recursive: true, force: true })
      // Partial clone: trees and history only, file contents arrive on checkout.
      await git(directory, 'clone', '--no-checkout', '--filter=blob:none', '--', remote, cwd)
      await git(cwd, 'checkout', '--detach', source)
      return
    }
    await git(cwd, 'fetch', 'origin')
    if (!(await git(cwd, 'status', '--porcelain'))) await git(cwd, 'checkout', '--detach', source)
  }
  const merge = async (slug, head, expected, baseline) => {
    const prefix = `/repos/${slug}`
    const prs = await gh(`${prefix}/pulls?state=all&head=${encodeURIComponent(slug.split('/')[0] + ':' + head)}&base=main`)
    let pr = prs.find(row => row.head.sha === expected && row.base.ref === 'main')
    if (!pr) pr = await gh(`${prefix}/pulls`, 'POST', { title: `Release ${head}`, head, base: 'main', body: 'Release train: owner gate passed.' })
    const detail = await gh(`${prefix}/pulls/${pr.number}`)
    if (detail.merged) return detail.merge_commit_sha
    if (baseline && (await gh(`${prefix}/commits/main`)).sha !== baseline) throw Error('Main changed after planning; replan before merging')
    const result = await gh(`${prefix}/pulls/${pr.number}/merge`, 'PUT', { sha: expected, merge_method: 'merge' })
    if (!result.merged) throw Error('PR merge rejected; required review/checks must pass')
    return result.sha
  }
  const withDocker = async callback => {
    const config = mkdtempSync(join(directory, 'docker-'))
    try {
      const source = resolve(env.DOCKER_CONFIG || join(env.HOME || homedir(), '.docker'))
      // Preserve build tooling and daemon selection without inheriting registry credentials.
      for (const name of ['cli-plugins', 'contexts']) {
        if (existsSync(join(source, name))) symlinkSync(join(source, name), join(config, name), 'dir')
      }
      if (existsSync(join(source, 'config.json'))) {
        const { currentContext } = json(join(source, 'config.json'))
        if (typeof currentContext === 'string' && currentContext) write(join(config, 'config.json'), { currentContext })
      }
      const user = await gh('/user')
      const options = { env: { ...env, DOCKER_CONFIG: config, GITHUB_TOKEN: token } }
      await run('docker', ['login', 'ghcr.io', '--username', user.login, '--password-stdin'], repository, { ...options, input: token + '\n', timeout: remaining() })
      return await callback(options)
    } finally { rmSync(config, { recursive: true, force: true }) }
  }
  const reconcileKnowledge = async (cwd, pkg, owner) => {
    if (!pkg.scripts?.['kb:check']) return
    try { await run('npm', ['run', 'kb:check'], cwd); return } catch (error) {
      const kbDir = join(cwd, existsSync(join(cwd, 'kb.config.json')) ? json(join(cwd, 'kb.config.json')).kbDir ?? 'docs/kb' : 'docs/kb')
      // Only the owner's exact stale-topic diagnostics authorize a touch.
      // Other checker failures remain fatal on the subsequent check.
      const output = error.message.replace(/\u001b\[[0-9;]*m/g, '')
      const reported = new Set(output.split('\n').map(line => /^\s{4}([^\\]+\.md) — .+$/.exec(line)?.[1]).filter(Boolean))
      const topics = existsSync(kbDir) ? readdirSync(kbDir, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'README.md')
        .map(entry => relative(kbDir, join(entry.parentPath, entry.name)))
        .filter(name => !name.startsWith('log/') && reported.has(name)) : []
      if (!topics.length) throw error
      const touch = existsSync(join(cwd, 'scripts/kb.mjs')) ? ['node', ['scripts/kb.mjs', 'touch']] : ['npx', ['--no-install', 'sislexa-kb', 'touch']]
      const reviewedCommit = await git(cwd, 'rev-parse', 'HEAD')
      for (const topic of topics) {
        await run(touch[0], [...touch[1], topic], cwd)
        recordFullKnowledgeCommit(join(kbDir, topic), reviewedCommit)
      }
      if (pkg.scripts['kb:index']) await run('npm', ['run', 'kb:index'], cwd)
      await run('npm', ['run', 'kb:check'], cwd)
      await git(cwd, 'add', '--all', '--', relative(cwd, kbDir))
      if (await git(cwd, 'diff', '--cached', '--name-only'))
        await git(cwd, 'commit', '-m', `docs(kb): reconcile topics before release ${owner.version}`)
    }
  }
  const adapter = async (action, owner, journal, { retry = false, save = () => {} } = {}) => {
    const workspace = join(directory, journal.id); mkdirSync(workspace, { recursive: true })
    const index = owner ? journal.owners.indexOf(owner) : -1
    const cwd = join(workspace, owner ? `owner-${index}` : 'core')
    const result = name => journal.results[`owner-${index}-${name}`]
    const lock = json(join(repository, 'deploy/tools.lock.json'))
    if (action === 'prepare') {
      await clone(`https://github.com/${owner.repository}.git`, owner.source, cwd)
      if (journal.fromDev && retry && !Object.hasOwn(journal.results, `owner-${index}-publish`)) {
        const source = await git(cwd, 'rev-parse', 'origin/dev')
        try { await git(cwd, 'merge-base', '--is-ancestor', owner.source, source) }
        catch { throw Error(`owner ${owner.repository}: dev переписан, нужен новый план`) }
        if (source !== owner.source) {
          const previous = owner.source
          owner.source = source
          ;(owner.sourceAdvances ??= []).push({ from: previous, to: source })
          save()
          console.log(`owner ${owner.repository}: source advanced ${previous} → ${source}`)
        }
      }
      if (retry) {
        // The prepare checkout is disposable; retain only installed dependencies.
        await git(cwd, 'reset', '--hard', owner.source)
        await git(cwd, 'clean', '-fdx', '-e', 'node_modules/')
        await git(cwd, 'checkout', '--detach', owner.source)
      }
      let files = [...new Set(['package.json', ...owner.applications.map(app => join(lock.tools[app].workspace, 'package.json'))])]
      const pkg = json(join(cwd, 'package.json')), kb = Boolean(pkg.scripts?.['kb:check'])
      const ownerBump = ownerVersionCommand(pkg, owner.version)
      if (!ownerBump) for (const file of files) { const manifest = json(join(cwd, file)); manifest.version = owner.version; write(join(cwd, file), manifest) }
      // Topics must be fresh before the bump; afterwards only topics whose areas cover the bumped
      // manifests are re-checked, because a version-only commit does not change their content.
      if (kb || ownerBump) await run('npm', ['ci', '--ignore-scripts'], cwd)
      if (kb) await reconcileKnowledge(cwd, pkg, owner)
      if (ownerBump) {
        await run(...ownerBump, cwd)
        files = [...new Set([...files, ...(await git(cwd, 'diff', '--name-only')).split('\n').filter(file => file.endsWith('package.json'))])]
      } else {
        const app = pairFor(owner)
        if (app) bumpContracts(cwd, app, owner.version, files)
        await run('npm', ['install', '--package-lock-only'], cwd)
      }
      await git(cwd, 'add', '--', ...files, 'package-lock.json')
      const bumped = Boolean((await git(cwd, 'diff', '--cached', '--name-only')))
      if (bumped) await git(cwd, 'commit', '-m', `Release ${owner.version}`)
      if (kb && bumped) {
        const kbDir = join(cwd, existsSync(join(cwd, 'kb.config.json')) ? json(join(cwd, 'kb.config.json')).kbDir ?? 'docs/kb' : 'docs/kb')
        const topics = topicsCoveringFiles(kbDir, [...files, 'package-lock.json'])
        const touch = existsSync(join(cwd, 'scripts/kb.mjs')) ? ['node', ['scripts/kb.mjs', 'touch']] : ['npx', ['--no-install', 'sislexa-kb', 'touch']]
        const reviewedCommit = await git(cwd, 'rev-parse', 'HEAD')
        for (const topic of topics) {
          await run(touch[0], [...touch[1], topic], cwd)
          recordFullKnowledgeCommit(join(kbDir, topic), reviewedCommit)
        }
        if (topics.length) {
          if (pkg.scripts['kb:index']) await run('npm', ['run', 'kb:index'], cwd)
          await git(cwd, 'add', '--all', '--', relative(cwd, kbDir))
          // A separate commit: touch records the current HEAD, which an amend would orphan.
          await git(cwd, 'commit', '-m', `docs(kb): reconcile topics after release ${owner.version}`)
        }
        await run('npm', ['run', 'kb:check'], cwd)
      }
      return await git(cwd, 'rev-parse', 'HEAD')
    }
    if (action === 'gate') {
      if ((await git(cwd, 'status', '--porcelain')) || (await git(cwd, 'rev-parse', 'HEAD')) !== result('prepare')) throw Error('Gate changed release inputs')
      await run('npm', ['ci'], cwd)
      const pkg = json(join(cwd, 'package.json'))
      await reconcileKnowledge(cwd, pkg, owner)
      journal.results[`owner-${index}-prepare`] = await git(cwd, 'rev-parse', 'HEAD')
      save()
      if (journal.noTests) log(`${owner.repository}: tests skipped (--no-tests)`)
      else if (journal.fromDev) {
        const gate = pkg.scripts?.['gate:quick'] ? 'gate:quick' : pkg.scripts?.['affected-check'] ? 'affected-check' : 'gate'
        if (!pkg.scripts?.[gate]) throw Error('Owner gate missing')
        await run('npm', ['run', gate, ...(gate === 'gate:quick' ? ['--', '--base', owner.pinnedCommit] : [])], cwd)
      } else {
        if (!pkg.scripts?.gate) throw Error('Owner full gate missing')
        await run('npm', ['run', pkg.scripts['gate:release'] ? 'gate:release' : 'gate'], cwd)
      }
      if ((await git(cwd, 'status', '--porcelain')) || (await git(cwd, 'rev-parse', 'HEAD')) !== result('prepare')) throw Error('Gate changed release inputs')
    }
    if (action === 'push') {
      if (!Object.hasOwn(journal.results, `owner-${index}-gate`)) await adapter('gate', owner, journal)
      try { await git(cwd, 'push', 'origin', `${result('prepare')}:refs/heads/dev`) }
      catch (error) {
        if (!/non-fast-forward|fetch first|stale info/i.test(error.message)) throw error
        await git(cwd, 'fetch', 'origin')
        // Replay only train-created version/KB commits, never the planned dev history.
        try { await git(cwd, 'rebase', '--onto', 'origin/dev', owner.source) }
        catch (rebaseError) { await git(cwd, 'rebase', '--abort'); throw rebaseError }
        owner.source = (await git(cwd, 'rev-parse', 'origin/dev'))
        journal.results[`owner-${index}-prepare`] = (await git(cwd, 'rev-parse', 'HEAD'))
        delete journal.results[`owner-${index}-gate`]
        await adapter('gate', owner, journal)
        journal.results[`owner-${index}-gate`] = null
        await git(cwd, 'push', 'origin', `${result('prepare')}:refs/heads/dev`)
      }
      return result('prepare')
    }
    if (action === 'merge') {
      const branch = `release/${owner.version}`
      await git(cwd, 'push', 'origin', `${result('prepare')}:refs/heads/${branch}`)
      return merge(owner.repository, branch, result('prepare'), owner.main)
    }
    if (action === 'sync') {
      await git(cwd, 'fetch', 'origin')
      await git(cwd, 'merge-base', '--is-ancestor', 'origin/dev', result('merge'))
      await git(cwd, 'push', 'origin', `${result('merge')}:refs/heads/dev`)
    }
    if (action === 'publish') {
      const source = join(workspace, `publish-${index}`), commit = result('push') ?? result('merge') ?? owner.source
      // Rebuild a disposable clean clone on retries; publication reconciles existing tags.
      rmSync(source, { recursive: true, force: true })
      await clone(`https://github.com/${owner.repository}.git`, commit, source)
      await run('npm', ['ci'], source)
      await withDocker(async options => (await run(process.execPath,
        ['--import', 'tsx', join(repository, 'scripts/owner-release-publish.mjs'), '--source', source,
          ...(pushLog ? ['--push-log', pushLog] : [])], repository, options)))
      return commit
    }
    if (action === 'verify' || action === 'verifySkipped') {
      const skipped = action === 'verifySkipped' ? owner.skippedRelease : null
      if (skipped) owner = { ...owner, version: skipped.version }
      timing.getStore().deadline = now() + 300000
      try {
        for (;;) {
          try { return await verify() } catch (error) {
            if (now() >= timing.getStore().deadline) throw Error(`Release verification timed out after 5 minutes: ${redact(error.message, env)}`)
            await sleep(Math.min(5000, timing.getStore().deadline - now()))
            if (now() >= timing.getStore().deadline) throw Error(`Release verification timed out after 5 minutes: ${redact(error.message, env)}`)
          }
        }
      } finally { timing.getStore().deadline = Infinity }
      async function verify() {
        const commit = skipped?.commit ?? result('publish')
        if (!(await pinnedRelease(owner.repository, owner.version, commit, get)).matchesPinnedCommit) throw Error('Published release mismatch')
        const release = await get(`/repos/${owner.repository}/releases/tags/v${owner.version}`)
        const asset = release.assets.find(row => row.name === 'sislexa-release.json')
        if (!asset) throw Error('Release manifest missing')
        const manifest = await (await downloadAsset(asset)).json()
        if (manifest.commit !== commit || manifest.version !== owner.version || manifest.repository !== `https://github.com/${owner.repository}`) throw Error('Manifest provenance mismatch')
        const { OWNER_IMAGES } = await import('./owner-release-publish.mjs')
        const expected = OWNER_IMAGES[manifest.repository] ?? []
        for (const image of expected) if (!manifest.images.some(row => row.name === image.name)) throw Error('Manifest image missing')
        await withDocker(async options => { for (const image of expected) await run('docker', ['manifest', 'inspect', `${image.name}:${commit}`], repository, { ...options, timeout: remaining() }) })
        const verified = { commit, version: owner.version, images: expected.map(image => image.name) }
        const app = pairFor(owner)
        const packages = owner.repository === coreUiRepository ? ['@sislexa/core-ui'] : app ? packageNames(app) : []
        if (skipped && !packages.length) packages.push(...(manifest.packages ?? []).map(pkg => pkg.name))
        if (packages.length) {
          verified.archives = packages.map(name => {
            const pkg = manifest.packages?.find(row => row.name === name)
            const archive = release.assets.find(row => row.name === pkg?.asset)
            const prefix = name.slice(1).replace('/', '-') + '-' + owner.version + '-'
            if (!archive || pkg.version !== owner.version || !pkg.asset.startsWith(prefix) || !/^[\w.-]+\.tgz$/.test(pkg.asset))
              throw Error(`Missing or mismatched release archive: expected ${name}@${owner.version}, found ${pkg?.version}`)
            return { pkg, url: archive.url }
          })
        }
        if (skipped) {
          const { verifyArchive } = await import('./release-composition.mjs')
          for (const archive of verified.archives ?? []) {
            const response = await downloadAsset(archive)
            verifyArchive(Buffer.from(await response.arrayBuffer()), archive.pkg, commit)
          }
          log(`RELEASE skip ${owner.repository} ${owner.version} -> ${nextPatch(owner.version)}`)
        }
        return verified
      }
    }
    if (action === 'pin') {
      await clone((await git(repository, 'remote', 'get-url', 'origin')), journal.core.dev, cwd)
      if (journal.cli?.status === 'update') {
        const source = join(workspace, 'cli')
        await clone('https://github.com/sislex/cli.git', journal.cli.sha, source)
        await buildCliDownload(source, journal.cli.sha, join(cwd, 'apps/server/cli-download'), token)
        await git(cwd, 'add', '--', 'apps/server/cli-download/main.js', 'apps/server/cli-download/manifest.json')
      }
      const pins = json(join(cwd, 'deploy/tools.lock.json'))
      let compose = readFileSync(join(cwd, 'docker-compose.yml'), 'utf8')
      let doc = readFileSync(join(cwd, 'docs/kb/deploy.md'), 'utf8')
      for (const [i, row] of journal.owners.entries()) {
        const verified = journal.results[`owner-${i}-verify`]
        for (const app of row.applications) {
          const pin = pins.tools[app]
          doc = doc.replaceAll(pin.commit, verified.commit)
          pin.version = verified.version; pin.commit = verified.commit
        }
        for (const image of verified.images) {
          const escaped = image.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          compose = compose.replace(new RegExp(`${escaped}:[a-f0-9]{40}`, 'g'), `${image}:${verified.commit}`)
        }
      }
      const dir = join(workspace, 'composition')
      const paired = journal.owners.filter(owner => pairFor(owner) || owner.repository === coreUiRepository)
      if (paired.length) {
        for (const owner of paired) {
          const index = journal.owners.indexOf(owner)
          const { commit, version, archives } = journal.results[`owner-${index}-verify`]
          if (!archives) throw Error(`Missing verified package pair for ${owner.repository}. Start a new train.`)
          const release = join(dir, pairFor(owner) ?? 'core-ui')
          mkdirSync(release, { recursive: true })
          for (const archive of archives) {
            const response = await downloadAsset(archive)
            writeFileSync(join(release, archive.pkg.asset), Buffer.from(await response.arrayBuffer()))
          }
          write(join(release, 'sislexa-release.json'), {
            schemaVersion: 1, repository: `https://github.com/${owner.repository}`,
            commit, version, packages: archives.map(row => row.pkg), images: [], tools: []
          })
        }
        // The fresh Core clone has no node_modules until the new archive is published.
        await run(process.execPath, ['--import', import.meta.resolve('tsx'), 'scripts/release-composition.mjs', 'apply', '--dir', resolve(dir)], cwd)
        checkCorePairs(cwd, journal.owners)
        await run('npm', ['run', 'vendor:publish'], cwd)
        await git(cwd, 'add', '-u', '--', 'package.json', 'apps/*/package.json', 'packages/*/package.json', 'package-lock.json',
          'dependency-snapshots.json', 'vendor/owner-artifacts.json')
      }
      const marker = `<!-- release-train:${journal.id} -->`
      if (!doc.includes(marker)) doc += `\n${marker}\n` + journal.owners.map(row => `- ${row.repository}: ${row.version}\n`).join('')
      write(join(cwd, 'deploy/tools.lock.json'), pins)
      writeFileSync(join(cwd, 'docker-compose.yml'), compose); writeFileSync(join(cwd, 'docs/kb/deploy.md'), doc)
      await run(process.execPath, ['scripts/kb.mjs', 'touch', 'docs/kb/deploy.md'], cwd)
      await run('npm', ['run', 'kb:log', '--', `release-train-${journal.id}`], cwd)
      await run('npm', ['run', 'kb:index'], cwd)
      await git(cwd, 'add', '--', 'deploy/tools.lock.json', 'docker-compose.yml', 'docs')
      if ((await git(cwd, 'diff', '--cached', '--name-only'))) await git(cwd, 'commit', '-m', `Pin release train ${journal.id}`)
      return await git(cwd, 'rev-parse', 'HEAD')
    }
    if (action === 'coreGate') {
      await refreshCore(cwd, journal)
      if (journal.noTests) log('Core: tests skipped (--no-tests)')
      else { await run('npm', ['ci'], cwd); await run('npm', journal.fromDev ? ['run', 'gate:quick', '--', '--base', 'origin/main'] : ['run', 'gate'], cwd) }
      if ((await git(cwd, 'status', '--porcelain'))) throw Error('Core gate changed release inputs')
    }
    if (action === 'coreMerge' || action === 'corePush') {
      const coreGate = async () => {
        await refreshCore(cwd, journal)
        if (journal.noTests) log('Core: tests skipped (--no-tests)')
        else { await run('npm', ['ci'], cwd); await run('npm', journal.fromDev ? ['run', 'gate:quick', '--', '--base', 'origin/main'] : ['run', 'gate'], cwd) }
        if ((await git(cwd, 'status', '--porcelain'))) throw Error('Core gate changed release inputs')
        journal.results.coreGate = null
      }
      if (!Object.hasOwn(journal.results, 'coreGate')) await coreGate()
      try { await git(cwd, 'push', 'origin', `${journal.results.pin}:refs/heads/dev`) }
      catch (error) {
        if (!/non-fast-forward|fetch first|stale info/i.test(error.message)) throw error
        await git(cwd, 'fetch', 'origin')
        // Replay only the pin commit, preserving concurrent dev changes.
        try { await git(cwd, 'rebase', '--onto', 'origin/dev', `${journal.results.pin}^`) }
        catch (rebaseError) {
          const conflicts = (await git(cwd, 'diff', '--name-only', '--diff-filter=U')).split('\n').filter(Boolean)
          const topics = conflicts.filter(file => file !== kbIndex)
          if (!conflicts.length || topics.some(file => !/^docs\/kb\/[^/]+\.md$/.test(file))) {
            await git(cwd, 'rebase', '--abort'); throw rebaseError
          }
          try {
            if (conflicts.includes(kbIndex)) await git(cwd, 'checkout', '--ours', '--', kbIndex)
            for (const topic of topics) {
              const source = readFileSync(join(cwd, topic), 'utf8')
              const frontmatterEnd = source.indexOf('\n---', 4)
              const marker = source.indexOf('<<<<<<<')
              if (frontmatterEnd < 0 || marker < 0 || marker > frontmatterEnd
                || source.indexOf('<<<<<<<', frontmatterEnd) >= 0)
                throw Error(`KB conflict outside release frontmatter: ${topic}`)
              // During rebase "ours" is concurrent dev. Keep its metadata, while retaining
              // Git's already merged body (including the release pin marker and SHA updates).
              const resolved = source.replace(/<<<<<<<[^\n]*\n([\s\S]*?)=======\n[\s\S]*?>>>>>>>[^\n]*(?:\n|$)/g, '$1')
              if (resolved.includes('<<<<<<<') || resolved.includes('=======') || resolved.includes('>>>>>>>'))
                throw Error(`Unsupported KB frontmatter conflict: ${topic}`)
              writeFileSync(join(cwd, topic), resolved)
              await run(process.execPath, ['scripts/kb.mjs', 'touch', topic], cwd)
            }
            await continueWithKbIndex(cwd, topics)
          } catch (resolutionError) { await git(cwd, 'rebase', '--abort'); throw resolutionError }
        }
        journal.results.pin = (await git(cwd, 'rev-parse', 'HEAD'))
        delete journal.results.coreGate
        await coreGate()
        await git(cwd, 'push', 'origin', `${journal.results.pin}:refs/heads/dev`)
      }
      if (journal.fromDev) return journal.results.pin
      const remote = await git(cwd, 'remote', 'get-url', 'origin')
      const { githubRepository } = await import('./release-train.mjs')
      const slug = githubRepository(remote)
      if (!slug) throw Error('Core GitHub remote required')
      return merge(slug, 'dev', journal.results.pin, journal.core.main)
    }
    if (action === 'readiness' || action === 'preflight') {
      await checkPreflight()
      const rows = await preflightRead('/branches')
      const branches = Array.isArray(rows) ? rows : rows?.branches
      if (!Array.isArray(branches)) throw Error('Invalid Release Center branch list')
      const versions = branches.map(row => row.version).filter(version => /^\d+\.\d+\.\d+$/.test(version))
      versions.sort((a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] })
      const base = action === 'readiness' ? repository : cwd
      const version = nextPatch(versions.at(-1) ?? json(join(base, 'package.json')).version)
      if (action === 'readiness') await withDocker(async () => {})
      return { version }
    }
    const version = journal.results.preflight?.version, branch = `release/${version}`
    if (action === 'branch') {
      checkCorePairs(cwd, journal.owners)
      // A resumed branch may already exist after a lost POST response.
      if (retry && journal.fromDev) {
        const dev = await git(cwd, 'ls-remote', '--exit-code', 'origin', 'refs/heads/dev')
        if (dev.split(/\s/)[0] !== journal.results.pin) throw Error('Core dev moved after gate')
      }
      const findBranch = async () => {
        const rows = await rc('/branches')
        const existing = (Array.isArray(rows) ? rows : rows.branches).find(row => row.branch === branch)
        if (!existing) return
        if (journal.fromDev && existing.fast !== true) throw Error('Release Center did not confirm fast: true for existing branch')
        const expected = journal.fromDev ? journal.results.pin : journal.results.coreMerge
        if (!expected || existing.sha !== expected) throw Error('Core release branch provenance mismatch')
        return existing
      }
      const existing = await findBranch()
      if (existing) return existing
      await checkPreflight()
      const { githubRepository } = await import('./release-train.mjs')
      const slug = githubRepository((await git(cwd, 'remote', 'get-url', 'origin')))
      if (journal.fromDev) {
        await git(cwd, 'fetch', 'origin')
        if ((await git(cwd, 'rev-parse', 'origin/dev')) !== journal.results.pin) throw Error('Core dev moved after gate')
      } else if ((await gh(`/repos/${slug}/commits/main`)).sha !== journal.results.coreMerge) throw Error('Core main moved after gate')
      let response
      try {
        response = await rc('/branches', 'POST', { branch, baseBranch: journal.fromDev ? 'dev' : 'main',
          ...(journal.fromDev ? { fast: true } : {}), ...(env.RELEASE_CENTER_AGENT_ID ? { agentId: env.RELEASE_CENTER_AGENT_ID } : {}) })
      } catch (error) {
        if (!journal.fromDev) throw error
        if (error.transient || error.status === 408 || error.status >= 500) {
          const confirmed = await findBranch()
          if (confirmed) return confirmed
          throw Error(`Creation of ${branch} unconfirmed; branch not found after ${error.message}`)
        }
        if (error.status >= 400 && error.status < 500) {
          const hint = error.message.includes('fast_release_disabled') ? ' Check fastReleaseTestCommand in Release Center.' : ''
          throw Error(`Fast release from dev rejected: ${error.message}${hint}`)
        }
        throw error
      }
      if (journal.fromDev && response.fast !== true) throw Error('Release Center did not confirm fast: true; fast release unsupported or disabled')
      return response
    }
    if (action === 'deploy') {
      // Branch creation itself adds a release record (preparing -> ready); a deployment is a
      // separate record. Wait for the preparation, then reuse only a real deployment record.
      const preparation = journal.results.branch?.id
      if (preparation) {
        for (let attempt = 0; ; attempt++) {
          const prepared = await rc(`/${encodeURIComponent(preparation)}`)
          if (prepared.status === 'ready' || prepared.status === 'released') break
          if (['failed', 'cancelled'].includes(prepared.status)) throw Error(`Core release preparation ${prepared.status}`)
          if (attempt >= 270) throw Error('Timed out waiting for Core release preparation')
          await sleep(10000)
        }
      }
      const rows = await rc(''), releases = Array.isArray(rows) ? rows : rows.releases
      const existing = releases.find(row => row.branch === branch && row.id !== preparation)
      if (existing) return existing
      return rc('/deploy', 'POST', { branch })
    }
    if (action === 'health') {
      const previousDeadline = timing.getStore().deadline
      timing.getStore().deadline = now() + 300000
      let lastVersion = 'unavailable', lastError = 'No health response'
      const expectedCommit = journal.results.branch?.sha
      try {
        for (let attempt = 0; now() < timing.getStore().deadline; attempt++) {
          try {
            const release = await rc(`/${encodeURIComponent(journal.results.deploy.id)}`)
            if (['failed', 'cancelled'].includes(release.status)) throw Error('Core deployment failed')
            let response
            try {
              response = await fetcher(`${env.RELEASE_HEALTH_URL}/api/health`, {
                redirect: 'error', signal: AbortSignal.timeout(Math.min(10000, remaining()))
              })
            } catch (error) {
              throw Object.assign(Error(`Core health unavailable: ${error.message}`), { transient: true })
            }
            if (!response.ok) throw Object.assign(Error(`Core health HTTP ${response.status}`), {
              transient: response.status === 502 || response.status === 503
            })
            let health
            try { health = await response.json() } catch (error) {
              throw Object.assign(Error(`Core health body unavailable: ${error.message}`), { transient: !(error instanceof SyntaxError) })
            }
            lastVersion = health.version ?? 'missing'
            if (health.version !== version) throw Error(`Core health version mismatch: expected ${version}; last observed version: ${lastVersion}`)
            const commit = health.application?.commit ?? health.commit
            if (expectedCommit && commit && commit !== expectedCommit)
              throw Error(`Core health commit mismatch: expected ${expectedCommit}; observed ${commit}; last observed version: ${lastVersion}`)
            return { version }
          } catch (error) {
            // Only transport failures and restart gateway statuses are retryable.
            if (!(error.transient || (Object.hasOwn(error, 'status') &&
              (error.status === undefined || error.status === 502 || error.status === 503)))) throw error
            lastError = error.message
          }
          if (now() >= timing.getStore().deadline) break
          const delay = Math.min(1000 * 2 ** Math.min(attempt, 4), 10000, timing.getStore().deadline - now())
          log(redact(`Core health retry ${attempt + 1} in ${delay}ms: ${lastError}; last observed version: ${lastVersion}`, env))
          await sleep(delay)
        }
        throw Error(`Core health timed out after 5 minutes; last observed version: ${lastVersion}; ${lastError}`)
      } finally { timing.getStore().deadline = previousDeadline }
    }
  }
  return async (...args) => {
    try { return await timing.run({ deadline: Infinity }, () => adapter(...args)) } catch (error) { throw Error(redact(error.message, env)) }
  }
}

// The launcher exposes only a fixed reason code through job status.
export async function runOperatorResume(args, project) {
  try {
    if (!project || args.length !== 3 || args[0] !== 'run' || args[1] !== '--resume') throw Error('not_resumable')
    await runCli(args.slice(1), process.env, project)
  } catch (error) {
    const message = error.message
    const reason = ['project_mismatch', 'not_resumable', 'incomplete_checkpoints', 'journal_changed'].includes(message)
      ? message : error.code === 'EEXIST' ? 'journal_locked'
      : error.code === 'ENOENT' ? 'journal_unavailable'
      : /target changed|does not belong/.test(message) ? 'target_changed'
      : message.includes('Core dev moved') ? 'dev_moved'
      : /provenance mismatch|fast: true for existing branch/.test(message) ? 'branch_conflict'
      : 'resume_failed'
    console.error(reason)
    process.exitCode = 1
  }
}

const coreUiRepository = 'sislex/sislexa-core-ui'

export async function releaseCoreUi(pin, journal, adapter, get, publish) {
  const prefix = '/repos/' + coreUiRepository
  const { sha: dev } = await get(prefix + '/commits/dev')
  const { sha: main } = await get(prefix + '/commits/main')
  const pkg = await get(prefix + '/contents/package.json?ref=' + main)
  const { version } = JSON.parse(Buffer.from(pkg.content, 'base64').toString())
  nextPatch(version)
  if (!pin || pin.repository !== 'https://github.com/' + coreUiRepository || !/^[a-f0-9]{40}$/.test(dev))
    throw Error('Invalid Core UI release inputs')
  if (version.localeCompare(pin.version, 'en', { numeric: true }) > 0) {
    const { reuseRelease: release, skippedRelease } = await inspectRelease(coreUiRepository, version, { main, dev }, get)
    if (skippedRelease) {
      const owner = { repository: coreUiRepository, version, applications: [], skippedRelease }
      await adapter('verifySkipped', owner, { ...journal, owners: [owner], results: {} })
      journal.skippedRelease = skippedRelease
      await publish(version)
      return
    }
    if (!release || release.commit !== main) throw Error('Unverified Core UI publication')
    // Use the train's normal tag, manifest, archive, composition and non-force push checks.
    const owner = { repository: coreUiRepository, version, source: release.commit, applications: [] }
    const ui = { ...journal, owners: [owner], results: { 'owner-0-publish': owner.source } }
    ui.results['owner-0-verify'] = await adapter('verify', owner, ui)
    console.log(`RELEASE reuse core-ui ${version}`)
    for (const action of ['pin', 'coreGate', 'corePush']) ui.results[action] = await adapter(action, null, ui)
    return
  }
  if (version !== pin.version || pin.commit !== main) throw Error('Core UI main and pin disagree')
  if (dev === main) {
    if (!(await pinnedRelease(coreUiRepository, version, main, get)).matchesPinnedCommit) throw Error('Core UI tag mismatch')
    console.log(`RELEASE reuse core-ui ${version}`)
    return
  }
  await publish(version)
}

// A named entry point prevents older train checkouts from ignoring the UI phase.
export function runOperatorUi(apps, publishUi) {
  return runCli(['--apps', apps, '--from-dev', '--no-tests'], process.env, undefined, publishUi)
}

export async function runCli(args, env = process.env, operatorProject = undefined, publishUi = undefined) {
  const options = parseRunArgs(args), repository = resolve(import.meta.dirname, '..')
  if (operatorProject !== undefined && !options.resume) throw Error('not_resumable')
  requireDependencies(repository)
  const { journalDirectory: directory, worktreeRoot } = sislexaPaths({ env, resume: options.resume })
  for (const name of ['RELEASE_CENTER_URL', 'RELEASE_CENTER_PROJECT_ID', 'RELEASE_CENTER_TOKEN']) if (!env[name]) throw Error(`${name} required`)
  if (!(env.GH_TOKEN || env.GITHUB_TOKEN)) throw Error('GitHub token required')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  for (const path of [repository, directory]) {
    const { bavail, bsize } = statfsSync(path)
    if (bavail * bsize < 5 * 1024 ** 3) throw Error('Release requires at least 5 GiB free disk space')
  }
  await withReleaseDocker(async pushLog => {
    let journal
    if (options.resume) journal = json(join(directory, `${options.resume}.json`))
    else journal = createJournal(await planReleaseTrain({ repository, env, worktreeRoot, fromDev: options.fromDev }), options, repository)
    if (journal.schemaVersion !== 1 || journal.repository !== repository || (options.resume && journal.id !== options.resume)) throw Error('Journal does not belong to this checkout')
    const target = { url: env.RELEASE_CENTER_URL, project: env.RELEASE_CENTER_PROJECT_ID,
      agent: env.RELEASE_CENTER_AGENT_ID ?? null, health: env.RELEASE_HEALTH_URL ?? null }
    if (options.resume && JSON.stringify(journal.target) !== JSON.stringify(target)) throw Error('Release Center target changed; restore the original environment before resuming')
    journal.target = target
    if (journal.deploy && !env.RELEASE_HEALTH_URL) throw Error('RELEASE_HEALTH_URL required for deployment')
    const adapter = concreteAdapter({ repository, directory, env, pushLog })
    if (!options.resume || (operatorProject === undefined && !journal.results.pin)) await adapter('readiness', null, journal)
    if (publishUi) {
      const pin = json(join(repository, 'vendor/owner-artifacts.json')).packages.find(row => row.name === '@sislexa/core-ui')
      try { await releaseCoreUi(pin, journal, adapter, githubClient(env.GH_TOKEN || env.GITHUB_TOKEN), publishUi) }
      finally { rmSync(join(directory, journal.id), { recursive: true, force: true }) }
      return
    }
    if (!options.resume && journal.fromDev) {
      const manifest = JSON.parse(execute('git', ['show', journal.core.dev + ':apps/server/cli-download/manifest.json'], repository))
      journal.cli = await inspectCliDownload(manifest.gitHead, githubClient(env.GH_TOKEN || env.GITHUB_TOKEN))
    }
    for (const owner of journal.owners) if (owner.reuseRelease)
      console.log(`RELEASE reuse ${owner.applications.join(',')} ${owner.version}`)
    await executeJournal(journal, directory, adapter, operatorProject)
    if (journal.cli) {
      const { status, sha } = journal.cli
      console.log(`RELEASE cli ${status === 'update' ? 'updated' : status} ${sha}`)
    }
    console.log(`Release train ${journal.id}: completed`)
  }, homedir(), publishUi ? () => {} : undefined, true)
}
