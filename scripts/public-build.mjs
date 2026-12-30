#!/usr/bin/env node
// Public minimal Sislexa: sign-up/sign-in (Identity), billing with a daily user limit, chat
// (Chat/Required only) and file storage. One composition, two ways to run it:
//
//   npm run public:install -- [--mode docker|dev] [--state DIR] [--domain D] [--url URL] ...
//   npm run public:docker                 # Compose project from deploy/public (builds images)
//   npm run public:docker -- --from-dev   # live test stand: dev checkouts mounted under tsx watch (seconds, no image builds)
//   npm run public:docker -- --from-dev --build  # the same stand with images built from the checkouts
//   npm run public:update                 # fast-forward all checkouts to origin/dev; the live stand follows
//   npm run public:docker -- --pinned     # back to the published releases
//   npm run public:docker:down            # stop it and remove its volumes
//   npm run public:dev                    # the same services from working copies, no Docker (foreground)
//   npm run public:dev -- --detach        # same in the background; npm run public:dev:stop stops it
//
// Both modes use the same defaults (models, daily limit, storage quota) from DEFAULTS below.
// Secrets live only in the private state directory and are never printed.
import { chmodSync, chownSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { devWorkspace } from './sislexa-paths.mjs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const composeFile = join(repository, 'deploy/public/docker-compose.yml')

export const DEFAULTS = {
  PUBLIC_CHAT_MODELS: 'claude:haiku,claude:sonnet,codex:gpt-6.1-terra,codex:gpt-5.6-luna,claude:qwen-4-35b-a3b-direct,claude:inkling-2-mini-direct',
  PUBLIC_DAILY_USER_MICRO_USD: '100000',
  PUBLIC_TIME_ZONE: 'Europe/Minsk',
  PUBLIC_STORAGE_QUOTA_BYTES: String(50 * 1024 * 1024),
  PUBLIC_STORAGE_CAPACITY_BYTES: String(20 * 1000 ** 3),
  PUBLIC_MAIL_FROM: 'Sislexa <no-reply@sislexa.by>'
}
/** Development ports; Docker publishes only Caddy. */
export const DEV_PORTS = { core: 29787, ui: 29273, identity: 29798, billing: 29800, storage: 29899, node: 29895 }
const SIGNUP_ROLE = 'developer'
const SERVICE_UID = 1000
const TARIFF_CAPABILITIES = ['chat.use']
/**
 * Speech is optional: a kind is on when the state `.env` names its runner and token
 * (`PUBLIC_STT_RUNNER_URL`/`PUBLIC_STT_RUNNER_TOKEN`, `PUBLIC_TTS_RUNNER_URL`/`PUBLIC_TTS_RUNNER_TOKEN`).
 */
export const speechSettings = (env = {}) => ({
  stt: Boolean(env.PUBLIC_STT_RUNNER_URL?.trim() && env.PUBLIC_STT_RUNNER_TOKEN?.trim()),
  tts: Boolean(env.PUBLIC_TTS_RUNNER_URL?.trim() && env.PUBLIC_TTS_RUNNER_TOKEN?.trim())
})
/** Core environment of the speech runners; an unconfigured kind stays explicitly empty. */
export const speechEnvironment = (env = {}) => {
  const on = speechSettings(env)
  return {
    VC_STT_RUNNER_URL: on.stt ? env.PUBLIC_STT_RUNNER_URL.trim() : '', VC_STT_RUNNER_TOKEN: on.stt ? env.PUBLIC_STT_RUNNER_TOKEN.trim() : '',
    VC_TTS_RUNNER_URL: on.tts ? env.PUBLIC_TTS_RUNNER_URL.trim() : '', VC_TTS_RUNNER_TOKEN: on.tts ? env.PUBLIC_TTS_RUNNER_TOKEN.trim() : ''
  }
}

const secret = () => randomBytes(32).toString('base64url')
const writePrivate = (file, value) => { writeFileSync(file, value, { mode: 0o600, flag: 'wx' }); chmodSync(file, 0o600) }
export function parseEnv(text) {
  const values = {}
  for (const line of text.split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match) values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return values
}
const quote = value => /^[A-Za-z0-9_@.:/,+=<>-]*$/.test(value) && !value.includes(' ') ? value : `'${value.replaceAll("'", "'\\''")}'`
export function renderEnv(values) {
  return Object.entries(values).map(([key, value]) => `${key}=${quote(String(value))}`).join('\n') + '\n'
}

export function options(args) {
  const result = {}
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) throw Error(`Unexpected argument ${args[i]}`)
    const [key, ...inline] = args[i].slice(2).split('=')
    if (inline.length) result[key] = inline.join('=')
    else if (args[i + 1] && !args[i + 1].startsWith('--')) result[key] = args[++i]
    else if (['instance', 'port-offset'].includes(key)) throw Error(`--${key} requires a value`)
    else result[key] = 'true'
  }
  return result
}
const defaultState = mode => join(repository, '.public', mode)

export function devConfig(opts = {}, project = repository, environment = process.env) {
  const instance = opts.instance ?? (environment.MINIMAL_INSTANCE || undefined)
  if (instance !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(instance))
    throw Error('Invalid --instance name: use letters, digits, hyphens or underscores')
  const offset = opts['port-offset'] ?? (instance ? 1000 : 0)
  const ports = Object.fromEntries(Object.entries(DEV_PORTS).map(([key, port]) => [key, port + Number(offset)]))
  if (!/^-?\d+$/.test(offset) || Object.values(ports).some(port => port < 1 || port > 65535))
    throw Error('--port-offset must be an integer keeping all ports within 1..65535')
  const state = resolve(opts.state ?? join(project, '.public', instance ? `dev-${instance}` : 'dev'))
  return { instance, state, ports, offset: Number(offset) }
}

function devOrigins(ports) {
  return Object.fromEntries(['core', 'identity', 'billing'].map(key => [key, `http://127.0.0.1:${ports[key]}`]))
}
// Windows runs npm/npx as .cmd shims (they need a shell) and has no POSIX process groups.
export const WINDOWS = process.platform === 'win32'
const shellFor = cmd => WINDOWS && ['npm', 'npx'].includes(cmd)
/** Stops a process and everything it started, on every platform. */
export function killTree(pid) {
  if (!pid) return
  if (WINDOWS) { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); return }
  try { process.kill(-pid, 'SIGTERM') } catch { try { process.kill(pid, 'SIGTERM') } catch { /* gone */ } }
}
/** Peers check Core's release version; a working copy reports the newest release branch. */
export function coreVersion() {
  const ref = spawnSync('git', ['-C', repository, 'for-each-ref', '--sort=-v:refname', '--format=%(refname:short)', 'refs/remotes/origin/release/0.1.*'], { encoding: 'utf8' }).stdout.split('\n')[0] ?? ''
  return /release\/(\d+\.\d+\.\d+)$/.exec(ref)?.[1] ?? '0.1.315'
}
const gitCommit = dir => spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()

