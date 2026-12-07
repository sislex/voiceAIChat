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
// `--keep-branches` skips the switch and runs whatever is checked out.
//
// Models use SISLEXA_MODEL_API_TOKEN, SISLEXA_MODEL_API_URL and SISLEXA_MODEL_API_CA
// from this repository's .env; CLI options override process variables, which override .env.
// A missing project token is migrated once from the workspace thin client's .env, together
// with its URL and <workspace>/env/prod-caddy-root.crt when present (project .env mode 0600).
//
// Each mode has its own database (dev: SQLite files in .public/dev/data, Docker: its own Postgres
// volume), never production. Every start ensures the users admin/123 and user/123.
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { devWorkspace } from './sislexa-paths.mjs'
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
  if (dirty) return `uncommitted changes on ${branch || 'a detached HEAD'}; commit or stash them, or pass --keep-branches`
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
function install(dir) {
  if (installedFromLock(dir)) return
  // A missing stamp also covers node_modules left from another branch or an older lock file.
  console.log(`[minimal] installing dependencies in ${dir} (package-lock.json changed or not installed by minimal)`)
  if (!sh('npm', ['ci', '--no-audit', '--no-fund'], dir)) { console.error(`minimal: npm ci failed in ${dir}`); process.exit(1) }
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
/** Resolve project model settings without loading unrelated Core variables into the child. */
export function modelApiDefaults(args, root, environment = process.env, project = repository, log = console.log) {
  const file = join(project, '.env')
  const original = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const values = parseEnv(original)
  if (!values.SISLEXA_MODEL_API_TOKEN) {
    const legacy = join(root, 'sislexa-core-ui', 'apps', 'thin-client', 'server', '.env')
    const old = existsSync(legacy) ? parseEnv(readFileSync(legacy, 'utf8')) : {}
    if (old.SISLEXA_TOKEN) {
      const ca = join(root, 'env', 'prod-caddy-root.crt')
      const migrated = {
        SISLEXA_MODEL_API_TOKEN: old.SISLEXA_TOKEN,
        SISLEXA_MODEL_API_URL: old.SISLEXA_CORE_URL
          ? old.SISLEXA_CORE_URL.replace(/\/+$/, '') + '/api/model-runner'
          : 'https://89.125.68.35/api/model-runner',
        SISLEXA_MODEL_API_CA: existsSync(ca) ? ca : ''
      }
      const lines = []
      for (const [key, value] of Object.entries(migrated)) {
        // An empty token assignment is preserved; the appended assignment takes precedence.
        if (key === 'SISLEXA_MODEL_API_TOKEN' || !(key in values)) {
          const quote = !value.includes("'") ? "'" : '"'
          if (value.includes(quote) || /[\r\n]/.test(value)) throw Error('minimal: cannot migrate model API setting to .env')
          lines.push(key + '=' + quote + value + quote)
          values[key] = value
        }
      }
      if (existsSync(file)) chmodSync(file, 0o600)
      appendFileSync(file, (original && !original.endsWith('\n') ? '\n' : '') + lines.join('\n') + '\n', { mode: 0o600 })
      chmodSync(file, 0o600)
      log('[minimal] model API token migrated to ' + file)
    }
  }
  const resolved = { ...environment }
  for (const key of ['SISLEXA_MODEL_API_TOKEN', 'SISLEXA_MODEL_API_URL', 'SISLEXA_MODEL_API_CA']) {
    if (resolved[key] === undefined && values[key] !== undefined) resolved[key] = values[key]
  }
  const has = option => args.some(arg => arg === option || arg.startsWith(option + '='))
  // public-build prefers token files; an explicit CLI token must still beat an inherited file.
  if (has('--model-api-token')) delete resolved.SISLEXA_MODEL_API_TOKEN_FILE
  if (!has('--model-api-token') && !has('--model-api-token-file') &&
      !resolved.SISLEXA_MODEL_API_TOKEN && !resolved.SISLEXA_MODEL_API_TOKEN_FILE) {
    log('[minimal] no model API token found; add SISLEXA_MODEL_API_TOKEN to ' + file +
      '; models use the configured runner (see deploy/public/README.md)')
  }
  return resolved
}
/** Local stands always get the test users admin/123 and user/123 (--test-users-password changes it). */
const withTestUsers = args => args.includes('--test-users') ? args : [...args, '--test-users']
function withModelApi(args) {
  const root = workspaceOf(args)
  return { args: withTestUsers([...args, '--workspace', root]), environment: modelApiDefaults(args, root) }
}
function build(command, args, environment = process.env) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', join(repository, 'scripts', 'public-build.mjs'), command, ...args], { cwd: repository, env: environment, stdio: 'inherit', windowsHide: true })
  return result.status ?? 1
}

export function main(argv = process.argv.slice(2)) {
  const [mode, ...args] = argv
  if (!['dev', 'prod', 'stop'].includes(mode)) {
    console.error('Usage: node scripts/minimal.mjs dev|prod|stop [public-build options]')
    return 2
  }
  need('git', ['--version'], 'Git is required (https://git-scm.com)')
  const toDev = mode === 'dev' && !args.includes('--keep-branches')
  const forwarded = args.filter(arg => arg !== '--keep-branches')
  if (toDev) onDev(repository)
  install(repository)
  if (mode === 'dev') {
    prepareWorkspace(workspaceOf(forwarded), toDev)
    const model = withModelApi(forwarded)
    return build('dev', model.args, model.environment)
  }
  if (mode === 'prod') {
    need('docker', ['info'], 'Docker is required and must be running (Docker Desktop on macOS/Windows)')
    const model = withModelApi(args)
    return build('docker', model.args, model.environment)
  }
  const dev = build('dev-stop', args)
  const docker = sh('docker', ['info'], repository, { quiet: true }) ? build('docker-stop', args) : 0
  return dev || docker
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main()
