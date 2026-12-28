import { deflateRawSync } from 'node:zlib'
import { STAND_CHAT_PATH } from '@voicechat/shared'

// Run on the agent with the Node runtime used by the stand. Never source env files
// or forward launcher output, process errors, HTTP headers or arbitrary response fields.
const program = String.raw`
const fs = require('node:fs')
const { join, isAbsolute, basename } = require('node:path')
const { spawnSync } = require('node:child_process')
const input = JSON.parse(process.argv[1])
const home = join(process.env.HOME, '.sislexa')
function read(path) { try { return fs.readFileSync(path, 'utf8') } catch { return '' } }
function entries(path) { try { return fs.readdirSync(path) } catch { return [] } }
function json(path) { try { return JSON.parse(read(path)) || {} } catch { return {} } }
function env(path) {
  const values = Object.create(null)
  for (const match of read(path).matchAll(/(?:^|\s)([A-Z_]+)=["']?([^\s"'#;]+)/gm)) values[match[1]] = match[2]
  return values
}
function run(file, args, cwd, timeout = 3000) {
  const r = spawnSync(file, args, { cwd, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] })
  return r.status === 0 ? r.stdout.trim() : null
}
function port(...values) {
  return values.map(Number).find(n => Number.isInteger(n) && n > 0 && n <= 65535) || null
}
// Older launchers saved just {share}. Find the listening child of npm/tsx.
function listener(folder, service) {
  const pid = read(join(folder, 'run', service + '.pid')).trim()
  if (!/^[1-9]\d*$/.test(pid)) return null
  const pids = new Set([pid])
  const rows = (run('ps', ['-axo', 'pid=,ppid=']) || '').split('\n').map(line => line.trim().split(/\s+/))
  for (let i = 0; i < 10; i++) for (const [child, parent] of rows) if (pids.has(parent)) pids.add(child)
  const sockets = run('lsof', ['-nP', '-a', '-p', [...pids].join(','), '-iTCP', '-sTCP:LISTEN', '-Fn'])
  return port(sockets?.match(/:(\d+)$/m)?.[1])
}
function resolveStand(key) {
  const dev = key === 'dev'
  const folder = dev ? join(home, 'dev') : join(home, 'stands', key)
  const mode = json(join(folder, 'mode.json'))
  const launcher = env(join(folder, 'run.sh'))
  const core = env(join(folder, 'env/core.env'))
  const ui = env(join(folder, 'env/core-ui.env'))
  const base = Number(launcher.SISLEXA_STAND_PORT_BASE || mode.portBase)
  const corePort = port(core.PORT, core.VC_API_PORT, launcher.CORE_PORT, launcher.VC_API_PORT, launcher.PORT, mode.corePort, base + 787,
    json(join(folder, 'run/core.source.json')).port) || listener(folder, 'core') || (dev ? 28787 : 31787)
  const uiPort = port(ui.VC_WEB_PORT, ui.PORT, launcher.UI_PORT, launcher.VC_WEB_PORT, launcher.SISLEXA_STAND_UI_PORT, mode.uiPort,
    core.VC_PUBLIC_URL?.match(/:(\d+)/)?.[1], json(join(folder, 'run/core-ui.source.json')).port)
    || listener(folder, 'core-ui') || (dev ? 25273 : 35273)
  return { name: key, folder, corePort, uiPort }
}
// The minimal dev stand (public:dev) lives in any workspace; its launcher leaves this record.
function minimalStand() {
  const record = json(join(home, 'run/minimal-stand.json'))
  if (typeof record.workspace !== 'string' || !isAbsolute(record.workspace) || !fs.existsSync(record.workspace)) return null
  const corePort = port(record.corePort), uiPort = port(record.uiPort)
  return corePort && uiPort ? { name: 'minimal', folder: record.workspace, corePort, uiPort } : null
}
function repositories(folder) {
  const paths = new Set([folder])
  for (const dir of ['src', 'repos', '']) {
    for (const item of entries(join(folder, dir))) paths.add(join(folder, dir, item))
  }
  for (const file of entries(join(folder, 'run')).filter(f => f.endsWith('.source.json'))) {
    const { root } = json(join(folder, 'run', file))
    if (typeof root === 'string' && isAbsolute(root)) paths.add(root)
  }
  const copies = []
  for (const path of paths) {
    if (!fs.existsSync(join(path, '.git'))) continue
    const git = (...args) => run('git', ['--no-optional-locks', ...args], path)
    const status = git('status', '--porcelain')
    if (status === null) continue
    const counts = git('rev-list', '--left-right', '--count', 'HEAD...origin/dev') ??
      git('rev-list', '--left-right', '--count', 'HEAD...dev')
    const [aheadOfDev, behindDev] = counts ? counts.split(/\s+/).map(Number) : [null, null]
    copies.push({ path, branch: git('rev-parse', '--abbrev-ref', 'HEAD'), dirty: status ? status.split('\n').length : 0, aheadOfDev, behindDev })
  }
  return copies
}
async function alive(port, path) {
  try {
    const response = await fetch('http://127.0.0.1:' + port + path, { redirect: 'error', signal: AbortSignal.timeout(1800) })
    await response.body?.cancel()
    return response.ok
  } catch { return false }
}
// Version and commit of the running Core, so "what runs on the stand" needs no second call.
async function health(port) {
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(1800) })
    if (!response.ok) { await response.body?.cancel(); return { alive: false } }
    const body = await response.json().catch(() => ({}))
    const text = value => typeof value === 'string' && /^[\w.+-]{1,64}$/.test(value) ? value : null
    // A stand started from working copies has no release: its version is in the application block.
    return { alive: true, version: text(body.version) ?? text(body.application?.version), commit: text(body.commit) ?? text(body.application?.commit) }
  } catch { return { alive: false } }
}
async function describe(stand) {
  const [core, uiAlive] = await Promise.all([health(stand.corePort), alive(stand.uiPort, '/')])
  return { ...stand, coreAlive: core.alive, coreVersion: core.version ?? null, coreCommit: core.commit ?? null, uiAlive, repositories: input.git === false ? [] : repositories(stand.folder) }
}
async function chat({ folder, corePort }) {
  const share = json(join(folder, 'mode.json')).share
  const base = typeof share === 'string' && isAbsolute(share) ? share : folder
  const token = env(join(base, 'env/core.env')).VC_INTERNAL_TOKEN ||
    env(join(base, 'env/secrets.env')).VC_INTERNAL_TOKEN || json(join(base, 'private/secrets.json')).internal
  if (typeof token !== 'string' || !token) return { error: 'stand_token_missing' }
  const url = new URL('http://127.0.0.1:' + corePort + input.path)
  if (input.id) url.searchParams.set('id', input.id)
  if (input.query) url.searchParams.set('query', input.query)
  const response = await fetch(url, { headers: { authorization: 'Bearer ' + token },
    redirect: 'error', signal: AbortSignal.timeout(10000) })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    if (response.status === 404 && body?.error === 'conversation_not_found') return { error: 'conversation_not_found' }
    return { error: 'stand_api_unavailable', status: response.status }
  }
  const data = await response.json()
  // Only return public fields. Even a message containing the credential must stay local.
  const clean = value => String(value ?? '').split(token).join('[redacted]')
  if (input.id) {
    const messages = data.messages.map(m => ({ id: clean(m.id), role: clean(m.role), text: clean(m.text), time: clean(m.time) }))
    while (messages.length > 1 && JSON.stringify(messages).length > 16000) messages.shift()
    if (messages.length === 1) messages[0].text = messages[0].text.slice(-15000)
    return { id: clean(data.id), messages }
  }
  return { conversations: data.conversations.map(c => ({ id: clean(c.id), title: clean(c.title).slice(0, 200),
    scope: clean(c.scope), updatedAt: Number(c.updated_at) })) }
}
function sync(stand) {
  const copies = repositories(stand.folder).filter(r => !input.repository || r.path === input.repository || basename(r.path) === input.repository)
  if (!copies.length || (input.repository && copies.length !== 1)) return { error: 'select_repository' }
  return { repositories: copies.map(({ path, dirty, branch }) => {
    if (dirty || branch === 'HEAD') return { path, skipped: dirty ? 'dirty' : 'detached' }
    const git = (...args) => run('git', args, path, 60000) !== null
    const synced = git('fetch', 'origin', 'dev') && git('merge', '--ff-only', 'FETCH_HEAD')
    return { path, synced }
  }) }
}
async function main() {
  const names = entries(join(home, 'stands')).filter(name => name !== 'dev' && /^[\w.-]+$/.test(name) &&
    fs.existsSync(join(home, 'stands', name, 'mode.json')))
  if (fs.existsSync(join(home, 'dev/run.sh')) || fs.existsSync(join(home, 'dev/env/core.env'))) names.unshift('dev')
  const minimal = names.includes('minimal') ? null : minimalStand()
  if (input.op === 'ports') return [...names.map(resolveStand), ...(minimal ? [minimal] : [])].flatMap(s => [s.corePort, s.uiPort])
  if (input.op === 'list') return { stands: await Promise.all([...names.map(resolveStand), ...(minimal ? [minimal] : [])].map(describe)) }
  if (!names.includes(input.stand) && !(minimal && input.stand === 'minimal')) return { error: 'stand_not_found' }
  const stand = names.includes(input.stand) ? resolveStand(input.stand) : minimal
  if (input.op === 'chat') return chat(stand)
  if (input.op === 'sync') return sync(stand)
  if (input.op === 'control') {
    const script = join(stand.folder, 'run.sh')
    if (!fs.existsSync(script)) return { error: 'stand_launcher_missing' }
    const args = [input.action, ...(input.service ? [input.service] : [])]
    const executable = fs.statSync(script).mode & 0o111
    const result = spawnSync(executable ? script : 'sh', executable ? args : [script, ...args],
      { cwd: stand.folder, timeout: 240000, stdio: 'ignore' })
    if (result.status !== 0) return { error: 'stand_control_failed' }
  }
  return { stands: [await describe(stand)] }
}
main().then(result => console.log(JSON.stringify(result))).catch(() => console.log('{"error":"stand_request_failed"}'))
`

// The Windows agent hands the command to Git Bash through cmd, whose command line is limited to
// 8191 characters: the quoted program (9 KB) arrived cut off and bash reported an unclosed quote.
// The program therefore travels deflated in base64, inside backticks so no quoting is involved.
export function standCommand(request: Record<string, unknown>) {
  const packed = deflateRawSync(Buffer.from(program, 'utf8'), { level: 9 }).toString('base64')
  const input = Buffer.from(JSON.stringify({ ...request, path: STAND_CHAT_PATH }), 'utf8').toString('base64')
  return 'node -e \'process.argv[1]=Buffer.from(process.argv[1],`base64`).toString();'
    + 'eval(require(`node:zlib`).inflateRawSync(Buffer.from(`' + packed + '`,`base64`)).toString())\' '
    + input + ' 2>/dev/null'
}