/** Creates the private state: settings, secrets, component tokens and storage credentials. */
export async function install(opts = {}) {
  const mode = opts.mode ?? 'docker'
  if (!['docker', 'dev'].includes(mode)) throw Error('Mode is docker or dev')
  const config = mode === 'dev' ? devConfig(opts) : null
  const state = config?.state ?? resolve(opts.state ?? defaultState(mode))
  if (existsSync(join(state, '.env'))) throw Error(`State already exists: ${state}`)
  if (existsSync(state) && readdirSync(state).some(name => mode !== 'dev' || !['dev.pid', 'dev-supervisor.log'].includes(name))) throw Error('State directory must be empty for installation: ' + state)
  const domain = opts.domain ?? 'localhost'
  // A real domain is served over HTTPS with Let's Encrypt; a local Docker test uses plain HTTP on
  // localhost (Core) and 127.0.0.1 (storage UI), which Core accepts as loopback application URLs. Dev mode follows the
  // same split: cookies ignore ports, so a Core UI on 127.0.0.1 would share `vc_session` with every other local stand
  // that signs sessions with a different secret and sign them out in turn.
  const local = domain === 'localhost'
  const httpsPort = opts['https-port'] ?? (local ? '29443' : '443')
  const httpPort = opts['http-port'] ?? (local ? '29080' : '80')
  const portSuffix = (port, standard) => port === standard ? '' : ':' + port
  const url = opts.url ?? (mode === 'dev' ? `http://localhost:${config.ports.ui}` : local ? `http://localhost${portSuffix(httpPort, '80')}` : `https://${domain}${portSuffix(httpsPort, '443')}`)
  const storageUrl = mode === 'dev' ? `http://127.0.0.1:${config.ports.storage}` : local ? `http://127.0.0.1${portSuffix(httpPort, '80')}` : `https://files.${domain}${portSuffix(httpsPort, '443')}`
  const tls = opts.tls ?? (local ? '' : `admin@${domain}`)
  const runnerToken = opts['runner-token-file'] ? readFileSync(opts['runner-token-file'], 'utf8').trim() : (opts['runner-token'] ?? '')
  mkdirSync(state, { recursive: true, mode: 0o700 })
  chmodSync(state, 0o700)
  const { protectWindowsDirectory } = await import('@sislexa/component-runtime')
  protectWindowsDirectory(state)
  const { initializeComponents } = await import(pathToFileURL(join(repository, 'scripts/component-installation.mjs')).href)
  const origins = mode === 'docker'
    ? { core: 'http://voicechat:8787', identity: 'http://identity:8798', billing: 'http://billing:8800' }
    : devOrigins(config.ports)
  await initializeComponents({ directory: join(state, 'components'), environmentId: 'public', origins, container: mode === 'docker', applications: ['core', 'identity', 'billing'] })
  for (const id of ['core', 'identity', 'billing']) mkdirSync(join(state, 'components', id, 'provider'), { recursive: true, mode: 0o700 })
  const storage = join(state, 'storage')
  mkdirSync(storage, { mode: 0o700 })
  const appToken = secret()
  writePrivate(join(storage, 'app.token'), appToken + '\n')
  writePrivate(join(storage, 'core-service.token'), secret() + '\n')
  writePrivate(join(storage, 'node.token'), secret() + '\n')
  // Storage introspects personal tokens through Identity with Core's identity credential; it reads
  // Core's outgoing file directly, so a rotated token needs no copy.
  // Identity signs sessions and Core verifies them: both read the same session secret.
  writePrivate(join(state, 'identity-session.secret'), randomBytes(32).toString('hex'))
  const values = {
    PUBLIC_MODE: mode,
    ...(config?.offset ? { PUBLIC_DEV_PORT_OFFSET: config.offset } : {}),
    PUBLIC_DOMAIN: domain,
    PUBLIC_URL: url,
    PUBLIC_STORAGE_URL: storageUrl,
    PUBLIC_SITE: local ? 'http://localhost' : domain,
    PUBLIC_WWW_SITE: local ? 'http://www.localhost' : `www.${domain}`,
    PUBLIC_FILES_SITE: local ? 'http://127.0.0.1' : `files.${domain}`,
    PUBLIC_TLS_LINE: tls ? `tls ${tls}` : '',
    PUBLIC_HTTP_PORT: httpPort,
    PUBLIC_HTTPS_PORT: httpsPort,
    PUBLIC_STATE_DIR: state,
    PUBLIC_CORE_VERSION: coreVersion(),
    PUBLIC_STORAGE_SOURCE: resolve(opts['storage-source'] ?? join(dirname(repository), 'storage')),
    PUBLIC_CORE_COMMIT: gitCommit(repository),
    ...DEFAULTS,
    ...(opts.models ? { PUBLIC_CHAT_MODELS: opts.models } : {}),
    ...(opts['daily-micro-usd'] ? { PUBLIC_DAILY_USER_MICRO_USD: opts['daily-micro-usd'] } : {}),
    ...(opts['quota-bytes'] ? { PUBLIC_STORAGE_QUOTA_BYTES: opts['quota-bytes'] } : {}),
    PUBLIC_RUNNER_URL: opts['runner-url'] ?? (mode === 'docker' ? 'http://host.docker.internal:28790' : 'http://127.0.0.1:28790'),
    PUBLIC_RUNNER_TOKEN: runnerToken,
    PUBLIC_SMTP_URL: opts['smtp-url'] ?? '',
    PUBLIC_PG_PASSWORD: secret(),
    PUBLIC_ADMIN_PASSWORD: opts['admin-password'] ?? secret(),
    PUBLIC_INTERNAL_TOKEN: secret(),
    PUBLIC_MCP_SECRET: secret(),
    PUBLIC_STORAGE_APP_TOKEN: appToken
  }
  writePrivate(join(state, '.env'), renderEnv(values))
  return { state, mode, url }
}

const load = state => parseEnv(readFileSync(join(state, '.env'), 'utf8'))
/** Optional discovery must never stop a minimal installation from starting. */
export async function applySpeechApi(state, healthRequest = modelApiHealth) {
  const values = load(state)
  if (values.PUBLIC_CHAT_MODEL_API !== 'true') return
  let available = []
  try {
    const url = new URL(values.PUBLIC_RUNNER_URL)
    if (url.username || url.password || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) return
    const health = await healthRequest(values, state).catch(() => ({}))
    if (Array.isArray(health?.capabilities?.speechProxy)) available = health.capabilities.speechProxy
    for (const kind of ['stt', 'tts']) {
      const prefix = 'PUBLIC_' + kind.toUpperCase() + '_RUNNER_'
      const fingerprint = () => createHash('sha256').update(JSON.stringify([values[prefix + 'URL'], values[prefix + 'TOKEN']])).digest('hex')
      const automatic = values[prefix + 'API_AUTO'] === fingerprint()
      // An operator edit, including an explicit empty value, takes precedence over discovery.
      if (!automatic && (Object.hasOwn(values, prefix + 'URL') || Object.hasOwn(values, prefix + 'TOKEN'))) continue
      if (automatic) { delete values[prefix + 'URL']; delete values[prefix + 'TOKEN']; delete values[prefix + 'API_AUTO'] }
      if (!available.includes(kind)) continue
      values[prefix + 'URL'] = url.origin + '/api/speech-runner/v1/' + kind
      values[prefix + 'TOKEN'] = values.PUBLIC_RUNNER_TOKEN
      values[prefix + 'API_AUTO'] = fingerprint()
    }
    writeFileSync(join(state, '.env'), renderEnv(values), { mode: 0o600 })
    chmodSync(join(state, '.env'), 0o600)
  } catch { /* Older or unreachable Core: keep speech optional. */ }
}
function modelApiHealth(values, state) {
  return new Promise((resolve, reject) => {
    const url = new URL(values.PUBLIC_RUNNER_URL.replace(/\/+$/, '') + '/v1/health')
    const caFile = join(state, 'model-api-ca.crt')
    const ca = existsSync(caFile) ? readFileSync(caFile, 'utf8').trim() : ''
    const request = (url.protocol === 'https:' ? httpsGet : httpGet)(url, {
      headers: { authorization: 'Bearer ' + values.PUBLIC_RUNNER_TOKEN }, ...(ca ? { ca } : {})
    }, response => {
      let body = ''
      response.on('data', chunk => { body += chunk; if (body.length > 65536) request.destroy(new Error('health_too_large')) })
      response.on('error', reject)
      response.on('end', () => {
        clearTimeout(timer)
        try { resolve(response.statusCode === 200 ? JSON.parse(body) : {}) } catch { reject(new Error('invalid_health')) }
      })
    })
    const timer = setTimeout(() => request.destroy(new Error('health_timeout')), 3000)
    request.on('error', error => { clearTimeout(timer); reject(error) })
  })
}
/** Production Core's model API (same contract as an LLM runner), used instead of a runner. */
export const DEFAULT_MODEL_API_URL = 'https://89.125.68.35/api/model-runner'
/**
 * Reads a model API token file: either the bare token, or a thin client `.env`
 * (SISLEXA_TOKEN plus SISLEXA_CORE_URL, whose /api/model-runner becomes the model API URL).
 */
