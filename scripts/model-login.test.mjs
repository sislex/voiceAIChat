import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, statSync, readdirSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { run, coreUrl, codexConfig } from './model-login.mjs'

const script = resolve(import.meta.dirname, 'model-login.mjs')
const secret = 'synthetic-model-token-never-print'
const read = path => readFileSync(path, 'utf8')
function put(path, text) { mkdirSync(resolve(path, '..'), { recursive: true }); writeFileSync(path, text) }
function child(command, args, env, input = '') {
  return new Promise((resolveChild, reject) => {
    const proc = spawn(command, args, { env, cwd: env.HOME, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    const timer = setTimeout(() => { proc.kill('SIGKILL') }, 30000)
    proc.stdout.on('data', chunk => { stdout += chunk })
    proc.stderr.on('data', chunk => { stderr += chunk })
    proc.on('error', error => { clearTimeout(timer); reject(error) })
    proc.on('close', (code, signal) => { clearTimeout(timer); resolveChild({ code, signal, stdout, stderr, args }) })
    proc.stdin.on('error', () => {})
    proc.stdin.end(input)
  })
}
async function fixture(t, options = {}) {
  const home = mkdtempSync(join(tmpdir(), 'model-login-'))
  const env = {
    PATH: process.env.PATH, HOME: home, SISLEXA_HOME: join(home, "sislexa space's"),
    CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'),
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
  }
  const requests = []
  const server = createServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization, apiKey: req.headers['x-api-key'] })
    req.resume()
    if (req.url === '/api/model-runner/v1/health') {
      res.writeHead(options.status || 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(options.body || { capabilities: { providerProxy: ['anthropic', 'openai'] } }))
    } else {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Synthetic provider reached' } }))
    }
  })
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  const core = 'http://127.0.0.1:' + server.address().port
  t.after(async () => { server.closeAllConnections(); await new Promise(done => server.close(done)); rmSync(home, { recursive: true, force: true }) })
  const paths = { claude: join(env.CLAUDE_CONFIG_DIR, 'settings.json'), codex: join(env.CODEX_HOME, 'config.toml'),
    profile: join(env.CODEX_HOME, 'sislexa.config.toml'), token: join(env.SISLEXA_HOME, 'config/core/model.token'),
    state: join(env.SISLEXA_HOME, 'state/model-login.json'), helper: join(env.SISLEXA_HOME, 'config/core/model-token-helper.cjs') }
  const output = []
  const invoke = opts => run({ env, core, token: secret, log: value => output.push(value), ...opts })
  return { home, env, paths, core, server, requests, output, invoke,
    cli: (args, input = '') => child(process.execPath, [script, ...args], { ...env, SISLEXA_MODEL_API_URL: core }, input) }
}

test('round trip restores exact bytes, foreign settings and credentials; repeated login is idempotent', async t => {
  const f = await fixture(t)
  const claude = '{ "env": {"KEEP":"value","ANTHROPIC_AUTH_TOKEN":"previous-secret"}, "apiKeyHelper":"old-helper", "permissions":{"allow":["Read"]} }\r\n'
  const codex = '# original\r\nmodel = "test-model"\r\nmodel_provider = "openai" # keep comment\r\nprofile = "old"\r\n[projects."/tmp"]\r\ntrust_level = "trusted"\r\n'
  const profile = '# existing profile\nmodel = "old"\n'
  put(f.paths.claude, claude); put(f.paths.codex, codex); put(f.paths.profile, profile)
  const credentials = join(f.env.CLAUDE_CONFIG_DIR, '.credentials.json')
  const auth = join(f.env.CODEX_HOME, 'auth.json')
  put(credentials, '{"subscription":"untouched"}'); put(auth, '{"subscription":"untouched"}')
  await f.invoke()
  const after = [read(f.paths.claude), read(f.paths.codex), read(f.paths.state)]
  assert.equal(JSON.parse(after[0]).env.KEEP, 'value')
  assert.ok(after[1].includes('[projects."/tmp"]\r\ntrust_level = "trusted"\r\n'))
  assert.equal(statSync(f.paths.token).mode & 0o777, 0o600)
  assert.equal(statSync(f.paths.state).mode & 0o777, 0o600)
  const helper = await child(process.execPath, [f.paths.helper], f.env)
  assert.equal(helper.stdout, secret)
  assert.ok(!helper.args.join(' ').includes(secret))
  await f.invoke()
  assert.deepEqual([read(f.paths.claude), read(f.paths.codex), read(f.paths.state)], after)
  await f.invoke({ command: 'status' })
  assert.ok(f.output.some(line => line === 'claude: Sislexa'))
  assert.ok(f.output.some(line => line === 'Core: available'))
  assert.ok(!f.output.join('\n').includes(secret))
  assert.ok(!after.join('\n').includes(secret))
  await f.invoke({ command: 'logout' })
  assert.equal(read(f.paths.claude), claude); assert.equal(read(f.paths.codex), codex); assert.equal(read(f.paths.profile), profile)
  assert.equal(read(credentials), '{"subscription":"untouched"}'); assert.equal(read(auth), '{"subscription":"untouched"}')
  assert.equal(existsSync(f.paths.token), false)
  const archive = readdirSync(join(f.env.SISLEXA_HOME, 'state')).find(name => name.startsWith('model.token.'))
  assert.equal(read(join(f.env.SISLEXA_HOME, 'state', archive)), secret + '\n')
  await f.invoke({ command: 'logout' })
})

