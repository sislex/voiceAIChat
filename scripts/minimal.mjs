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
// Models require a production Core API token. Explicit --model-api-* options and environment
// variables override saved state; otherwise preserve the saved API token or read the project .env,
// falling back to <workspace>/sislexa-core-ui/apps/thin-client/server/.env and
// <workspace>/env/prod-caddy-root.crt (when those files exist).
//
// Each mode has its own database (dev: SQLite files in .public/dev/data, Docker: its own Postgres
// volume), never production. Every start ensures the users admin/123 and user/123.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { devWorkspace } from './sislexa-paths.mjs'
import { assertDevAvailable, parseEnv } from './public-build.mjs'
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

function sh(cmd, args, cwd, { quiet = false } = {}) {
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
function onDev(dir) {
  const problem = syncToDev(dir)
  if (problem) { console.error(`minimal: ${dir}: ${problem}`); process.exit(1) }
  const head = git(dir, ['rev-parse', '--short', 'HEAD']).out
  const latest = head === git(dir, ['rev-parse', '--short', 'origin/dev']).out
  console.log(`[minimal] ${dir}: ${head}${latest ? ' (origin/dev)' : ' (behind origin/dev)'}`)
}
const STAMP = join('node_modules', '.minimal-lock')
/** Whether node_modules was installed by this script from the current package-lock.json. */
export function installedFromLock(dir) {
  const stamp = join(dir, STAMP)
  return existsSync(stamp) && readFileSync(stamp, 'utf8') === createHash('sha256').update(lockOf(dir)).digest('hex')
}
export function install(dir, run = sh) {
  if (installedFromLock(dir)) return
  // A missing stamp also covers node_modules left from another branch or an older lock file.
  console.log(`[minimal] installing dependencies in ${dir} (package-lock.json changed or not installed by minimal)`)
  if (!run('npm', ['ci', '--allow-remote=all', '--no-audit', '--no-fund'], dir)) { console.error(`minimal: npm ci failed in ${dir}`); process.exit(1) }
  writeFileSync(join(dir, STAMP), createHash('sha256').update(lockOf(dir)).digest('hex'))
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
export function withModelApi(args, mode, environment = process.env, project = repository) {
  const root = workspaceOf(args, homedir(), environment)
  const stateFile = join(stateOf(args, mode, project), '.env')
  const saved = existsSync(stateFile) ? parseEnv(readFileSync(stateFile, 'utf8')) : {}
  const projectFile = join(project, '.env')
  const projectEnv = existsSync(projectFile) ? parseEnv(readFileSync(projectFile, 'utf8')) : {}
  const explicit = args.some(arg => arg.startsWith('--model-api-')) || Object.keys(environment).some(key => key.startsWith('SISLEXA_MODEL_API_'))
  const extra = explicit || (saved.PUBLIC_CHAT_MODEL_API === 'true' && saved.PUBLIC_RUNNER_TOKEN?.trim()) ? []
    : (projectEnv.SISLEXA_MODEL_API_TOKEN || projectEnv.SISLEXA_TOKEN)
      ? ['--model-api-token-file', projectFile]
      : modelApiDefaults(args, root, environment)
  return [...args, '--workspace', root, ...extra, '--require-model-api']
}
function stateOf(args, mode, project = repository) {
  const index = args.indexOf('--state')
  return resolve(index >= 0 ? args[index + 1] : join(project, '.public', mode === 'prod' ? 'docker' : 'dev'))
}
function build(command, args) {
  const loader = ['dev', 'docker'].includes(command) ? ['--import', 'tsx'] : []
  const result = spawnSync(process.execPath, [...loader, join(repository, 'scripts', 'public-build.mjs'), command, ...args], { cwd: repository, stdio: 'inherit', windowsHide: true })
  return result.status ?? 1
}

export async function main(argv = process.argv.slice(2)) {
  const [mode, ...args] = argv
  if (!['dev', 'prod', 'stop', 'status'].includes(mode)) {
    console.error('Usage: node scripts/minimal.mjs dev|prod|stop|status [public-build options]')
    return 2
  }
  // Recovery and inspection must work even when node_modules is missing or damaged.
  if (mode === 'stop' || mode === 'status') {
    const dev = build(mode === 'stop' ? 'dev-stop' : 'dev-status', args)
    const docker = sh('docker', ['info'], repository, { quiet: true })
      ? build(mode === 'stop' ? 'docker-stop' : 'docker-status', args) : 0
    return dev || docker
  }
  if (mode === 'dev') await assertDevAvailable(stateOf(args, mode))
  need('git', ['--version'], 'Git is required (https://git-scm.com)')
  const toDev = mode === 'dev' && !args.includes('--keep-branches')
  const forwarded = args.filter(arg => arg !== '--keep-branches')
  if (toDev) onDev(repository)
  install(repository)
  if (mode === 'dev') {
    prepareWorkspace(workspaceOf(forwarded), toDev)
    return build('dev', withTestUsers(withModelApi(forwarded, mode)))
  }
  if (mode === 'prod') {
    need('docker', ['info'], 'Docker is required and must be running (Docker Desktop on macOS/Windows)')
    return build('docker', withTestUsers(withModelApi(args, mode)))
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(code => { process.exitCode = code }).catch(error => { console.error(`minimal: ${error.message}`); process.exitCode = 1 })
