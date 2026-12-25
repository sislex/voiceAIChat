#!/usr/bin/env node
// Minimal Sislexa in one command on macOS, Linux and Windows (plain Node, no dependencies):
//
//   npm run minimal:dev     # working copies, no Docker: UI http://127.0.0.1:29273 (admin / see .public/dev/.env)
//   npm run minimal:prod    # published releases in Docker: http://localhost:29080
//   npm run minimal:stop    # stops both; data stays (public:docker:down removes the Docker volumes)
//
// The first run prepares everything it needs: Core dependencies, and for dev the Identity, Billing,
// Storage and Core UI working copies (cloned from the dev branch into --workspace, default
// $SISLEXA_HOME/dev, with SISLEXA_HOME defaulting to ~/.sislexa) with their dependencies. Extra options are passed to scripts/public-build.mjs,
// e.g. `npm run minimal:dev -- --detach` keeps dev running in the background.
//
// Dev always runs from the `dev` branch: this repository and every component working copy are
// switched to `dev` and fast-forwarded to origin/dev before the start. Dependencies are (re)installed
// whenever package-lock.json differs from the one of the last install by this script. A copy with uncommitted changes outside `dev` stops the start;
// `npm run minimal:dev -- --keep-branches` skips the switch and runs whatever is checked out.
//
// Models come from another Core and need its address and an API token. Both live in the project
// .env (SISLEXA_CORE_URL, SISLEXA_TOKEN): every start prints the address and says that the token is
// set, and asks in the console for whichever is missing, then saves the answer there. Explicit
// --model-api-* options and SISLEXA_MODEL_API_* variables skip the questions and override everything.
// Without a console (--detach from a service, CI) nothing is asked: the token saved by an earlier
// start is kept, then <workspace>/sislexa-core-ui/apps/thin-client/server/.env is tried.
// <workspace>/env/prod-caddy-root.crt, when present, is trusted as the Core's private certificate.
//
// Each mode has its own database (dev: SQLite files in the private state directory, Docker: its own Postgres
// volume), never production. Every start ensures the users admin/123 and user/123.
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { devWorkspace } from './sislexa-paths.mjs'
import { assertDevAvailable, DEFAULT_MODEL_API_URL, devConfig, options, parseEnv } from './public-build.mjs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WINDOWS = process.platform === 'win32'

/** Component working copies used by the dev mode, cloned from these repositories when missing. */
export const COMPONENTS = {
  identity: 'https://github.com/sislex/identity.git',
  billing: 'https://github.com/sislex/billing.git',
  storage: 'https://github.com/sislex/storage.git',
  'sislexa-core-ui': 'https://github.com/sislex/sislexa-core-ui.git'
}

export function sh(cmd, args, cwd, { quiet = false } = {}) {
  // npm/npx are .cmd shims on Windows and need a shell there.
  const result = spawnSync(cmd, args, { cwd, stdio: quiet ? 'ignore' : 'inherit', shell: WINDOWS && ['npm', 'npx'].includes(cmd), windowsHide: true })
  return result.status === 0
}
function need(cmd, args, hint) {
  if (!sh(cmd, args, repository, { quiet: true })) { console.error(`minimal: ${hint}`); process.exit(1) }
}
function git(dir, args) {
  const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true })
  return { ok: result.status === 0, out: (result.stdout ?? '').trim(), err: (result.stderr ?? '').trim() }
}
const lockOf = dir => existsSync(join(dir, 'package-lock.json')) ? readFileSync(join(dir, 'package-lock.json'), 'utf8') : ''
/**
 * Puts a working copy on origin/dev. Returns null when done, otherwise the reason it cannot be
 * switched safely (local changes on another branch, or a local dev that diverged from origin/dev).
 */