test('absent configs stay absent after logout; standalone copy accepts stdin without leaking token', async t => {
  const f = await fixture(t)
  const copy = join(f.home, 'model-login.mjs')
  copyFileSync(script, copy)
  const result = await child(process.execPath, [copy, 'login', '--core', f.core], f.env, secret + '\n')
  assert.equal(result.code, 0, result.stderr)
  assert.ok(!JSON.stringify(result).includes(secret))
  await f.invoke({ command: 'logout' })
  for (const name of ['claude', 'codex', 'profile']) assert.equal(existsSync(f.paths[name]), false)
})

test('--only supports partial login and logout, token stays for remaining CLI', async t => {
  const f = await fixture(t)
  await f.invoke({ only: 'claude' })
  assert.equal(existsSync(f.paths.codex), false)
  await f.invoke({ only: 'codex' })
  await f.invoke({ command: 'logout', only: 'claude' })
  assert.equal(existsSync(f.paths.claude), false)
  assert.equal(read(f.paths.token), secret + '\n')
  await f.invoke({ command: 'logout', only: 'codex' })
  assert.equal(existsSync(f.paths.token), false)
})

test('token-file works, token option rejected with no echo, status reports changed configuration', async t => {
  const f = await fixture(t)
  const tokenFile = join(f.home, 'input-token')
  put(tokenFile, secret + '\n')
  const result = await f.cli(['login', '--only', 'codex', '--token-file', tokenFile])
  assert.equal(result.code, 0, result.stderr)
  assert.ok(!JSON.stringify(result).includes(secret))
  const bad = await f.cli(['login', '--token', secret])
  assert.equal(bad.code, 1)
  assert.ok(!(bad.stdout + bad.stderr).includes(secret))
  put(f.paths.codex, read(f.paths.codex).replace('model_provider = "sislexa"', 'model_provider = "openai"'))
  await f.invoke({ command: 'status', only: 'codex' })
  assert.ok(f.output.some(line => line.includes('settings changed')))
})

for (const options of [{ status: 401 }, { status: 403 }, { status: 503 },
  { body: { capabilities: { providerProxy: false } } },
  { body: { capabilities: { providerProxy: ['anthropic'] } } }]) {
  test('failed preflight changes no files: ' + JSON.stringify(options), async t => {
    const f = await fixture(t, options)
    await assert.rejects(f.invoke())
    assert.equal(existsSync(f.env.SISLEXA_HOME), false)
    assert.equal(existsSync(f.paths.claude), false)
    assert.equal(existsSync(f.paths.codex), false)
  })
}
test('unavailable Core and redirects cannot change existing configuration or leak credentials', async t => {
  const f = await fixture(t)
  put(f.paths.claude, '{}')
  await assert.rejects(f.invoke({ core: 'http://127.0.0.1:1' }), /unavailable/)
  assert.equal(read(f.paths.claude), '{}')
  f.server.removeAllListeners('request')
  f.server.on('request', (req, res) => { res.writeHead(302, { location: f.core + '/capture' }); res.end() })
  await assert.rejects(f.invoke(), /unavailable/)
  assert.equal(read(f.paths.claude), '{}')
  assert.equal(existsSync(f.env.SISLEXA_HOME), false)
})
test('unrelated edits made while connected survive logout; conflicts fail before token movement', async t => {
  const f = await fixture(t)
  put(f.paths.claude, '{"env":{"KEEP":"yes"}}\n')
  put(f.paths.codex, '# initial\n')
  await f.invoke()
  const config = JSON.parse(read(f.paths.claude)); config.newSetting = true
  put(f.paths.claude, JSON.stringify(config))
  put(f.paths.codex, read(f.paths.codex) + '\n[projects."/new"]\ntrust_level = "trusted"\n')
  await f.invoke({ command: 'logout' })
  assert.deepEqual(JSON.parse(read(f.paths.claude)), { env: { KEEP: 'yes' }, newSetting: true })
  assert.equal(read(f.paths.codex), '# initial\n\n[projects."/new"]\ntrust_level = "trusted"\n')
  await f.invoke()
  put(f.paths.codex, 'model_provider = "another"\n')
  await assert.rejects(f.invoke({ command: 'logout' }), /changed/)
  assert.equal(read(f.paths.token), secret + '\n')
})
test('TOML multiline values and quoted keys remain intact; existing Sislexa provider is restored', async t => {
  const f = await fixture(t)
  const original = 'instructions = """\nmodel_provider = "not-a-key"\n[model_providers.sislexa]\n"""\n"model_provider" = "openai"\n[model_providers."sislexa"]\nname = "old"\nbase_url = "https://old"\n[model_providers.other]\nname = "other"\n'
  put(f.paths.codex, original)
  await f.invoke({ only: 'codex' })
  const configured = read(f.paths.codex)
  assert.ok(configured.includes('instructions = """\nmodel_provider = "not-a-key"\n[model_providers.sislexa]\n"""'))
  assert.ok(configured.includes('[model_providers.other]\nname = "other"\n'))
  await f.invoke({ command: 'logout' })
  assert.equal(read(f.paths.codex), original)
})
test('malformed settings do not partially change either CLI or token', async t => {
  const f = await fixture(t)
  put(f.paths.claude, '{"keep":true}')
  put(f.paths.codex, 'model = """unfinished')
  await assert.rejects(f.invoke(), /Unclosed TOML/)
  assert.equal(read(f.paths.claude), '{"keep":true}')
  assert.equal(existsSync(f.paths.token), false)
})
test('Core URL normalizes existing model API prefix and rejects URL credentials', () => {
  assert.equal(coreUrl('https://core/api/model-runner/'), 'https://core')
  assert.equal(coreUrl('https://core/api/model-runner/v1'), 'https://core')
  assert.throws(() => coreUrl('https://user:secret@core'), /credentials/)
  assert.throws(() => coreUrl('file:///tmp/core'), /HTTP/)
  assert.throws(() => codexConfig('model_providers = {}\n', 'https://core', '/helper'), /inline/)
})

