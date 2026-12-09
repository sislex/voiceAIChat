import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureCredentials } from './minimal.mjs'
import { ensureCertificate, knownCertificates, main, probeCore, writeClientEnv } from './thin.mjs'

const project = t => { const dir = mkdtempSync(join(tmpdir(), 'thin-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir }

test('the thin client asks for the address and SISLEXA_TOKEN and ignores model API state', async t => {
  const dir = project(t)
  mkdirSync(join(dir, '.public', 'dev'), { recursive: true })
  writeFileSync(join(dir, '.public', 'dev', '.env'), 'PUBLIC_CHAT_MODEL_API=true\nPUBLIC_RUNNER_TOKEN=saved\n')
  writeFileSync(join(dir, '.env'), 'SISLEXA_MODEL_API_TOKEN=model-only\n')
  const answers = ['https://core.example', '', 'thin-token'], secrets = [], lines = []
  await ensureCredentials([], 'dev', { modelApi: false, project: dir, environment: { SISLEXA_MODEL_API_TOKEN: 'x' }, interactive: true, log: line => lines.push(line),
    ask: async (question, opts = {}) => { secrets.push(Boolean(opts.secret)); return answers.shift() ?? '' } })
  // An empty answer does not fall back to the minimal stand's saved token: it is asked again.
  assert.deepEqual(secrets, [false, true, true])
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), 'SISLEXA_MODEL_API_TOKEN=model-only\nSISLEXA_CORE_URL=https://core.example\nSISLEXA_TOKEN=thin-token\n')
  assert.equal(lines.join('\n').includes('thin-token'), false)
})

test('a Core with a private certificate gets a known root, a named one, or a question', async t => {
  const dir = project(t)
  const workspace = join(dir, 'ws')
  const [known] = knownCertificates(workspace, { environment: {}, home: dir })
  const lines = []
  const base = { project: dir, workspace, environment: { SISLEXA_HOME: join(dir, 'home') }, log: line => lines.push(line) }
  // Publicly trusted, plain http, or silent: no certificate.
  assert.equal(await ensureCertificate('https://core.example', { ...base, probe: async () => 'ok', ask: async () => assert.fail('must not ask') }), '')
  assert.equal(await ensureCertificate('https://core.example', { ...base, probe: async () => 'unreachable', ask: async () => assert.fail('must not ask') }), '')
  // The workspace root certificate that verifies the Core is used without a question.
  const trusts = file => async (_core, ca) => ca === file ? 'ok' : 'untrusted'
  assert.equal(await ensureCertificate('https://core.example', { ...base, probe: trusts(known), exists: path => path === known, ask: async () => assert.fail('must not ask') }), known)
  // No console and nothing known: a clear instruction instead of a client that cannot connect.
  await assert.rejects(ensureCertificate('https://core.example', { ...base, interactive: false, probe: trusts('none'), exists: () => false }), /SISLEXA_CORE_CA/)
  // With a console the path is asked until one verifies, then remembered in .env.
  const mine = join(dir, 'root.crt')
  writeFileSync(mine, 'certificate')
  const answers = [join(dir, 'missing.crt'), `"${mine}"`]
  assert.equal(await ensureCertificate('https://core.example', { ...base, interactive: true, probe: trusts(mine), ask: async () => answers.shift() }), mine)
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), `SISLEXA_CORE_CA=${mine}\n`)
  assert.equal(await ensureCertificate('https://core.example', { ...base, probe: async () => assert.fail('a named certificate is not probed'), ask: async () => assert.fail('must not ask') }), mine)
  writeFileSync(join(dir, '.env'), `SISLEXA_CORE_CA=${join(dir, 'gone.crt')}\n`)
  await assert.rejects(ensureCertificate('https://core.example', base), /missing file/)
  await assert.rejects(ensureCertificate('https://core.example', { ...base, environment: {}, interactive: true, probe: trusts('none'), exists: () => false, ask: async () => '' , project: project(t) }), /root certificate is required/)
})

test('the Core probe tells an untrusted certificate from an unreachable host', async () => {
  const failing = code => () => { const req = new EventEmitter(); req.destroy = () => {}; queueMicrotask(() => req.emit('error', Object.assign(Error(code), { code }))); return req }
  assert.equal(await probeCore('http://core.example'), 'ok')
  assert.equal(await probeCore('https://core.example', undefined, failing('SELF_SIGNED_CERT_IN_CHAIN')), 'untrusted')
  assert.equal(await probeCore('https://core.example', undefined, failing('ECONNREFUSED')), 'unreachable')
  assert.equal(await probeCore('https://core.example', '/no/such/file.crt', failing('ECONNREFUSED')), 'untrusted')
  const answering = (_url, _options, onResponse) => { const req = new EventEmitter(); queueMicrotask(() => onResponse({ resume() {} })); return req }
  assert.equal(await probeCore('https://core.example', undefined, answering), 'ok')
})

test('the client reads a file of its own with only the address and the token', t => {
  const dir = project(t)
  const file = writeClientEnv(dir, { SISLEXA_CORE_URL: 'https://core.example', SISLEXA_TOKEN: 'token' })
  assert.equal(file, join(dir, '.public', 'thin', '.env'))
  assert.equal(readFileSync(file, 'utf8'), 'SISLEXA_CORE_URL=https://core.example\nSISLEXA_TOKEN=token\n')
})

test('an unknown mode prints the usage', async () => {
  assert.equal(await main(['nope']), 2)
})