export function syncToDev(dir, run = git) {
  if (!run(dir, ['fetch', '--quiet', 'origin', 'dev']).ok) return 'git fetch origin dev failed (check GitHub access)'
  const branch = run(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']).out
  const dirty = run(dir, ['status', '--porcelain', '--untracked-files=no']).out !== ''
  if (branch === 'dev') {
    if (dirty) { console.warn(`[minimal] ${dir}: uncommitted changes on dev, not updated`); return null }
    return run(dir, ['merge', '--ff-only', '--quiet', 'origin/dev']).ok ? null : 'local dev diverged from origin/dev'
  }
  if (dirty) return `uncommitted changes on ${branch || 'a detached HEAD'}; commit or stash them, or run npm run minimal:dev -- --keep-branches`
  // A dev branch checked out in another worktree cannot be checked out here: use a detached origin/dev.
  if (run(dir, ['checkout', '--quiet', 'dev']).ok) return run(dir, ['merge', '--ff-only', '--quiet', 'origin/dev']).ok ? null : 'local dev diverged from origin/dev'
  return run(dir, ['checkout', '--quiet', '--detach', 'origin/dev']).ok ? null : 'git checkout origin/dev failed'
}
export function onDev(dir) {
  const problem = syncToDev(dir)
  if (problem) { console.error(`minimal: ${dir}: ${problem}`); process.exit(1) }
  const head = git(dir, ['rev-parse', '--short', 'HEAD']).out
  const latest = head === git(dir, ['rev-parse', '--short', 'origin/dev']).out
  console.log(`[minimal] ${dir}: ${head}${latest ? ' (origin/dev)' : ' (behind origin/dev)'}`)
}
const STAMP = join('node_modules', '.minimal-lock')
/** Whether node_modules was installed by this script from the current package-lock.json. */
export function dependencyFingerprint(dir, platform = process.platform, arch = process.arch, abi = process.versions.modules) {
  return createHash('sha256').update(JSON.stringify({ lock: lockOf(dir), platform, arch, abi })).digest('hex')
}
export function installedFromLock(dir) {
  const stamp = join(dir, STAMP)
  return existsSync(stamp) && readFileSync(stamp, 'utf8') === dependencyFingerprint(dir)
}
export function install(dir, run = sh) {
  if (installedFromLock(dir)) return
  // A missing stamp also covers node_modules left from another branch or an older lock file.
  console.log(`[minimal] installing dependencies in ${dir} (package-lock.json changed or not installed by minimal)`)
  if (!run('npm', ['ci', '--allow-remote=all', '--no-audit', '--no-fund'], dir)) { console.error(`minimal: npm ci failed in ${dir}`); process.exit(1) }
  writeFileSync(join(dir, STAMP), dependencyFingerprint(dir))
}
/** Reads --workspace from the forwarded options (the same option public-build.mjs uses). */
export function workspaceOf(args, home = homedir(), env = process.env) {
  const index = args.findIndex(arg => arg === '--workspace' || arg.startsWith('--workspace='))
  if (index < 0) return devWorkspace({ home, env })
  return resolve(args[index].includes('=') ? args[index].split('=').slice(1).join('=') : args[index + 1])
}
function prepareWorkspace(root, toDev) {
  mkdirSync(root, { recursive: true })
  for (const [name, url] of Object.entries(COMPONENTS)) {
    const dir = join(root, name)
    if (!existsSync(join(dir, 'package.json'))) {
      console.log(`[minimal] cloning ${name} (dev) into ${dir}`)
      if (!sh('git', ['clone', '--branch', 'dev', url, dir], root)) { console.error(`minimal: git clone ${url} failed (check GitHub access)`); process.exit(1) }
    } else if (toDev) onDev(dir)
    install(dir)
  }
}
/** Default model API options: the thin client token of the workspace instead of an LLM runner. */
export function modelApiDefaults(args, root, environment = process.env, exists = existsSync) {
  const given = args.some(arg => arg.startsWith('--model-api-')) || Object.keys(environment).some(key => key.startsWith('SISLEXA_MODEL_API_'))
  if (given) return []
  const tokenFile = join(root, 'sislexa-core-ui', 'apps', 'thin-client', 'server', '.env')
  if (!exists(tokenFile)) return []
  const ca = join(root, 'env', 'prod-caddy-root.crt')
  return ['--model-api-token-file', tokenFile, ...(exists(ca) ? ['--model-api-ca', ca] : [])]
}
/** Local stands always get the test users admin/123 and user/123 (--test-users-password changes it). */
const withTestUsers = args => args.includes('--test-users') ? args : [...args, '--test-users']
const MODEL_API_PATH = '/api/model-runner'
const explicitModelApi = (args, environment) => args.some(arg => arg.startsWith('--model-api-')) || Object.keys(environment).some(key => key.startsWith('SISLEXA_MODEL_API_'))
export const readEnvFile = file => existsSync(file) ? parseEnv(readFileSync(file, 'utf8').replaceAll('\r', '')) : {}
const tokenOf = values => (values.SISLEXA_MODEL_API_TOKEN || values.SISLEXA_TOKEN || '').trim()
const coreOf = values => (values.SISLEXA_CORE_URL || '').trim().replace(/\/+$/, '')

/** Sets KEY=value lines in an env file, keeping every other line; the file holds a secret. */
export function saveEnvValues(file, values) {
  mkdirSync(dirname(file), { recursive: true })
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : []
  while (lines.length && !lines.at(-1).trim()) lines.pop()
  for (const [key, value] of Object.entries(values)) {
    const at = lines.findIndex(line => line.trim().startsWith(`${key}=`))
    if (at >= 0) lines[at] = `${key}=${value}`
    else lines.push(`${key}=${value}`)
  }
  writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 })
  try { chmodSync(file, 0o600) } catch { /* Windows keeps the profile ACL */ }
}

