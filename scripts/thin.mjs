#!/usr/bin/env node
// Sislexa thin client in one command (plain Node, no dependencies of this repository):
//
//   npm run thin         # Docker, the Core UI version of the Core it connects to: http://127.0.0.1:5280
//   npm run thin:dev     # no Docker: Core UI working copy on the dev branch with Vite, http://127.0.0.1:5273
//   npm run thin:stop    # removes the Docker container (the image and the settings stay)
//
// The thin client is the Core UI plus a local proxy that signs every request with the user's API
// token; it lives in the Core UI repository (apps/thin-client). This script prepares everything a
// first start needs: it asks for the Core address and the API token when the project .env does not
// have them (SISLEXA_CORE_URL, SISLEXA_TOKEN — the same file `npm run minimal:dev` uses; a set token
// is acknowledged, never printed), finds or asks for the Core's root certificate when its HTTPS
// certificate is not publicly trusted (SISLEXA_CORE_CA), clones the Core UI into
// $SISLEXA_HOME/dev/sislexa-core-ui (default ~/.sislexa/dev) when it is not there, and starts it.
// THIN_PORT changes the port; --workspace <dir> changes where the Core UI copy lives.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import https from 'node:https'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { rootCertificates } from 'node:tls'
import { fileURLToPath } from 'node:url'
import { COMPONENTS, consoleAsk, ensureCredentials, install, onDev, readEnvFile, saveEnvValues, sh, workspaceOf } from './minimal.mjs'
import { sislexaRoot } from './sislexa-paths.mjs'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WINDOWS = process.platform === 'win32'
const CONTAINER = 'sislexa-thin-client'
const CA_NAME = 'prod-caddy-root.crt'
const UNTRUSTED = new Set(['SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT', 'CERT_UNTRUSTED'])

/** Whether the Core answers at this address: 'ok', 'untrusted' (its certificate is not trusted) or 'unreachable'. */
export function probeCore(core, caFile, request = https.get) {
  if (!core.startsWith('https:')) return Promise.resolve('ok')
  return new Promise((done) => {
    let ca
    try { ca = caFile ? [...rootCertificates, readFileSync(caFile, 'utf8')] : undefined } catch { return done('untrusted') }
    const req = request(`${core}/api/health`, { ...(ca ? { ca } : {}), timeout: 10_000 }, (res) => { res.resume(); done('ok') })
    req.on('timeout', () => req.destroy(Object.assign(Error('timeout'), { code: 'ETIMEDOUT' })))
    req.on('error', error => done(UNTRUSTED.has(error.code) ? 'untrusted' : 'unreachable'))
  })
}

/** Root certificates this machine may already have for the Core, most specific first. */
export function knownCertificates(workspace, { environment = process.env, home = homedir() } = {}) {
  return [join(workspace, 'env', CA_NAME), join(sislexaRoot({ env: environment, home }), 'env', CA_NAME)]
}

/**
 * The root certificate to trust for the Core, or '' when its certificate is publicly trusted.
 * A certificate named in .env or the environment is used as is; otherwise a known file that makes
 * the Core verifiable is taken, and with a console the path is asked and saved to .env.
 */