export function readModelApiTokenFile(file) {
  const text = readFileSync(file, 'utf8')
  if (!/^\s*SISLEXA_[A-Z_]+\s*=/m.test(text)) return { token: text.trim() }
  const values = Object.fromEntries(text.split(/\r?\n/).map(line => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)).filter(Boolean)
    .map(([, key, value]) => [key, value.replace(/^(['"])(.*)\1$/, '$2')]))
  const token = values.SISLEXA_MODEL_API_TOKEN || values.SISLEXA_TOKEN
  if (!token) throw Error(`${file} has no SISLEXA_TOKEN`)
  const core = values.SISLEXA_CORE_URL?.replace(/\/+$/, '')
  return { token, ...(core ? { url: `${core}/api/model-runner` } : {}) }
}
/**
 * Chat models through a production Core API token instead of an LLM runner. The token (full access or
 * a workspace model token) comes from --model-api-token-file / --model-api-token or SISLEXA_MODEL_API_TOKEN(_FILE);
 * --model-api-ca (SISLEXA_MODEL_API_CA) trusts a private Core certificate. Values are written to the
 * private state and apply on every start; without a token the configured runner stays in use.
 */
export function applyModelApi(state, opts = {}, environment = process.env) {
  const caFile = join(state, 'model-api-ca.crt')
  if (!existsSync(caFile)) writePrivate(caFile, '')
  const ca = opts['model-api-ca'] ?? environment.SISLEXA_MODEL_API_CA
  if (ca) { writeFileSync(caFile, readFileSync(ca)); chmodSync(caFile, 0o600) }
  const tokenFile = opts['model-api-token-file'] ?? environment.SISLEXA_MODEL_API_TOKEN_FILE
  const fromFile = tokenFile ? readModelApiTokenFile(tokenFile) : {}
  const saved = existsSync(join(state, '.env')) ? load(state) : {}
  const savedApi = saved.PUBLIC_CHAT_MODEL_API === 'true'
  const suppliedToken = fromFile.token ?? opts['model-api-token'] ?? environment.SISLEXA_MODEL_API_TOKEN
  const token = suppliedToken ?? (savedApi ? saved.PUBLIC_RUNNER_TOKEN : '') ?? ''
  const url = opts['model-api-url'] ?? environment.SISLEXA_MODEL_API_URL ?? fromFile.url ?? (savedApi && suppliedToken === undefined ? saved.PUBLIC_RUNNER_URL : undefined) ?? (token ? DEFAULT_MODEL_API_URL : '')
  if (!token?.trim()) {
    if (!url && !savedApi && !opts['require-model-api']) return false
    throw Error('Model API needs a token. Copy SISLEXA_MODEL_API_TOKEN (or SISLEXA_TOKEN) and SISLEXA_CORE_URL into the project .env, or run npm run minimal:dev -- --model-api-token-file <path-to-.env>. Obtain a full-access API token in Core: Account → Spaces → API tokens.')
  }
  const parsed = new URL(url)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.search || parsed.hash) throw Error('Model API URL must be an HTTP(S) URL without query')
  const trusted = readFileSync(caFile, 'utf8').trim() ? '/run/public/model-api-ca.crt' : ''
  const values = { ...load(state), PUBLIC_RUNNER_URL: url.replace(/\/+$/, ''), PUBLIC_RUNNER_TOKEN: token, PUBLIC_CHAT_MODEL_API: 'true',
    PUBLIC_MODEL_API_WEB: (opts.web ?? environment.SISLEXA_WEB ?? saved.PUBLIC_MODEL_API_WEB) === 'true' ? 'true' : 'false',
    PUBLIC_MODEL_API_CA_PATH: trusted }
  writeFileSync(join(state, '.env'), renderEnv(values), { mode: 0o600 })
  chmodSync(join(state, '.env'), 0o600)
  return true
}
/**
 * Test users of a local stand (minimal:dev / minimal:prod pass --test-users): `admin` (role admin) and
 * `user` (role developer) with the password --test-users-password (default 123), unblocked and without a
 * forced password change. Runs inside Identity with its own store code, so personal tenants are created
 * exactly as on sign-up; idempotent, applied on every start.
 */
export function testUsersScript(storeModule, { capabilities, seed = true } = {}) {
  return `
const { openIdentityStore } = await import(${JSON.stringify(storeModule)})
const password = process.env.PUBLIC_TEST_USERS_PASSWORD
const storage = await openIdentityStore({ filename: process.env.PUBLIC_TEST_USERS_DB, databaseUrl: process.env.IDENTITY_DATABASE_URL || undefined, cleanup: {} })
try {
  const store = storage.store
  ${capabilities ? `await storage.sql.run('UPDATE tariff_plans SET capabilities = ? WHERE id = ?', [${JSON.stringify(JSON.stringify(capabilities))}, 'standard'])` : ''}
  if (${JSON.stringify(seed)}) {
  await store.ensureAdmin(password)
  if (!(await store.getUser('user'))) await store.createUser('user', password, 'developer')
  for (const name of ['admin', 'user']) {
    await store.setUserPassword(name, password)
    await store.setUserBlocked(name, false)
    await store.resetLoginFailures(name)
  }
  console.log('[public] test users: admin, user')
  }
} finally { await storage.close() }
`
}
const testUsersPassword = opts => String(opts['test-users-password'] ?? '123')
const composeFromDev = join(dirname(composeFile), 'compose.from-dev.yml')
/** Compose for one installation; a --from-dev stand adds the overlay and its environment overrides. */
/**
 * The images run as uid 1000 (`node`). Docker on a Mac or Windows ignores the owner of a mounted file, Linux does not,
 * so files written by root would leave every service restarting with EACCES. `.env` holds passwords and stays with root.
 */
export function serviceFiles(state) {
  const found = []
  const visit = path => {
    if (!existsSync(path)) return
    found.push(path)
    if (statSync(path).isDirectory()) for (const name of readdirSync(path)) visit(join(path, name))
  }
  for (const name of ['components', 'storage', 'identity-session.secret', 'model-api-ca.crt']) visit(join(state, name))
  return found
}
export function giveFilesToServices(state, { platform = process.platform, uid = process.getuid?.(), chown = chownSync } = {}) {
  if (platform !== 'linux' || uid === SERVICE_UID) return
  if (uid !== 0) throw Error(`On Linux run this as root or as uid ${SERVICE_UID}: the services cannot read private files of another user`)
  for (const path of serviceFiles(state)) chown(path, SERVICE_UID, SERVICE_UID)
}
const compose = (state, project, args, extra = {}) => {
  if (args[0] === 'up') giveFilesToServices(state)
  const dev = existsSync(join(state, 'from-dev.json')) ? JSON.parse(readFileSync(join(state, 'from-dev.json'), 'utf8')) : null
  const files = dev ? ['-f', composeFile, '-f', composeFromDev, ...(dev.mode === 'live' ? ['-f', join(state, 'compose.live.yml')] : [])] : ['-f', composeFile]
  return spawnSync('docker', ['compose', '-p', project, ...files, '--env-file', join(state, '.env'), ...args], { stdio: 'inherit', ...extra, env: { ...process.env, ...(dev?.env ?? {}), ...(extra.env ?? {}) } })
}
const run = (cmd, args, cwd) => {
  const result = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: shellFor(cmd), windowsHide: true })
  if (result.status !== 0) throw Error(`${cmd} ${args.join(' ')} failed in ${cwd}`)
}
const packageVersion = dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version

/**
 * Test stand from working copies: Core UI bundle, Identity, Billing and storage images are built from
 * the dev checkouts under the workspace (default $SISLEXA_HOME/dev, or ~/.sislexa/dev); Core is this checkout as usual.
 * The choice is remembered in the state directory so later public:docker runs keep it until
 * `--pinned` switches back to published releases.
 */
/**
 * Core UI bundles the Identity login, profile and admin card from its pinned `@sislexa/identity`
 * archive, so Identity UI fixes in dev would not reach a --from-dev stand until a release and a
 * pin. The build temporarily swaps every installed copy of the package for a pack of the dev
 * working copy and restores the pinned copies afterwards, also when the build fails.
 */
export function withDevIdentityPackage(uiDir, identityDir, build) {
  const work = mkdtempSync(join(tmpdir(), 'public-identity-'))
  const targets = [join(uiDir, 'node_modules', '@sislexa', 'identity'),
    ...readdirSync(join(uiDir, 'packages')).map(name => join(uiDir, 'packages', name, 'node_modules', '@sislexa', 'identity'))]
    .filter(path => existsSync(join(path, 'package.json')))
  const swapped = []
  try {
    const [packed] = JSON.parse(spawnSync('npm', ['pack', '--pack-destination', work, '--json'], { cwd: identityDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: WINDOWS, windowsHide: true }).stdout || '[]')
    if (!packed?.filename) throw Error('npm pack of the Identity working copy failed')
    run('tar', ['-xzf', join(work, packed.filename), '-C', work], work)
    targets.forEach((target, index) => {
      const saved = join(work, `pinned-${index}`)
      renameSync(target, saved)
      swapped.push([target, saved])
      cpSync(join(work, 'package'), target, { recursive: true })
    })
    build()
  } finally {
    for (const [target, saved] of swapped) { rmSync(target, { recursive: true, force: true }); renameSync(saved, target) }
    rmSync(work, { recursive: true, force: true })
  }
}

const sha = data => createHash('sha256').update(data).digest('hex')
const fileHash = file => (existsSync(file) ? sha(readFileSync(file)) : '')
/** Hash of the lock file an image was installed from; empty when the image does not exist. */
function imageLockHash(image) {
  const result = spawnSync('docker', ['run', '--rm', '--entrypoint', 'cat', image, '/app/package-lock.json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return result.status === 0 ? sha(result.stdout) : ''
}

/** Runs a service from mounted sources and restarts it when a source file changes. */
export const LIVE_RUN_SCRIPT = `#!/bin/sh
# live-run CWD ENTRY PATHS(colon separated) [node flags...]
cwd=$1; entry=$2; paths=$(echo "$3" | tr : ' '); shift 3
cd "$cwd" || exit 1
mark=$(mktemp); pid=
trap '[ -n "$pid" ] && kill "$pid" 2>/dev/null; wait; exit 0' TERM INT
while :; do
  touch "$mark"
  node "$@" --import tsx "$entry" &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    sleep 1
    if [ -n "$(find $paths -type f -newer "$mark" -print -quit 2>/dev/null)" ]; then
      echo "[live] source changed, restarting"; kill "$pid"; break
    fi
  done
  wait "$pid" 2>/dev/null
  sleep 1
done
`

/**
 * Compose overlay of the live stand: every service keeps its image (Node modules, build output)
 * and runs the sources of the working copy under `tsx watch`, so a merged commit restarts the
 * service in seconds. Only existing `src` directories are mounted; nothing is written back.
 */
export function liveOverlay(dirs, has = existsSync, list = readdirSync) {
  const sources = (root, rels) => [...rels, ...(has(join(root, 'packages')) ? list(join(root, 'packages')).map(name => `packages/${name}`) : []).map(dir => dir + '/src')]
    .filter(rel => has(join(root, rel)))
  // The supervisor (LIVE_RUN_SCRIPT) polls the mounted sources and restarts the service only after
  // the old process has exited: a component's SQLite token registry must not have two writers,
  // which `tsx watch` and `node --watch` could not guarantee in a container.
  const service = (name, root, rels, cwd, entry, flags = []) => {
    const mounted = sources(root, rels)
    return [
      `  ${name}:`,
      `    command: ${JSON.stringify(['/usr/local/bin/live-run', cwd, entry, mounted.map(rel => '/app/' + rel).join(':'), ...flags])}`,
      '    volumes:',
      '      - ' + JSON.stringify(`${dirs.script}:/usr/local/bin/live-run:ro`),
      ...mounted.map(rel => '      - ' + JSON.stringify(`${join(root, rel)}:/app/${rel}:ro`))
    ]
  }
  const lines = [
    '# Generated by npm run public:docker -- --from-dev (live mode): sources of the working copies under a restart supervisor.',
    'services:',
    ...service('voicechat', dirs.core, ['apps/server/src'], '/app/apps/server', 'src/index.ts', ['--max-old-space-size=768']),
    ...service('storage-node', dirs.core, ['packages/file-storage/src'], '/app', 'packages/file-storage/src/node/main.ts'),
    ...service('identity', dirs.identity, ['apps/server/src'], '/app', 'apps/server/src/index.ts'),
    ...service('billing', dirs.billing, ['src'], '/app', 'src/main.ts'),
    ...service('storage', dirs.storage, ['apps/service/src'], '/app/apps/service', 'src/main.ts')
  ]
  return lines.join('\n') + '\n'
}

const liveLocks = dirs => ({
  core: ['sislexa-public-core', dirs.core], identity: ['sislexa-public-identity:dev', dirs.identity],
  billing: ['sislexa-public-billing:dev', dirs.billing], storage: ['sislexa-public-storage:dev', dirs.storage]
})

function prepareFromDev(state, opts) {
  const root = resolve(opts.workspace ?? devWorkspace())
  const dirs = { ui: join(root, 'sislexa-core-ui'), identity: join(root, 'identity'), billing: join(root, 'billing'), storage: join(root, 'storage') }
  for (const [name, dir] of Object.entries(dirs)) if (!existsSync(join(dir, 'package.json'))) throw Error(`--from-dev needs the ${name} working copy at ${dir}`)
  const live = !opts.build
  const bundle = join(state, 'core-ui-dev')
  const previous = existsSync(join(state, 'from-dev.json')) ? JSON.parse(readFileSync(join(state, 'from-dev.json'), 'utf8')) : null
  const commits = Object.fromEntries(Object.entries(dirs).map(([k, d]) => [k, gitCommit(d)]))
  // Live mode rebuilds the UI bundle only when the Core UI or Identity commit moved (about 15 s).
  if (!live || !existsSync(join(bundle, 'index.html')) || previous?.commits?.ui !== commits.ui || previous?.commits?.identity !== commits.identity) {
    console.log('[public:docker] building Core UI from ' + dirs.ui + ' with the Identity UI package from ' + dirs.identity)
    withDevIdentityPackage(dirs.ui, dirs.identity, () => run('npm', ['run', '-w', '@voicechat/web', 'build'], dirs.ui))
    rmSync(bundle, { recursive: true, force: true })
    cpSync(join(dirs.ui, 'apps', 'web', 'dist'), bundle, { recursive: true })
  }
  const image = (name, dir) => {
    const tag = `sislexa-public-${name}:dev`
    console.log(`[public:docker] building ${tag} from ${dir}`)
    run('docker', ['build', '-t', tag, '--build-arg', `APPLICATION_VERSION=${packageVersion(dir)}`, '--build-arg', `APPLICATION_COMMIT=${gitCommit(dir)}`, dir], dir)
    return tag
  }
  const stale = []
  if (live) {
    const all = { ...dirs, core: repository }
    for (const [name, [tag, dir]] of Object.entries(liveLocks(all))) if (imageLockHash(tag) !== fileHash(join(dir, 'package-lock.json'))) stale.push(name)
    if (stale.length) console.log('[public:docker] lock files changed or images missing, rebuilding: ' + stale.join(', '))
  }
  const rebuild = name => !live || stale.includes(name)
  const env = {
    PUBLIC_CORE_UI_DIR: bundle,
    PUBLIC_IDENTITY_IMAGE: rebuild('identity') ? image('identity', dirs.identity) : 'sislexa-public-identity:dev',
    PUBLIC_BILLING_IMAGE: rebuild('billing') ? image('billing', dirs.billing) : 'sislexa-public-billing:dev',
    PUBLIC_STORAGE_SOURCE: dirs.storage
  }
  if (live) {
    const script = join(state, 'live-run.sh')
    writeFileSync(script, LIVE_RUN_SCRIPT, { mode: 0o755 })
    chmodSync(script, 0o755)
    writeFileSync(join(state, 'compose.live.yml'), liveOverlay({ core: repository, identity: dirs.identity, billing: dirs.billing, storage: dirs.storage, script }))
  }
  writeFileSync(join(state, 'from-dev.json'), JSON.stringify({ mode: live ? 'live' : 'build', workspace: root, commits, env, rebuild: stale }, null, 2) + '\n')
  return { live, stale }
}

/** Settings Identity reads from Core's app_config and the tariff every personal tenant gets. */
function devCapabilities(env, studioDev) {
  const speech = speechSettings(env)
  return [...TARIFF_CAPABILITIES, ...(studioDev ? ['make.use'] : []), ...(speech.stt ? ['voice.stt'] : []), ...(speech.tts ? ['voice.tts'] : [])]
}
export const configureSql = (env = {}, studioDev = false) => {
  const capabilities = devCapabilities(env, studioDev)
  return [
    `INSERT INTO app_config(key, value) VALUES ('signup.enabled', '1') ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    `INSERT INTO app_config(key, value) VALUES ('signup.role', '${SIGNUP_ROLE}') ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    `UPDATE tariff_plans SET capabilities = '${JSON.stringify(capabilities)}' WHERE id = 'standard'`
  ]
}
export const CONFIGURE_SQL = configureSql()

async function waitHealthy(url, attempts = 90, request = {}) {
  for (let i = 0; i < attempts; i++) {
    try { if ((await fetch(url, { ...request, signal: AbortSignal.timeout(3000) })).ok) return } catch { /* starting */ }
    await new Promise(r => setTimeout(r, 2000))
  }
  throw Error(`Not healthy: ${url}`)
}

async function docker(opts) {
  const state = resolve(opts.state ?? defaultState('docker'))
  const project = opts.project ?? 'sislexa-public'
  if (!existsSync(join(state, '.env'))) await install({ ...opts, mode: 'docker', state })
  applyModelApi(state, opts)
  await applySpeechApi(state)
  const env = load(state)
  if (opts.pinned) rmSync(join(state, 'from-dev.json'), { force: true })
  const prepared = opts['from-dev'] ? prepareFromDev(state, opts) : null
  // Live stand: containers keep their images and only start/restart; a changed lock file rebuilds the image first.
  const live = prepared ? prepared.live : existsSync(join(state, 'from-dev.json')) && JSON.parse(readFileSync(join(state, 'from-dev.json'), 'utf8')).mode === 'live'
  const build = !live ? ['--build'] : []
  if (prepared?.live && prepared.stale.includes('core') && compose(state, project, ['build', 'voicechat', 'storage-node']).status !== 0) throw Error('Core image build failed')
  if (prepared?.live && prepared.stale.includes('storage') && compose(state, project, ['build', 'storage']).status !== 0) throw Error('Storage image build failed')
  if (compose(state, project, ['up', '-d', ...build, '--remove-orphans']).status !== 0) throw Error('docker compose up failed')
  await waitHealthy(`http://127.0.0.1:${env.PUBLIC_HTTP_PORT}/healthz`).catch(() => {})
  for (let i = 0; i < 60; i++) {
    const ready = compose(state, project, ['exec', '-T', 'postgres', 'psql', '-U', 'sislexa', '-d', 'sislexa', '-tAc', "SELECT count(*) FROM information_schema.tables WHERE table_name IN ('app_config','tariff_plans')"], { stdio: 'pipe', encoding: 'utf8' })
    if (ready.stdout?.trim() === '2') break
    await new Promise(r => setTimeout(r, 2000))
  }
  for (const sql of configureSql(env)) {
    if (compose(state, project, ['exec', '-T', 'postgres', 'psql', '-U', 'sislexa', '-d', 'sislexa', '-qc', sql]).status !== 0) throw Error('Configuration failed')
  }
  if (opts['test-users']) {
    const seeded = compose(state, project, ['exec', '-T', '-e', `PUBLIC_TEST_USERS_PASSWORD=${testUsersPassword(opts)}`, '-e', 'PUBLIC_TEST_USERS_DB=/data/identity.db', 'identity',
      'node', '--import', 'tsx', '--input-type=module', '-e', testUsersScript('/app/apps/server/src/store/open.ts')])
    if (seeded.status !== 0) throw Error('Test users failed')
  }
  console.log(`Public build is up: ${env.PUBLIC_URL} (Compose project ${project}, state ${state})`)
}

/**
 * Brings a live stand up to date: fast-forwards the working copies to origin/dev, installs
 * dependencies of a copy whose lock file moved, refreshes the Core UI bundle when needed and waits
 * until the stand answers. The `tsx watch` containers restart themselves on the new sources.
 */
async function update(opts) {
  const started = Date.now()
  const state = resolve(opts.state ?? defaultState('docker'))
  const project = opts.project ?? 'sislexa-public'
  const dev = existsSync(join(state, 'from-dev.json')) ? JSON.parse(readFileSync(join(state, 'from-dev.json'), 'utf8')) : null
  if (dev?.mode !== 'live') throw Error('public:update works on a live stand; start it with npm run public:docker -- --from-dev')
  const env = load(state)
  const root = dev.workspace
  const copies = { core: repository, ui: join(root, 'sislexa-core-ui'), identity: join(root, 'identity'), billing: join(root, 'billing'), storage: join(root, 'storage') }
  const git = (dir, ...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  let moved = 0
  for (const [name, dir] of Object.entries(copies)) {
    if (git(dir, 'fetch', '-q', 'origin').status !== 0) throw Error(`git fetch failed in ${name} (${dir})`)
    const before = gitCommit(dir)
    const merged = git(dir, 'merge', '--ff-only', '-q', 'origin/dev')
    if (merged.status !== 0) throw Error(`${name} cannot fast-forward to origin/dev: ${(merged.stderr || merged.stdout).trim().split('\n')[0]}`)
    const after = gitCommit(dir)
    if (before === after) { console.log(`[public:update] ${name}: up to date ${after.slice(0, 8)}`); continue }
    moved++
    console.log(`[public:update] ${name}: ${before.slice(0, 8)} -> ${after.slice(0, 8)}`)
    if (git(dir, 'diff', '--name-only', before, after, '--', 'package-lock.json').stdout.trim()) {
      console.log(`[public:update] ${name}: lock file changed, npm install`)
      run('npm', ['install', '--no-audit', '--no-fund'], dir)
    }
  }
  const prepared = prepareFromDev(state, { ...opts, workspace: root })
  if (prepared.stale.includes('core') && compose(state, project, ['build', 'voicechat', 'storage-node']).status !== 0) throw Error('Core image build failed')
  if (prepared.stale.includes('storage') && compose(state, project, ['build', 'storage']).status !== 0) throw Error('Storage image build failed')
  if (compose(state, project, ['up', '-d', '--remove-orphans'], { stdio: 'pipe' }).status !== 0) throw Error('docker compose up failed')
  // Give tsx watch time to notice the new files before the first probe.
  if (moved) await new Promise(r => setTimeout(r, 3000))
  await waitHealthy(`http://127.0.0.1:${env.PUBLIC_HTTP_PORT}/healthz`, 60)
  console.log(`[public:update] ${env.PUBLIC_URL} answers; ${moved} copies moved; ${((Date.now() - started) / 1000).toFixed(1)} s`)
}

/** Sets the daily limit per user: the saved .env and Billing's stored policy change together. */
export function dailyLimitPolicyScript(limitMicroUsd, timeZone) {
  return "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]);" +
    "db.exec('CREATE TABLE IF NOT EXISTS daily_admission_policy (id INTEGER PRIMARY KEY CHECK(id = 1), value TEXT NOT NULL)');" +
    "db.prepare('INSERT INTO daily_admission_policy (id, value) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')" +
    ".run(" + JSON.stringify(JSON.stringify({ limitMicroUsd, timeZone })) + "); db.close()"
}
function limit(opts) {
  const mode = opts.mode ?? 'docker'
  const state = mode === 'dev' ? devConfig(opts).state : resolve(opts.state ?? defaultState(mode))
  const usd = Number(opts.usd)
  if (!Number.isFinite(usd) || usd < 0) throw Error('Daily limit: --usd <dollars>, for example --usd 0.25')
  const env = load(state)
  const micro = Math.round(usd * 1_000_000), timeZone = opts['time-zone'] ?? env.PUBLIC_TIME_ZONE
  writeFileSync(join(state, '.env'), renderEnv({ ...env, PUBLIC_DAILY_USER_MICRO_USD: String(micro), PUBLIC_TIME_ZONE: timeZone }), { mode: 0o600 })
  chmodSync(join(state, '.env'), 0o600)
  const script = dailyLimitPolicyScript(micro, timeZone)
  if (mode === 'docker') {
    const project = opts.project ?? 'sislexa-public'
    // Billing images without BILLING_DAILY_POLICY_REPLACE refuse a changed policy, so the stored one changes first.
    if (compose(state, project, ['exec', '-T', 'billing', 'node', '-e', script, '/data/billing.sqlite']).status !== 0) throw Error('Billing policy update failed')
    if (compose(state, project, ['up', '-d', '--no-deps', 'billing']).status !== 0) throw Error('Billing restart failed')
  } else {
    const file = join(state, 'data', 'billing', 'billing.sqlite')
    if (existsSync(file) && spawnSync(process.execPath, ['-e', script, file], { stdio: 'inherit' }).status !== 0) throw Error('Billing policy update failed')
    console.log('Restart npm run public:dev to apply the new limit.')
  }
  console.log('Daily limit per user: $' + usd + ' (' + micro + ' micro-USD), ' + timeZone)
}

/** Stops the Compose stack and keeps its volumes (data). */
function dockerStop(opts) {
  const state = resolve(opts.state ?? defaultState('docker'))
  if (!existsSync(join(state, '.env'))) return console.log('Docker build is not installed')
  compose(state, opts.project ?? 'sislexa-public', ['stop'])
}
function dockerStatus(opts) {
  const state = resolve(opts.state ?? defaultState('docker'))
  if (!existsSync(join(state, '.env'))) return console.log('Docker build is not installed')
  if (compose(state, opts.project ?? 'sislexa-public', ['ps']).status !== 0) throw Error('Docker status failed')
}
function dockerDown(opts) {
  const state = resolve(opts.state ?? defaultState('docker'))
  const project = opts.project ?? 'sislexa-public'
  compose(state, project, ['down', '-v', '--remove-orphans'])
}

/** Runs the same services from working copies; SQLite replaces Postgres. */
const devPidFile = state => join(state, 'dev.pid')
function readDevPid(file) {
  try { return Number(readFileSync(file, 'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') return 0
    throw error
  }
}
const alive = pid => { if (!Number.isSafeInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true } catch { return false } }
/**
 * Dev stand on an existing storage service (for example the production one) instead of its own:
 * PUBLIC_STORAGE_EXTERNAL_URL with the node list and the token files of that service.
 */
export function externalStorage(env, read = file => readFileSync(file, 'utf8')) {
  const url = env.PUBLIC_STORAGE_EXTERNAL_URL?.trim()
  if (!url) return null
  const nodes = env.PUBLIC_STORAGE_EXTERNAL_NODES?.trim()
  const serviceTokenFile = env.PUBLIC_STORAGE_EXTERNAL_SERVICE_TOKEN_FILE?.trim(), appTokenFile = env.PUBLIC_STORAGE_EXTERNAL_APP_TOKEN_FILE?.trim()
  if (!nodes || !serviceTokenFile || !appTokenFile) throw Error('External storage needs PUBLIC_STORAGE_EXTERNAL_NODES, PUBLIC_STORAGE_EXTERNAL_SERVICE_TOKEN_FILE and PUBLIC_STORAGE_EXTERNAL_APP_TOKEN_FILE')
  let list
  try { list = JSON.parse(nodes) } catch { throw Error('PUBLIC_STORAGE_EXTERNAL_NODES is not JSON') }
  if (!Array.isArray(list) || !list.length || list.some(node => !node?.id || !node?.url || !node?.tokenFile)) throw Error('PUBLIC_STORAGE_EXTERNAL_NODES needs id, url and tokenFile for every node')
  const appToken = read(appTokenFile).trim()
  if (!appToken) throw Error('External storage application token file is empty')
  return { url: url.replace(/\/+$/, ''), nodes: JSON.stringify(list), serviceTokenFile, appToken }
}
/** Fail before changing state or starting services, even when another checkout owns the ports. */
export async function assertDevAvailable(state, ports = DEV_PORTS, instance) {
  const label = instance ? `Instance "${instance}": ` : ''
  const stop = instance ? `npm run minimal:stop -- --instance ${instance}` : 'npm run minimal:stop'
  const pidFile = devPidFile(state)
  if (existsSync(pidFile) && alive(Number(readFileSync(pidFile, 'utf8')))) {
    throw Error(`${label}Dev build is already running; use ${stop} (with the same --state)`)
  }
  for (const [service, port] of Object.entries(ports)) {
    // Vite may resolve localhost to IPv6 while the backend services bind IPv4.
    for (const host of ['127.0.0.1', '::1']) await new Promise((resolve, reject) => {
      const probe = createServer()
      probe.once('error', error => {
        if (host === '::1' && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) return resolve()
        reject(Error(`${label}Dev port ${port} (${service}, ${host}) is unavailable: ${error.code}. Stop the existing stand with ${stop} or free this port.`))
      })
      probe.listen({ port, host, exclusive: true }, () => probe.close(resolve))
    })
  }
}
/** Both terminal and detached supervisors own the same exclusive PID file. */
export function claimDevPid(state) {
  mkdirSync(state, { recursive: true })
  const file = devPidFile(state)
  if (existsSync(file)) {
    if (alive(Number(readFileSync(file, 'utf8')))) throw Error('Dev build is already running; use npm run minimal:stop')
    rmSync(file, { force: true })
  }
  writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 })
  return () => {
    if (readDevPid(file) === process.pid) rmSync(file, { force: true })
  }
}
/**
 * Leaves a record of the running dev stand where the stand tools of an operator look for stands.
 * The workspace may be anywhere (F:\\ChatAI on the PC), so discovery cannot find it by itself.
 */
export function recordDevStand(opts, home = homedir()) {
  const { instance, ports } = devConfig(opts)
  try {
    const dir = join(home, '.sislexa', 'run')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, instance ? `minimal-stand-${instance}.json` : 'minimal-stand.json'), JSON.stringify({
      workspace: resolve(opts.workspace ?? devWorkspace()), repository, corePort: ports.core, uiPort: ports.ui
    }) + '\n')
  } catch { /* the record is a convenience; the stand works without it */ }
}
/** Background dev mode: the supervisor runs in its own session, so closing the terminal does not stop it. */
async function devDetached(opts, { state, ports, instance, offset }) {
  mkdirSync(state, { recursive: true })
  const pidFile = devPidFile(state)
  if (existsSync(pidFile) && alive(Number(readFileSync(pidFile, 'utf8')))) throw Error('Dev build is already running; npm run public:dev:stop stops it')
  const args = process.argv.slice(2).filter(arg => arg !== '--detach')
  const out = openSync(join(state, 'dev-supervisor.log'), 'a')
  const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), ...args], { detached: true, stdio: ['ignore', out, out], env: process.env, windowsHide: true })
  child.unref()
  // The child claims dev.pid itself, identically to a terminal launch.
  const env = existsSync(join(state, '.env')) ? load(state) : null
  const savedUrl = Number(env?.PUBLIC_DEV_PORT_OFFSET ?? 0) === offset ? env?.PUBLIC_URL : undefined
  const url = opts.url ?? savedUrl ?? `http://localhost:${ports.ui}`
  for (let i = 0; i < 180 && alive(child.pid); i++) {
    if (await fetch(url, { signal: AbortSignal.timeout(2000) }).then(r => r.ok).catch(() => false)) break
    await new Promise(r => setTimeout(r, 1000))
  }
  if (!alive(child.pid)) throw Error('Dev build stopped while starting; see ' + join(state, 'dev-supervisor.log'))
  console.log(`Public build (dev) runs in the background: ${url}; stop with npm run public:dev:stop${instance ? ` -- --instance ${instance}` : ''}`)
}
function devStatus(opts) {
  const file = devPidFile(devConfig(opts).state)
  const pid = readDevPid(file)
  console.log(alive(pid) ? `Dev build is running (PID ${pid})` : 'Dev build is not running')
}
async function devStop(opts, { required = false } = {}) {
  const { state, instance } = devConfig(opts)
  const pidFile = devPidFile(state)
  const pid = readDevPid(pidFile)
  const label = instance ? `Dev instance "${instance}"` : 'Dev build'
  if (!alive(pid)) {
    if (required) throw Error(`${label} is not running (PID file: ${pidFile})`)
    console.log('Dev build is not running')
    return
  }
  if (WINDOWS) killTree(pid)
  else process.kill(pid, 'SIGTERM')
  const ownsPid = () => readDevPid(pidFile) === pid
  // The supervisor releases its PID after signalling its children. A synchronous
  // caller may still see an exited child as alive until it can reap it.
  if (required) {
    for (let i = 0; i < 100 && ownsPid() && alive(pid); i++) await new Promise(resolve => setTimeout(resolve, 50))
    if (ownsPid() && alive(pid)) throw Error(`${label} did not stop (PID ${pid})`)
  }
  if (ownsPid()) rmSync(pidFile, { force: true })
  console.log(`${label} stopped`)
}

