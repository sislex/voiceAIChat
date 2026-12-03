#!/usr/bin/env node
// Minimal Sislexa in one command on macOS, Linux and Windows (plain Node, no dependencies):
//
//   npm run minimal:dev     # working copies, no Docker: UI http://127.0.0.1:29273 (admin / see .public/dev/.env)
//   npm run minimal:prod    # published releases in Docker: http://localhost:29080
//   npm run minimal:stop    # stops both; data stays (public:docker:down removes the Docker volumes)
//
// The first run prepares everything it needs: Core dependencies, and for dev the Identity, Billing,
// Storage and Core UI working copies (cloned from the dev branch into --workspace, default
// ~/sislexa-dev) with their dependencies. Extra options are passed to scripts/public-build.mjs,
// e.g. `npm run minimal:dev -- --detach` keeps dev running in the background.
import { existsSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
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
function install(dir) {
  if (existsSync(join(dir, 'node_modules'))) return
  console.log(`[minimal] installing dependencies in ${dir}`)
  if (!sh('npm', ['ci', '--no-audit', '--no-fund'], dir)) { console.error(`minimal: npm ci failed in ${dir}`); process.exit(1) }
}
/** Reads --workspace from the forwarded options (the same option public-build.mjs uses). */
export function workspaceOf(args, home = homedir()) {
  const index = args.findIndex(arg => arg === '--workspace' || arg.startsWith('--workspace='))
  if (index < 0) return join(home, 'sislexa-dev')
  return resolve(args[index].includes('=') ? args[index].split('=').slice(1).join('=') : args[index + 1])
}
function prepareWorkspace(root) {
  mkdirSync(root, { recursive: true })
  for (const [name, url] of Object.entries(COMPONENTS)) {
    const dir = join(root, name)
    if (!existsSync(join(dir, 'package.json'))) {
      console.log(`[minimal] cloning ${name} (dev) into ${dir}`)
      if (!sh('git', ['clone', '--branch', 'dev', url, dir], root)) { console.error(`minimal: git clone ${url} failed (check GitHub access)`); process.exit(1) }
    }
    install(dir)
  }
}
function build(command, args) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', join(repository, 'scripts', 'public-build.mjs'), command, ...args], { cwd: repository, stdio: 'inherit', windowsHide: true })
  return result.status ?? 1
}

export function main(argv = process.argv.slice(2)) {
  const [mode, ...args] = argv
  if (!['dev', 'prod', 'stop'].includes(mode)) {
    console.error('Usage: node scripts/minimal.mjs dev|prod|stop [public-build options]')
    return 2
  }
  need('git', ['--version'], 'Git is required (https://git-scm.com)')
  install(repository)
  if (mode === 'dev') {
    prepareWorkspace(workspaceOf(args))
    return build('dev', args)
  }
  if (mode === 'prod') {
    need('docker', ['info'], 'Docker is required and must be running (Docker Desktop on macOS/Windows)')
    return build('docker', args)
  }
  const dev = build('dev-stop', args)
  const docker = sh('docker', ['info'], repository, { quiet: true }) ? build('docker-stop', args) : 0
  return dev || docker
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main()
