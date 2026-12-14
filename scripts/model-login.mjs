#!/usr/bin/env node
// Standalone Node 22+ client. Never import repository code or store provider credentials.
import { readFileSync, writeFileSync, mkdirSync, chmodSync, renameSync, unlinkSync, rmdirSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { randomUUID } from 'node:crypto'

export const DEFAULT_CORE = 'https://89.125.68.35'
const prefix = '/api/model-runner/v1'
const fail = message => { throw new Error(message) }
const read = path => { try { return readFileSync(path, 'utf8') } catch (e) { if (e.code === 'ENOENT') return null; throw e } }
const json = text => { try { return JSON.parse(text || '{}') } catch { fail('Invalid JSON settings; nothing changed.') } }
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"

export function coreUrl(value) {
  let url
  try { url = new URL(value) } catch { fail('Core address must be an HTTP(S) URL.') }
  if (!['https:', 'http:'].includes(url.protocol)) fail('Core address must be an HTTP(S) URL.')
  if (url.username || url.password || url.search || url.hash)
    fail('Core address must not contain credentials, a query or a fragment.')
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/api\/model-runner(?:\/v1)?$/, '')
  return url.href.replace(/\/+$/, '')
}

export async function health(core, token, names) {
  let response, body
  try {
    response = await fetch(core + prefix + '/health', {
      headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(10000)
    })
  } catch { fail('Core unavailable: check address, network and TLS certificate (NODE_EXTRA_CA_CERTS).') }
  if (!response.ok) fail(response.status === 401 || response.status === 403
    ? 'Core rejected the model token (HTTP ' + response.status + ').'
    : 'Core health failed (HTTP ' + response.status + ').')
  try { body = await response.json() } catch { fail('Core returned invalid health JSON.') }
  const proxy = body?.capabilities?.providerProxy
  const providers = Array.isArray(proxy) ? proxy : Array.isArray(proxy?.providers) ? proxy.providers
    : object(proxy) ? Object.keys(proxy).filter(key => proxy[key] === true) : []
  for (const name of names) {
    const provider = name === 'claude' ? 'anthropic' : 'openai'
    if (!providers.includes(provider)) fail('Core does not advertise providerProxy for ' + provider + '.')
  }
}