async function dev(opts) {
  const config = devConfig(opts)
  const { state, ports, instance } = config
  await assertDevAvailable(state, ports, instance)
  if (opts.detach) return devDetached(opts, config)
  const releasePid = claimDevPid(state)
  recordDevStand(opts)
  const children = []
  const stop = () => { for (const child of children) killTree(child.pid); releasePid() }
  process.once('exit', stop)
  process.once('SIGINT', () => process.exit(0))
  process.once('SIGTERM', () => process.exit(0))
  try { await startDev(opts, config, children, stop) } catch (error) { stop(); throw error }
}

// Only the native dev supervisor calls this helper. Never persist these overrides to .env.
export function studioDevEnvironment(opts, core, publicUrl) {
  if ('studio-demo' in opts) {
    if (opts['studio-dev'] !== 'true' || opts['test-users'] !== 'true' || process.env.NODE_ENV === 'production')
      throw Error('--studio-demo requires native --studio-dev and --test-users outside production')
    if (!['base', 'knowledge', 'change', 'restore'].includes(opts['studio-demo'])) throw Error('Use --studio-demo=base, knowledge, change or restore')
  }
  if (opts['studio-dev'] !== 'true') return {}
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(publicUrl).hostname))
    throw Error('--studio-dev requires a loopback PUBLIC_URL')
  return {
    VC_APPLICATIONS: core.VC_APPLICATIONS + ',make',
    VC_MAKE_MODE: 'embedded',
    VC_CHAT_TEXT_ONLY: 'false'
  }
}