test('TOML comments containing equals, quoted keys and array tables are unrelated text', () => {
  const foreign = '# example = value\nnotify = ["x"]\n[plugins]\n"key=with=equals" = false\n[[repositories]]\npath = "/tmp"\n'
  assert.ok(codexConfig(foreign, 'https://core', '/helper').text.includes(foreign))
})

test('default home layout and environment URL work without explicit directory overrides', async t => {
  const f = await fixture(t)
  const result = await child(process.execPath, [script, 'login', '--only', 'claude'],
    { PATH: process.env.PATH, HOME: f.home, SISLEXA_MODEL_API_URL: f.core + '/api/model-runner' }, secret)
  assert.equal(result.code, 0, result.stderr)
  assert.equal(read(join(f.home, '.sislexa/config/core/model.token')), secret + '\n')
  assert.equal(JSON.parse(read(join(f.home, '.claude/settings.json'))).env.ANTHROPIC_BASE_URL,
    f.core + '/api/model-runner/v1/provider/anthropic')
})

test('status checks only connected providers, and reports missing token without exposing it', async t => {
  const f = await fixture(t, { body: { capabilities: { providerProxy: { providers: ['anthropic'] } } } })
  await f.invoke({ only: 'claude' })
  await f.invoke({ command: 'status' })
  assert.ok(f.output.includes('Core: available'))
  rmSync(f.paths.token)
  await f.invoke({ command: 'status' })
  assert.ok(f.output.some(line => line.includes('missing or empty')))
})

// Opt-in real installed clients, always synthetic credentials and loopback HTTP.
// A deliberate provider 400 terminates the request without spending model credit.
test('installed Claude and Codex route through Core using file-backed credentials', {
  skip: process.env.MODEL_LOGIN_LIVE_CLI !== '1', timeout: 90000
}, async t => {
  const f = await fixture(t)
  put(join(f.env.CLAUDE_CONFIG_DIR, '.credentials.json'), JSON.stringify({
    claudeAiOauth: { accessToken: 'synthetic-subscription', refreshToken: 'synthetic-refresh',
      expiresAt: Date.now() + 86400000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' }
  }))
  put(join(f.home, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true }))
  put(join(f.env.CODEX_HOME, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-old-key' }))
  await f.invoke()
  const claude = await child('claude', ['-p', 'Say OK', '--model', 'claude-sonnet-4-6', '--max-turns', '1'], {
    ...f.env, ANTHROPIC_AUTH_TOKEN: 'synthetic-inherited-token', ANTHROPIC_API_KEY: 'synthetic-inherited-key'
  })
  const anthropic = f.requests.find(row => row.url.startsWith('/api/model-runner/v1/provider/anthropic/v1/messages'))
  assert.ok(anthropic, 'Claude did not reach proxy: ' + claude.stderr)
  assert.ok(anthropic.apiKey === secret || anthropic.authorization === 'Bearer ' + secret, 'Claude did not use helper token')
  const codex = await child('codex', ['--no-daemon', 'exec', '--skip-git-repo-check', '--model', 'gpt-5.4', 'Say OK'], f.env)
  const openai = f.requests.find(row => row.url.startsWith('/api/model-runner/v1/provider/openai/responses'))
  assert.ok(openai, 'Codex did not reach proxy: ' + codex.stderr)
  assert.equal(openai.authorization, 'Bearer ' + secret)
  assert.ok(!(claude.stdout + claude.stderr + codex.stdout + codex.stderr).includes(secret))
})