/** Console questions; a secret answer is not echoed. */
export function consoleAsk(question, { secret = false } = {}) {
  return new Promise((resolveAnswer) => {
    const io = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    let muted = false
    const write = io._writeToOutput.bind(io)
    io._writeToOutput = text => { if (!muted || /[\r\n]/.test(text)) write(muted ? text.replace(/[^\r\n]/g, '') : text) }
    io.question(question, (answer) => { io.close(); if (secret) process.stdout.write('\n'); resolveAnswer(answer.trim()) })
    muted = secret
  })
}

/**
 * The Core address and API token of the stand's models, kept in the project .env. Shows what is
 * there (never the token itself) and asks for what is missing when there is a console to ask in.
 */
export async function ensureCredentials(args, mode, {
  environment = process.env, project = repository, interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  ask = consoleAsk, log = console.log, modelApi = true
} = {}) {
  // `modelApi: false` — the thin client: no model API overrides, no stand state, SISLEXA_TOKEN only.
  if (modelApi && explicitModelApi(args, environment)) return
  const file = join(project, '.env')
  const current = readEnvFile(file)
  const saved = modelApi ? readEnvFile(join(stateOf(args, mode, project, environment), '.env')) : {}
  const savedToken = saved.PUBLIC_CHAT_MODEL_API === 'true' && Boolean(saved.PUBLIC_RUNNER_TOKEN?.trim())
  let core = coreOf(current)
  let token = modelApi ? tokenOf(current) : (current.SISLEXA_TOKEN || '').trim()
  if (core) log(`Sislexa Core URL: ${core} (${file})`)
  if (token) log(`Sislexa API token: already set in ${file}`)
  if ((core && token) || !interactive) return
  const answers = {}
  if (!core) {
    const suggested = (savedToken && saved.PUBLIC_RUNNER_URL?.endsWith(MODEL_API_PATH) ? saved.PUBLIC_RUNNER_URL : DEFAULT_MODEL_API_URL).slice(0, -MODEL_API_PATH.length)
    for (;;) {
      core = (await ask(`Sislexa Core URL [${suggested}]: `) || suggested).replace(/\/+$/, '')
      if (URL.canParse(core) && /^https?:$/.test(new URL(core).protocol)) break
      log('Enter an address such as https://core.example')
    }
    answers.SISLEXA_CORE_URL = core
  }
  if (!token) {
    const hint = savedToken ? ' (Enter keeps the token of the previous start)' : ''
    for (let attempt = 0; attempt < 3 && !token; attempt++) {
      token = await ask(`Sislexa API token, full access${hint}: `, { secret: true })
      if (!token && savedToken) break
      if (/\s/.test(token)) { log('A token has no spaces'); token = '' }
    }
    if (!token && !savedToken) throw Error('An API token is required: create a full-access token in the Core profile and start again')
    if (token) answers.SISLEXA_TOKEN = token
  }
  saveEnvValues(file, answers)
  log(`Saved to ${file}`)
}