// Update generated endpoints on an offset change without rotating credentials or replacing databases.
export function syncDevPorts({ state, ports, offset }, url) {
  const env = load(state)
  if (Number(env.PUBLIC_DEV_PORT_OFFSET ?? 0) === offset) return
  const origins = devOrigins(ports)
  for (const id of Object.keys(origins)) {
    const file = join(state, 'components', id, 'config.json')
    const config = JSON.parse(readFileSync(file, 'utf8'))
    for (const peer of config.dependencies) {
      if (Object.hasOwn(origins, peer.applicationId)) peer.url = origins[peer.applicationId]
    }
    writeFileSync(file, JSON.stringify(config, null, 2) + '\n')
  }
  env.PUBLIC_DEV_PORT_OFFSET = offset
  env.PUBLIC_URL = url ?? `http://localhost:${ports.ui}`
  env.PUBLIC_STORAGE_URL = `http://127.0.0.1:${ports.storage}`
  writeFileSync(join(state, '.env'), renderEnv(env))
}

export function devServices(opts, { state, ports: p }, dirs, env) {
  const data = join(state, 'data'), components = join(state, 'components'), storage = join(state, 'storage')
  const nodes = JSON.stringify([{ id: 'node-1', url: `http://127.0.0.1:${p.node}`, tokenFile: join(storage, 'node.token') }])
  const external = externalStorage(env)
  let services = [
    { name: 'storage-node', cwd: repository, cmd: ['npm', 'run', 'start', '-w', '@sislexa/file-storage'], env: {
      HOST: '127.0.0.1', PORT: String(p.node), VC_FILE_STORAGE_NODE_ID: 'node-1', VC_FILE_STORAGE_DIR: join(data, 'blobs'),
      VC_FILE_STORAGE_CAPACITY_BYTES: env.PUBLIC_STORAGE_CAPACITY_BYTES, VC_FILE_STORAGE_TOKEN_FILE: join(storage, 'node.token') } },
    { name: 'identity', cwd: dirs.identity, cmd: [process.execPath, '--import', pathToFileURL(join(repository, 'scripts/minimal-runtime-loader.mjs')).href, '--import', 'tsx', 'apps/server/src/index.ts'], env: {
      HOST: '127.0.0.1', PORT: String(p.identity), SISLEXA_COMPONENT_CONFIG: join(components, 'identity/config.json'),
      IDENTITY_DATA_DIR: join(data, 'identity'), IDENTITY_SESSION_SECRET_FILE: join(state, 'identity-session.secret'),
      IDENTITY_PUBLIC_URL: env.PUBLIC_URL, IDENTITY_ADMIN_PASSWORD: env.PUBLIC_ADMIN_PASSWORD, VC_HIBP_CHECK: '0',
      VC_SMTP_URL: env.PUBLIC_SMTP_URL ?? '', VC_MAIL_FROM: env.PUBLIC_MAIL_FROM ?? '' } },
    { name: 'billing', cwd: dirs.billing, cmd: [process.execPath, '--import', pathToFileURL(join(repository, 'scripts/minimal-runtime-loader.mjs')).href, '--import', 'tsx', 'src/main.ts'], env: {
      HOST: '127.0.0.1', PORT: String(p.billing), BILLING_DATA_DIR: join(data, 'billing'),
      BILLING_DAILY_USER_MICRO_USD: env.PUBLIC_DAILY_USER_MICRO_USD, BILLING_DAILY_USER_TIME_ZONE: env.PUBLIC_TIME_ZONE,
      BILLING_DAILY_POLICY_REPLACE: '1', SISLEXA_COMPONENT_CONFIG: join(components, 'billing/config.json') } },
    // The storage design is edited in a working copy: the web bundle is rebuilt on every change and served from
    // apps/web/dist by the service, which itself restarts when its sources change (tsx watch).
    { name: 'storage-web', cwd: join(dirs.storage, 'apps/web'), cmd: ['npx', 'vite', 'build', '--watch'], env: {} },
    { name: 'storage', cwd: join(dirs.storage, 'apps/service'), cmd: ['npx', 'tsx', 'watch', 'src/main.ts'], env: {
      HOST: '127.0.0.1', PORT: String(p.storage),
      // The storage UI works in a preview frame (Make) without the Core sign-in; PUBLIC_STORAGE_DEV_USER= (empty) turns it off.
      STORAGE_DEV_USER: env.PUBLIC_STORAGE_DEV_USER ?? 'admin', STORAGE_DB_URL: `sqlite:${join(data, 'storage.sqlite')}`, STORAGE_NODES: nodes,
      STORAGE_DEFAULT_QUOTA_BYTES: env.PUBLIC_STORAGE_QUOTA_BYTES, STORAGE_AUTH_MODE: 'legacy', STORAGE_CORE_ID: env.PUBLIC_DOMAIN,
      STORAGE_CORE_URL: `http://127.0.0.1:${p.core}`, STORAGE_CORE_PUBLIC_URL: env.PUBLIC_URL, STORAGE_IDENTITY_URL: `http://127.0.0.1:${p.identity}`,
      VC_APPLICATION_STORAGE_TOKEN_FILE: join(storage, 'app.token'), STORAGE_CORE_SERVICE_TOKEN_FILE: join(storage, 'core-service.token'),
      STORAGE_IDENTITY_TOKEN_FILE: join(components, 'core/outgoing/identity.token') } },
    { name: 'core', cwd: join(repository, 'apps/server'), cmd: process.env.SISLEXA_MAKE_WATCH_CORE === '1'
      ? ['npx', 'tsx', 'watch', '--ignore', '**/.stand/**', 'src/index.ts']
      : ['npx', 'tsx', 'src/index.ts'], env: {
      HOST: '127.0.0.1', PORT: String(p.core), VC_DATA_DIR: join(data, 'core'), VC_CORE_ID: env.PUBLIC_DOMAIN, TZ: env.PUBLIC_TIME_ZONE ?? 'Europe/Minsk',
      VC_PUBLIC_URL: env.PUBLIC_URL, PUBLIC_URL: env.PUBLIC_URL, SISLEXA_COMPONENT_CONFIG: join(components, 'core/config.json'),
      VC_APPLICATIONS: `chat,identity,storage=http://127.0.0.1:${p.storage}`, VC_APPLICATION_STORAGE_TOKEN: env.PUBLIC_STORAGE_APP_TOKEN,
      VC_USER_MEMORY: env.VC_USER_MEMORY ?? process.env.VC_USER_MEMORY ?? '1',
      VC_CHAT_MODELS: env.PUBLIC_CHAT_MODELS, VC_CHAT_TEXT_ONLY: 'true', VC_CHAT_REQUIRE_BILLING: 'true', VC_KANBAN_MODE: 'off',
      VC_DEFAULT_ASSISTANT_MODE: 'chat', VC_KB_ROOT: join(repository, 'deploy/public/kb'),
      ...speechEnvironment(env), VC_FILE_STORAGE_MODE: 'remote', VC_FILE_STORAGE_URL: `http://127.0.0.1:${p.storage}`,
      VC_FILE_STORAGE_SERVICE_TOKEN_FILE: join(storage, 'core-service.token'), VC_FILE_STORAGE_NODES: nodes,
      VC_FILE_STORAGE_DEFAULT_QUOTA_BYTES: env.PUBLIC_STORAGE_QUOTA_BYTES,
      VC_LLM_RUNNER_CLAUDE_URL: env.PUBLIC_RUNNER_URL, VC_LLM_RUNNER_CODEX_URL: env.PUBLIC_RUNNER_URL, VC_LLM_RUNNER_TOKEN: env.PUBLIC_RUNNER_TOKEN,
      VC_MODEL_API_WEB: env.PUBLIC_MODEL_API_WEB === 'true' ? 'true' : 'false',
      VC_CHAT_MODEL_API: env.PUBLIC_CHAT_MODEL_API === 'true' ? 'true' : 'false',
      ...(readFileSync(join(state, 'model-api-ca.crt'), 'utf8').trim() ? { NODE_EXTRA_CA_CERTS: join(state, 'model-api-ca.crt') } : {}),
      VC_INTERNAL_TOKEN: env.PUBLIC_INTERNAL_TOKEN, VC_MCP_SECRET: env.PUBLIC_MCP_SECRET, VC_MCP_PUBLIC_BASE: `http://127.0.0.1:${p.core}`,
      VC_SMTP_URL: env.PUBLIC_SMTP_URL ?? '', VC_MAIL_FROM: env.PUBLIC_MAIL_FROM ?? '' } },
    { name: 'core-ui', cwd: dirs.ui, cmd: ['npm', 'run', 'dev'], env: { VC_API_PORT: String(p.core), VC_WEB_PORT: String(p.ui) } }
  ]
  if (external) {
    // The stand keeps its own users and database; only files live in the external service.
    services = services.filter(service => !['storage-node', 'storage-web', 'storage'].includes(service.name))
    Object.assign(services.find(service => service.name === 'core').env, {
      VC_APPLICATIONS: `chat,identity,storage=${external.url}`, VC_APPLICATION_STORAGE_TOKEN: external.appToken,
      VC_FILE_STORAGE_URL: external.url, VC_FILE_STORAGE_SERVICE_TOKEN_FILE: external.serviceTokenFile, VC_FILE_STORAGE_NODES: external.nodes })
  }
  const devCore = services.find(service => service.name === 'core').env
  Object.assign(devCore, studioDevEnvironment(opts, devCore, env.PUBLIC_URL))
  if (opts['studio-demo']) services.find(service => service.name === 'core').cmd.push('--native-studio-demo')
  if (opts['studio-dev'] === 'true') {
    if (process.env.NODE_ENV === 'production' || existsSync('/.dockerenv') || existsSync('/run/.containerenv'))
      throw Error('--studio-dev requires native development')
    services.find(service => service.name === 'core').cmd.push('--studio-dev-shop')
  }
  return { services, storage, external }
}