export async function ensureCertificate(core, {
  project = repository, workspace, environment = process.env, interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  ask = consoleAsk, log = console.log, probe = probeCore, exists = existsSync
} = {}) {
  const file = join(project, '.env')
  const named = (environment.SISLEXA_CORE_CA ?? readEnvFile(file).SISLEXA_CORE_CA ?? '').trim()
  if (named) {
    if (!exists(named)) throw Error(`SISLEXA_CORE_CA points to a missing file: ${named}`)
    log(`Sislexa Core certificate: ${named}`)
    return named
  }
  const state = await probe(core)
  if (state === 'ok') return ''
  if (state === 'unreachable') { log(`Warning: ${core} did not answer; starting anyway`); return '' }
  for (const candidate of knownCertificates(workspace, { environment })) {
    if (exists(candidate) && await probe(core, candidate) === 'ok') { log(`Sislexa Core certificate: ${candidate}`); return candidate }
  }
  if (!interactive) throw Error(`The certificate of ${core} is not trusted: set SISLEXA_CORE_CA in ${file} to the Core's root certificate file`)
  log(`The certificate of ${core} is not publicly trusted.`)
  for (;;) {
    const answer = (await ask('Path to the Core root certificate (.crt/.pem): ')).replace(/^(['"])(.*)\1$/, '$2').replace(/^~(?=[\\/])/, homedir())
    if (!answer) throw Error('A root certificate is required for this Core address')
    const path = resolve(answer)
    if (exists(path) && await probe(core, path) === 'ok') {
      saveEnvValues(file, { SISLEXA_CORE_CA: path })
      log(`Saved to ${file}`)
      return path
    }
    log(exists(path) ? 'The Core certificate does not verify against that file' : `No such file: ${path}`)
  }
}

/** The two values the thin client reads, in a file of their own: the project .env may hold more. */
export function writeClientEnv(project, values) {
  const file = join(project, '.public', 'thin', '.env')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `SISLEXA_CORE_URL=${values.SISLEXA_CORE_URL}\nSISLEXA_TOKEN=${values.SISLEXA_TOKEN}\n`, { mode: 0o600 })
  try { chmodSync(file, 0o600) } catch { /* Windows keeps the profile ACL */ }
  return file
}

function coreUi(workspace, toDev) {
  const dir = join(workspace, 'sislexa-core-ui')
  if (!existsSync(join(dir, 'package.json'))) {
    mkdirSync(workspace, { recursive: true })
    console.log(`[thin] cloning the Core UI (dev) into ${dir}`)
    if (!sh('git', ['clone', '--branch', 'dev', COMPONENTS['sislexa-core-ui'], dir], workspace)) throw Error('git clone of the Core UI failed (check GitHub access)')
  } else if (toDev) onDev(dir)
  return dir
}

export async function main(argv = process.argv.slice(2)) {
  const [mode, ...args] = argv
  if (!['docker', 'dev', 'stop'].includes(mode)) {
    console.error('Usage: node scripts/thin.mjs docker|dev|stop [--workspace <dir>] [--keep-branches]')
    return 2
  }
  if (mode === 'stop') {
    spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore', windowsHide: true })
    console.log('Thin client container removed')
    return 0
  }
  if (!sh('git', ['--version'], repository, { quiet: true })) throw Error('Git is required (https://git-scm.com)')
  if (mode === 'docker' && !sh('docker', ['info'], repository, { quiet: true })) throw Error('Docker is required and must be running (or use npm run thin:dev)')
  // Asked first: cloning and building take minutes and must not end in a question nobody is watching.
  await ensureCredentials([], 'dev', { modelApi: false })
  const values = readEnvFile(join(repository, '.env'))
  const core = (values.SISLEXA_CORE_URL || '').trim().replace(/\/+$/, '')
  if (!core || !values.SISLEXA_TOKEN?.trim()) throw Error(`Set SISLEXA_CORE_URL and SISLEXA_TOKEN in ${join(repository, '.env')} (start from a console to be asked)`)
  const workspace = workspaceOf(args)
  const ca = await ensureCertificate(core, { workspace })
  const dir = coreUi(workspace, mode === 'dev' && !args.includes('--keep-branches'))
  if (mode === 'dev') {
    install(dir)
    const environment = { ...process.env, SISLEXA_CORE_URL: core, SISLEXA_TOKEN: values.SISLEXA_TOKEN.trim(), ...(ca ? { NODE_EXTRA_CA_CERTS: ca } : {}), ...(process.env.THIN_PORT ? { PORT: process.env.THIN_PORT } : {}) }
    return spawnSync('npm', ['run', 'dev', '-w', '@sislexa/thin-client'], { cwd: dir, stdio: 'inherit', env: environment, shell: WINDOWS, windowsHide: true }).status ?? 1
  }
  // The image is built from the release tag of the Core UI version the Core runs: fetch the tags.
  sh('git', ['fetch', '--quiet', '--tags', 'origin'], dir, { quiet: true })
  const environment = { ...process.env, THIN_ENV: writeClientEnv(repository, { SISLEXA_CORE_URL: core, SISLEXA_TOKEN: values.SISLEXA_TOKEN.trim() }), ...(ca ? { THIN_CA: ca } : {}) }
  const result = spawnSync('sh', ['apps/thin-client/docker.sh'], { cwd: dir, stdio: 'inherit', env: environment, windowsHide: true })
  if (result.error) throw Error('A POSIX shell (sh) is required for the Docker start; on Windows run from Git Bash or use npm run thin:dev')
  return result.status ?? 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(code => { process.exitCode = code }).catch(error => { console.error(`thin: ${error.message}`); process.exitCode = 1 })