export function withModelApi(args, mode, environment = process.env, project = repository, exists = existsSync) {
  const root = workspaceOf(args, homedir(), environment)
  const saved = readEnvFile(join(stateOf(args, mode, project, environment), '.env'))
  const projectFile = join(project, '.env')
  const projectEnv = readEnvFile(projectFile)
  const savedToken = saved.PUBLIC_CHAT_MODEL_API === 'true' && Boolean(saved.PUBLIC_RUNNER_TOKEN?.trim())
  const caFile = join(root, 'env', 'prod-caddy-root.crt')
  const ca = exists(caFile) ? ['--model-api-ca', caFile] : []
  // The project .env is where the owner keeps and edits the credentials, so it wins over the copy
  // an earlier start saved in the state.
  const extra = explicitModelApi(args, environment) ? []
    : tokenOf(projectEnv) ? ['--model-api-token-file', projectFile, ...ca]
      : savedToken ? (coreOf(projectEnv) ? ['--model-api-url', coreOf(projectEnv) + MODEL_API_PATH] : [])
        : modelApiDefaults(args, root, environment)
  const web = environment.SISLEXA_WEB ?? projectEnv.SISLEXA_WEB
  return [...args, '--workspace', root, ...extra, ...(web ? ['--web', web] : []), '--require-model-api']
}
function stateOf(args, mode, project, environment) {
  const opts = options(args)
  return mode === 'prod' ? resolve(opts.state ?? join(project, '.public', 'docker')) : devConfig(opts, project, environment).state
}
function build(command, args) {
  const loader = ['dev', 'docker'].includes(command) ? ['--import', 'tsx'] : []
  const result = spawnSync(process.execPath, [...loader, join(repository, 'scripts', 'public-build.mjs'), command, ...args], { cwd: repository, stdio: 'inherit', windowsHide: true })
  return result.status ?? 1
}

export function startDev(root, args, run = sh, start = build) {
  const identity = join(root, 'identity')
  if (!run('npm', ['run', 'build:ui'], identity)) {
    console.error('minimal: Identity UI build failed')
    return 1
  }
  for (const app of ['login', 'account']) {
    const index = join(identity, 'apps', app, 'dist', 'index.html')
    if (!existsSync(index)) {
      console.error('minimal: missing Identity UI page ' + index)
      return 1
    }
  }
  return start('dev', args)
}

export async function main(argv = process.argv.slice(2)) {
  const [mode, ...args] = argv
  if (!['dev', 'prod', 'stop', 'status'].includes(mode)) {
    console.error('Usage: node scripts/minimal.mjs dev|prod|stop|status [public-build options]')
    return 2
  }
  if (mode === 'prod' && args.some(arg => arg.split('=')[0] === '--studio-demo')) {
    throw Error('--studio-demo is only available in native dev')
  }
  // Recovery and inspection must work even when node_modules is missing or damaged.
  const config = mode === 'prod' ? null : devConfig(options(args))
  if (mode === 'stop' || mode === 'status') {
    const dev = build(mode === 'stop' ? 'dev-stop' : 'dev-status', args)
    if (config.instance) return dev
    const docker = sh('docker', ['info'], repository, { quiet: true })
      ? build(mode === 'stop' ? 'docker-stop' : 'docker-status', args) : 0
    return dev || docker
  }
  if (mode === 'dev') await assertDevAvailable(config.state, config.ports, config.instance)
  need('git', ['--version'], 'Git is required (https://git-scm.com)')
  const toDev = mode === 'dev' && !args.includes('--keep-branches')
  const forwarded = args.filter(arg => arg !== '--keep-branches')
  // Asked first: the installs below take minutes and must not end in a question nobody is watching.
  await ensureCredentials(forwarded, mode)
  if (toDev) onDev(repository)
  install(repository)
  if (mode === 'dev') {
    prepareWorkspace(workspaceOf(forwarded), toDev)
    return startDev(workspaceOf(forwarded), withTestUsers(withModelApi(forwarded, mode)))
  }
  if (mode === 'prod') {
    need('docker', ['info'], 'Docker is required and must be running (Docker Desktop on macOS/Windows)')
    return build('docker', withTestUsers(withModelApi(args, mode)))
  }
}

function isEntryPoint(script) {
  if (!script) return false
  try {
    // Node can keep a junction or symlink in argv while resolving the module URL.
    return realpathSync.native(script) === realpathSync.native(fileURLToPath(import.meta.url))
  } catch {
    // An importer such as node -e can supply a non-file argument.
    return false
  }
}

if (isEntryPoint(process.argv[1])) main().then(code => { process.exitCode = code }).catch(error => { console.error(`minimal: ${error.message}`); process.exitCode = 1 })