async function startDev(opts, config, children, stop) {
  if (opts['studio-demo'] && (existsSync('/.dockerenv') || existsSync('/run/.containerenv')))
    throw Error('--studio-demo is only available in native dev')
  const { state, ports: p } = config
  if (!existsSync(join(state, '.env'))) await install({ ...opts, mode: 'dev', state })
  else syncDevPorts(config, opts.url)
  const { corePreparationScript, requireSuccess, spawnLoggedService } = await import('./public-dev-bootstrap.mjs')
  applyModelApi(state, opts)
  await applySpeechApi(state)
  const env = load(state)
  const root = resolve(opts.workspace ?? devWorkspace())
  const dirs = {
    identity: opts['identity-dir'] ?? join(root, 'identity'),
    billing: opts['billing-dir'] ?? join(root, 'billing'),
    storage: opts['storage-dir'] ?? join(root, 'storage'),
    ui: opts['core-ui-dir'] ?? join(root, 'sislexa-core-ui')
  }
  for (const [name, dir] of Object.entries(dirs)) if (!existsSync(join(dir, 'package.json'))) throw Error(`Working copy for ${name} not found: ${dir}`)
  const data = join(state, 'data'), logs = join(state, 'logs')
  mkdirSync(data, { recursive: true }); mkdirSync(logs, { recursive: true })
  mkdirSync(join(data, 'core'), { recursive: true })
  copyFileSync(join(state, 'identity-session.secret'), join(data, 'core', 'session.secret'))
  chmodSync(join(data, 'core', 'session.secret'), 0o600)
  const { services, storage, external } = devServices(opts, config, dirs, env)
  // Component peers verify each other's release metadata, as the stand's run.sh exports it.
  const meta = (dir, apiVersion) => {
    const commit = gitCommit(dir)
    const version = dir === repository ? coreVersion() : JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version
    return { VC_APPLICATION_COMMIT: commit, VC_RELEASE_COMMIT: commit, VC_APPLICATION_VERSION: version, VC_APPLICATION_API_VERSION: apiVersion, VC_APPLICATION_DATA_VERSION: '1.0.0' }
  }
  const versions = { identity: meta(dirs.identity, '1.5.0'), billing: meta(dirs.billing, '1.2.0'), core: meta(repository, '1.1.0') }
  for (const service of services) if (versions[service.name]) Object.assign(service.env, versions[service.name])
  // A fresh working copy has no web bundle yet and the service refuses to start without it.
  if (!external && !existsSync(join(dirs.storage, 'apps/web/dist/index.html'))) {
    const built = spawnSync('npx', ['vite', 'build'], { cwd: join(dirs.storage, 'apps/web'), stdio: 'inherit', shell: WINDOWS, windowsHide: true })
    if (built.status !== 0) throw Error('Storage web build failed')
  }
  // Finish schema initialization and close both SQLite owners before starting services.
  mkdirSync(join(data, 'identity'), { recursive: true })
  requireSuccess(spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    corePreparationScript(pathToFileURL(join(repository, 'apps/server/src/db/database.ts')).href, SIGNUP_ROLE)], {
    cwd: repository, stdio: 'inherit', windowsHide: true,
    env: { ...process.env, PUBLIC_CORE_DB: join(data, 'core', 'voicechat.db') }
  }), 'Core database preparation')
  requireSuccess(spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    testUsersScript(pathToFileURL(join(dirs.identity, 'apps/server/src/store/open.ts')).href,
      { capabilities: [...devCapabilities(env, opts['studio-dev'] === 'true'), ...(opts['studio-demo'] ? ['projects.use'] : [])],
        seed: Boolean(opts['test-users']) })], {
    cwd: dirs.identity, stdio: 'inherit', windowsHide: true,
    env: { ...process.env, PUBLIC_TEST_USERS_PASSWORD: testUsersPassword(opts),
      PUBLIC_TEST_USERS_DB: join(data, 'identity', 'identity.db'), IDENTITY_DATABASE_URL: '' }
  }), 'Identity database preparation')
  if (opts['studio-demo']) {
    const { VC_APPLICATIONS, VC_USER_MEMORY } = services.find(service => service.name === 'core').env
    requireSuccess(spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import { openIdentityStore } from ${JSON.stringify(pathToFileURL(join(dirs.identity, 'apps/server/src/store/open.ts')).href)}
      import { VoiceChatDb } from './apps/server/src/db/database.ts'
      import { prepareDemoOwners, seedStudioDemo } from './apps/server/src/studio/demo.ts'
      const core = new VoiceChatDb(process.env.PUBLIC_CORE_DB)
      try { await prepareDemoOwners(core) } finally { await core.close() }
      const identity = await openIdentityStore({ filename: process.env.PUBLIC_TEST_USERS_DB, cleanup: {} })
      try {
        const db = new VoiceChatDb(process.env.PUBLIC_CORE_DB, { ports: { identity: () => identity.store } })
        try {
          const demo = await seedStudioDemo(db, ${opts['studio-demo'] === 'change'}, process.env.PUBLIC_TEST_USERS_PASSWORD)
          const { demoBackup } = await import('./apps/server/src/studio/demoBackup.ts')
          const backup = await demoBackup(process.env.PUBLIC_CORE_DB, ${opts['studio-demo'] === 'restore'})
          await db.settings.setAppConfig('studio.demo.backup', JSON.stringify(backup))
          console.log('[studio-demo]', { ...demo, backup })
        }
        finally { await db.close() }
      } finally { await identity.close() }
    `], { cwd: repository, stdio: 'inherit', windowsHide: true,
      env: { ...process.env, PUBLIC_TEST_USERS_PASSWORD: testUsersPassword(opts), PUBLIC_TEST_USERS_DB: join(data, 'identity', 'identity.db'),
        VC_APPLICATIONS, VC_USER_MEMORY, PUBLIC_CORE_DB: join(data, 'core', 'voicechat.db'), IDENTITY_DATABASE_URL: '', VC_DB_URL: '' }
    }), 'Studio demo preparation')
  }
  for (const service of services) {
    const log = join(logs, service.name + '.log')
    const child = spawnLoggedService(service, log, message => {
      console.error(message)
      stop()
      process.exit(1)
    })
    children.push(child)
    const health = {
      core: 'http://127.0.0.1:' + p.core + '/api/health',
      identity: 'http://127.0.0.1:' + p.identity + '/v1/health',
      billing: 'http://127.0.0.1:' + p.billing + '/api/health',
      storage: 'http://127.0.0.1:' + p.storage + '/healthz',
      'storage-node': 'http://127.0.0.1:' + p.node + '/v1/health',
      'core-ui': 'http://127.0.0.1:' + p.ui + '/'
    }[service.name]
    const request = service.name === 'storage-node'
      ? { headers: { authorization: 'Bearer ' + readFileSync(join(storage, 'node.token'), 'utf8').trim() } }
      : {}
    if (health) {
      // A service that exits during start-up fails the start at once, with the end of its log.
      const exited = new Promise((_, reject) => child.once('exit', code => setTimeout(() => reject(Error(
        `${service.name} exited with ${code} during start-up; log ${log}:\n${readFileSync(log, 'utf8').split('\n').slice(-15).join('\n')}`)), 300)))
      exited.catch(() => {})
      try { await Promise.race([waitHealthy(health, 90, request), exited]) } catch (error) { stop(); throw error }
    }
  }
  await Promise.all(['core', 'identity', 'billing'].map(name =>
    waitHealthy('http://127.0.0.1:' + p[name] + '/v1/ready')))
  console.log(`Public build (dev) is up: ${env.PUBLIC_URL}; logs ${logs}; Ctrl+C stops it`)
}



if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...rest] = process.argv.slice(2)
  const opts = options(rest)
  if ('studio-demo' in opts && command !== 'dev') throw Error('--studio-demo is only available in native dev')
  const run = { install: () => install(opts).then(r => console.log(`State ${r.state} (${r.mode}), ${r.url}`)), docker: () => docker(opts), update: () => update(opts), 'docker-down': () => dockerDown(opts), 'docker-stop': () => dockerStop(opts), dev: () => dev(opts), stop: () => devStop(opts, { required: true }), 'dev-stop': () => devStop(opts), 'dev-status': () => devStatus(opts), 'docker-status': () => dockerStatus(opts), limit: () => limit(opts) }[command]
  if (!run) { console.error('Usage: node scripts/public-build.mjs install|docker|update|docker-down|docker-stop|dev|stop|dev-stop|limit [options]'); process.exit(2) }
  Promise.resolve(run()).catch(error => { console.error(`public-build: ${error.message}`); process.exitCode = 1 })
}