// Track strings, multiline strings, comments and nested arrays/inline tables.
// Apparent keys/headers inside values must never become edit targets.
function statements(source) {
  const result = []
  let start = 0, depth = 0, string = '', triple = false, comment = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (comment) { if (c !== '\n') continue; comment = false }
    else if (string) {
      if (c === '\\' && string === '"') { i++; continue }
      if (c === string && (!triple || source.slice(i, i + 3) === string.repeat(3))) {
        if (triple) i += 2
        string = ''; triple = false
      }
      continue
    } else if (c === '"' || c === "'") {
      string = c; triple = source.slice(i, i + 3) === c.repeat(3)
      if (triple) i += 2
      continue
    } else if (c === '#') comment = true
    else if (c === '[' || c === '{') depth++
    else if (c === ']' || c === '}') depth--
    if (c === '\n' && depth === 0) { result.push({ start, end: i + 1, text: source.slice(start, i + 1) }); start = i + 1 }
  }
  if (string || depth) fail('Unclosed TOML value; nothing changed.')
  if (start < source.length) result.push({ start, end: source.length, text: source.slice(start) })
  return result
}
function keyParts(text) {
  const parts = text.match(/"(?:\\.|[^"\\])*"|'[^']*'|[A-Za-z0-9_-]+/g) || []
  if (text.replace(/"(?:\\.|[^"\\])*"|'[^']*'|[A-Za-z0-9_-]+|[.\s]/g, '')) fail('Unsupported TOML key.')
  return parts.map(part => part[0] === '"' ? JSON.parse(part) : part[0] === "'" ? part.slice(1, -1) : part)
}
export function codexConfig(source, core, helper, profileOnly = false) {
  let table = [], owned = false
  const edits = []
  for (const row of statements(source)) {
    const header = row.text.match(/^\s*\[\[?([^\n]+?)\]\]?\s*(?:#[^\n]*)?(?:\r?\n)?$/)
    if (header) {
      table = keyParts(header[1]); owned = !profileOnly && table[0] === 'model_providers' && table[1] === 'sislexa'
    }
    const assignment = header || /^\s*#/.test(row.text) ? null : row.text.match(
      /^\s*((?:"(?:\\.|[^"\\])*"|'[^']*'|[A-Za-z0-9_-]+)(?:\s*\.\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[A-Za-z0-9_-]+))*)\s*=/)
    const keys = assignment ? [...table, ...keyParts(assignment[1])] : []
    if (owned || (keys.length === 1 && ['model_provider', 'profile'].includes(keys[0])) ||
        (!profileOnly && keys[0] === 'model_providers' && keys[1] === 'sislexa')) edits.push(row)
    else if (!profileOnly && keys.length === 1 && keys[0] === 'model_providers') fail('Expand the inline model_providers table before login.')
  }
  let body = source
  for (const edit of [...edits].reverse()) body = body.slice(0, edit.start) + body.slice(edit.end)
  const top = 'model_provider = "sislexa"\n'
  const block = profileOnly ? '' : '\n[model_providers.sislexa]\nname = "Sislexa"\nbase_url = ' + JSON.stringify(core + prefix + '/provider/openai') +
    '\nwire_api = "responses"\n[model_providers.sislexa.auth]\ncommand = ' + JSON.stringify(process.execPath) +
    '\nargs = [' + JSON.stringify(helper) + ']\n'
  return { text: top + body + block, body, top, block }
}
const claudeKeys = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']
function claudeConfig(source, core, helper) {
  const config = json(source)
  if (!object(config) || (config.env !== undefined && !object(config.env))) fail('Claude settings/env must be objects.')
  config.env = { ...config.env, ANTHROPIC_BASE_URL: core + prefix + '/provider/anthropic' }
  // Suppress inherited credentials with higher priority than apiKeyHelper, without copying secrets.
  for (const key of claudeKeys.slice(1)) config.env[key] = ''
  config.apiKeyHelper = quote(process.execPath) + ' ' + quote(helper)
  return JSON.stringify(config, null, 2) + '\n'
}
function restore(entry, current) {
  if (current === entry.after) return entry.before
  if (entry.kind === 'claude') {
    const now = json(current), before = json(entry.before), after = json(entry.after)
    if (!object(now) || !object(now.env)) fail('Claude settings changed; restore the managed keys before logout.')
    for (const key of claudeKeys) {
      if (now.env[key] !== after.env[key]) fail('Claude managed settings changed; restore them before logout.')
      if (Object.hasOwn(before.env || {}, key)) now.env[key] = before.env[key]
      else delete now.env[key]
    }
    if (now.apiKeyHelper !== after.apiKeyHelper) fail('Claude apiKeyHelper changed; restore it before logout.')
    if (Object.hasOwn(before, 'apiKeyHelper')) now.apiKeyHelper = before.apiKeyHelper
    else delete now.apiKeyHelper
    if (!Object.hasOwn(before, 'env') && !Object.keys(now.env).length) delete now.env
    return JSON.stringify(now, null, 2) + '\n'
  }
  if (entry.patch && current?.startsWith(entry.patch.top) && current.includes(entry.patch.block)) {
    const body = current.slice(entry.patch.top.length).replace(entry.patch.block, '')
    if (!body.startsWith(entry.patch.body)) fail('Codex settings changed; restore the saved managed version before logout.')
    return (entry.before || '') + body.slice(entry.patch.body.length)
  }
  fail('Managed Codex settings changed; restore the saved version before logout.')
}
function write(path, content) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  if (content === null) { if (existsSync(path)) unlinkSync(path); return }
  const temporary = path + '.tmp-' + randomUUID()
  try {
    writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' })
    chmodSync(temporary, 0o600)
    renameSync(temporary, path)
  } finally { if (existsSync(temporary)) unlinkSync(temporary) }
}
function transaction(changes) {
  const previous = changes.map(([path]) => [path, read(path)])
  try { for (const [path, content] of changes) write(path, content) }
  catch (error) {
    for (const [path, content] of previous.reverse()) write(path, content)
    throw error
  }
}
function paths(env) {
  const root = resolve(env.SISLEXA_HOME?.trim() || join(homedir(), '.sislexa'))
  return {
    root, token: join(root, 'config/core/model.token'), helper: join(root, 'config/core/model-token-helper.cjs'),
    state: join(root, 'state/model-login.json'), lock: join(root, 'state/model-login.lock'),
    claude: join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'),
    codex: join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'),
    profile: join(env.CODEX_HOME || join(homedir(), '.codex'), 'sislexa.config.toml')
  }
}
export async function run({ command = 'login', only, core, token, env = process.env, log = console.log } = {}) {
  const p = paths(env)
  const selected = only ? [only] : ['claude', 'codex']
  if (selected.some(name => !['claude', 'codex'].includes(name))) fail('--only must be claude or codex.')
  if (!['login', 'logout', 'status'].includes(command)) fail('Expected login, logout or status.')
  if (command === 'status') {
    const state = json(read(p.state))
    for (const name of selected) {
      const entries = (state.entries || []).filter(entry => entry.cli === name)
      const active = entries.length && entries.every(entry => {
        try { restore(entry, read(entry.path)); return true } catch { return false }
      })
      log(name + ': ' + (active ? 'Sislexa' : entries.length ? 'settings changed / overridden' : 'subscription / existing configuration (not managed)'))
    }
    if (state.core) {
      log('Core: ' + state.core)
      try {
        const token = (read(p.token) || '').trim()
        if (!token) fail('Core: model token file is missing or empty.')
        const activeNames = [...new Set((state.entries || []).map(entry => entry.cli))].filter(name => selected.includes(name))
        await health(state.core, token, activeNames); log('Core: available')
      } catch (e) { log(e.message) }
    } else log('Core: not configured')
    return
  }
  // Failed health checks leave even an initially absent home untouched.
  if (command === 'login') {
    core = coreUrl(core || env.SISLEXA_MODEL_API_URL || DEFAULT_CORE)
    token = token?.trim()
    if (!token || /[\s\x00-\x1f\x7f]/.test(token)) fail('Supply one model token via hidden prompt, stdin or --token-file.')
    const active = json(read(p.state)).entries || []
    await health(core, token, [...new Set([...selected, ...active.map(entry => entry.cli)])])
  }
  mkdirSync(dirname(p.lock), { recursive: true, mode: 0o700 })
  try { mkdirSync(p.lock, { mode: 0o700 }) } catch { fail('Another model:login operation is active; retry after it finishes.') }
  try {
    const state = json(read(p.state))
    state.entries ||= []
    if (command === 'logout') {
      const removed = state.entries.filter(entry => selected.includes(entry.cli))
      const changes = removed.map(entry => [entry.path, restore(entry, read(entry.path))])
      state.entries = state.entries.filter(entry => !selected.includes(entry.cli))
      if (!state.entries.length && read(p.token) !== null) {
        changes.push([join(p.root, 'state/model.token.' + randomUUID()), read(p.token)], [p.token, null])
      }
      changes.push([p.state, state.entries.length ? JSON.stringify(state, null, 2) + '\n' : null])
      transaction(changes)
      log('Restored previous CLI settings; subscription credentials were preserved.')
      return
    }
    const names = [...new Set([...selected, ...state.entries.map(entry => entry.cli)])]
    const entries = []
    function prepare(kind, cli, path, transform) {
      const previous = state.entries.find(entry => entry.path === path)
      const before = previous ? restore(previous, read(path)) : read(path)
      const result = transform(before || '')
      entries.push({ kind, cli, path, before, after: typeof result === 'string' ? result : result.text,
        ...(typeof result === 'object' ? { patch: result } : {}) })
    }
    if (names.includes('claude')) prepare('claude', 'claude', p.claude, source => claudeConfig(source, core, p.helper))
    if (names.includes('codex')) {
      prepare('codex', 'codex', p.codex, source => codexConfig(source, core, p.helper))
      prepare('profile', 'codex', p.profile, source => codexConfig(source, core, p.helper, true))
    }
    const helper = "try { process.stdout.write(require('node:fs').readFileSync(" + JSON.stringify(p.token) +
      ", 'utf8').trim()) } catch { process.stderr.write('Sislexa model token unavailable\\n'); process.exitCode = 1 }\n"
    transaction([
      ...entries.map(entry => [entry.path, entry.after]),
      [p.helper, helper], [p.token, token + '\n'],
      [p.state, JSON.stringify({ version: 1, core, entries }, null, 2) + '\n']
    ])
    log('Connected ' + names.join(', ') + ' to Sislexa: ' + core)
  } finally { rmdirSync(p.lock) }
}

async function ask(prompt, hidden = false) {
  if (!hidden) {
    const rl = createInterface({ input: process.stdin, output: process.stderr })
    try { return await rl.question(prompt) } finally { rl.close() }
  }
  process.stderr.write(prompt)
  const input = process.stdin, wasRaw = input.isRaw
  input.setRawMode(true); input.resume(); input.setEncoding('utf8')
  return new Promise((resolveAnswer, reject) => {
    let value = ''
    const cleanup = () => { input.off('data', onData); input.setRawMode(wasRaw); input.pause(); process.stderr.write('\n') }
    const onData = chunk => {
      for (const c of chunk) {
        if (c === '\x03' || c === '\x04') { cleanup(); reject(new Error('Cancelled.')); return }
        if (c === '\r' || c === '\n') { cleanup(); resolveAnswer(value); return }
        if (c === '\x7f' || c === '\b') value = value.slice(0, -1)
        else if (c >= ' ') value += c
      }
    }
    input.on('data', onData)
  })
}
export async function main(args = process.argv.slice(2)) {
  const options = { command: args[0] && !args[0].startsWith('-') ? args.shift() : 'login' }
  let file
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--help') { console.log('model-login.mjs [login|logout|status] [--only claude|codex] [--core URL] [--token-file PATH]\nToken: hidden prompt or stdin; never a command-line argument. Node 22+, current Claude Code and Codex required.'); return }
    if (!['--only', '--core', '--token-file'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('--'))
      fail('Invalid option. Token arguments are forbidden; use stdin or --token-file.')
    const key = args[i++]
    if (key === '--token-file') file = args[i]
    else options[key === '--only' ? 'only' : 'core'] = args[i]
  }
  if (options.command === 'login') {
    const suggested = process.env.SISLEXA_MODEL_API_URL || DEFAULT_CORE
    options.core ||= process.stdin.isTTY ? (await ask('Core address [' + suggested + ']: ')).trim() || suggested : suggested
    if (file) options.token = read(file)
    else if (process.stdin.isTTY) options.token = await ask('Model token (hidden): ', true)
    else { options.token = ''; for await (const chunk of process.stdin) options.token += chunk }
  }
  await run(options)
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    // OS/parser errors may include user file contents. Only our own messages are safe.
    console.error(error.code || error instanceof SyntaxError ? 'Cannot access or parse configuration; nothing was intentionally discarded.' : error.message)
    process.exitCode = 1
  })
}
