import { afterEach, expect, it, vi } from 'vitest'
import { describeCodexExit, THREAD_BUSY_MESSAGE } from '../llm/sinks.js'
import Fastify, { type FastifyInstance } from 'fastify'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { BillingStore, BillingError, buildBillingServer } from '@sislexa/billing'
import { signToken, verifyToken } from '@sislexa/identity/server/users/accounts'
import { CLAUDE_MODELS, type ClaudeModel, type LlmExecutionReceipt, type LlmRunBody } from '@voicechat/shared'
import { buildServer } from '../server.js'
import { loadConfig } from '../config.js'
import { VoiceChatDb } from '../db/database.js'
import { RemoteLlmClient } from '../llm/remoteClient.js'
import { modelTokenAuthority } from '../auth/modelTokens.js'
import { ToolTransitClient } from '../llm/toolTransitClient.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn() })
async function fixture(env: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'model-api-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const db = new VoiceChatDb(':memory:')
  cleanup.push(() => db.close())
  const ledger = new BillingStore(join(dir, 'billing.sqlite'))
  let token = signToken({ name: 'admin', role: 'admin' }, 'secret')
  const billing = buildBillingServer(ledger, {
    environmentId: 'test',
    async verifyUser(credential) {
      if (credential !== 'Bearer ' + token) throw new BillingError(401, 'unauthorized')
      const access = await db.identity.getAccountAccess('admin')
      return { userId: access!.userId!, tenantId: access!.tenant.id, role: 'admin', capabilities: ['chat.use'] }
    },
    async verifyDelegation() { throw new BillingError(403, 'delegation_denied') },
    async verifyComponent() { return { consumerId: 'core' } }
  })
  const billingUrl = await billing.listen({ port: 0, host: '127.0.0.1' })
  cleanup.push(async () => { await billing.close(); ledger.close() })
  const runner = Fastify({ forceCloseConnections: true })
  const bodies: LlmRunBody[] = [], receipts = new Map<string, LlmExecutionReceipt>()
  let release: (() => void) | undefined, hold: Promise<void> | undefined
  let stops = 0
  let busy = false
  let providerCapability: unknown = true
  let providerClosed = false
  const providerBodies: string[] = []
  const providerRaw: string[] = []
  const providerChunks = [
    'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-4-5","usage":{"input_tokens":100,"cache_read_input_tokens":20,"cache_creation_input_tokens":10,"output_tokens":0}}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":10}}\n\n'
  ]
  runner.register(async scope => {
  scope.removeAllContentTypeParsers()
  scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
  scope.post('/v1/provider/openai/responses', async (req, reply) => {
    providerRaw.push(String(req.body))
    expect(req.headers.authorization).toBe('Bearer runner-secret')
    if (String(req.body) === '{}') return reply.code(400).send({ error: { type: 'invalid_request_error' } })
    return { model: 'gpt-6-sol', usage: { input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 20 } } }
  })
  scope.post('/v1/provider/anthropic/v1/messages', async (req, reply) => {
    providerRaw.push(String(req.body))
    providerBodies.push(JSON.stringify(JSON.parse(String(req.body))))
    expect(req.headers.authorization).toBe('Bearer runner-secret')
    expect(req.headers['x-api-key']).toBeUndefined()
    reply.hijack()
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream' })
    reply.raw.on('close', () => { providerClosed = true })
    reply.raw.write(providerChunks[0])
    await hold
    if (!reply.raw.destroyed) reply.raw.end(providerChunks[1])
  })
  })
  let inputImages: string[] | undefined
  let onRun: ((body: LlmRunBody) => Promise<void>) | undefined
  runner.get('/v1/health', async () => ({ ok: true, accountingVersion: 1, capabilities: { systemPrompt: true, systemPromptReplace: true, providerProxy: providerCapability, inputImages }, application: { version: '0.3.8' },
    bins: { codex: { present: true, version: null }, claude: { present: true, version: null } }, login: {}, runs: 0 }))
  runner.get<{ Params: { id: string } }>('/v1/execution-receipts/:id', async (req, reply) =>
    receipts.get(req.params.id) ?? reply.code(404).send({ error: 'not_found' }))
  const finish = (body: LlmRunBody) => {
    receipts.set(body.runId!, { version: 1, runId: body.runId!, context: { ...body.accounting!, originModuleId: 'core' },
      kind: body.kind, model: body.model, state: 'finished', finalUsage: true, createdAt: Date.now(), updatedAt: Date.now(),
      baseline: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
      usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 } })
  }
  runner.delete<{ Params: { id: string } }>('/v1/run/:id', async req => {
    stops += 1
    const body = bodies.find(body => body.runId === req.params.id)
    if (body) finish(body)
    release?.()
    return { stopped: !!body }
  })
  runner.post<{ Body: LlmRunBody }>('/v1/run', async (req, reply) => {
    bodies.push(req.body)
    if (req.body.prompt === 'offline') return reply.type('application/x-ndjson').send(
      JSON.stringify({ t: 'err', s: 'Model endpoint is unreachable: fetch failed' }) + '\n' +
      JSON.stringify({ t: 'exit', code: 1 }) + '\n')
    if (req.body.prompt === 'legacy-size-check') return reply.code(400).send({
      error: 'bad_request', message: 'systemPrompt must be a string of at most 100000 characters', private: 'internal.example'
    })
    if (busy) return reply.code(409).send({ error: 'codex_thread_in_use' })
    await hold
    await onRun?.(req.body)
    finish(req.body)
    if (req.body.kind === 'claude') return reply.type('application/x-ndjson').send([
      { t: 'out', s: JSON.stringify({ type: 'result', subtype: 'success', result: 'Search summary', total_cost_usd: req.body.model === 'haiku' ? 0.001 : 0 }) },
      { t: 'exit', code: 0 }
    ].map(frame => JSON.stringify(frame)).join('\n') + '\n')
    return reply.type('application/x-ndjson').send([
      { t: 'out', s: JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Hello from production Core' } }) },
      { t: 'out', s: JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 10 } }) },
      { t: 'exit', code: 0 }
    ].map(frame => JSON.stringify(frame)).join('\n') + '\n')
  })
  const runnerUrl = await runner.listen({ port: 0, host: '127.0.0.1' })
  cleanup.push(() => runner.close())
  const app = await buildServer({
    db, sessionSecret: 'secret',
    config: loadConfig({ ...env, PORT: '0', VC_DATA_DIR: dir, VC_LLM_RUNNER_URL: runnerUrl, VC_LLM_RUNNER_TOKEN: 'runner-secret', VC_LLM_RUNNER_CODEX_URL: runnerUrl, VC_LLM_RUNNER_CLAUDE_URL: runnerUrl }),
    billingTransport: { url: billingUrl, environmentId: 'test', fetchImpl: fetch }
  })
  cleanup.push(async () => { app.server.closeAllConnections(); await app.close() })
  cleanup.push(() => release?.())
  const url = await app.listen({ port: 0, host: '127.0.0.1' })
  const headers = { authorization: 'Bearer ' + token }
  const payload = { kind: 'codex', model: 'gpt-6-sol', sessionId: null, prompt: 'hello' }
  // Materialize the legacy signed session exactly as an external Core does.
  const profile = await app.inject({ url: '/api/me/profile', headers })
  expect(profile.statusCode, profile.body).toBe(200)
  const created = await app.inject({ method: 'POST', url: '/api/session/api-tokens', headers, payload: { name: 'Second Core', ttlDays: 1, access: 'full' } })
  expect(created.statusCode, created.body).toBe(200)
  token = created.json().token
  headers.authorization = 'Bearer ' + token
  return { app, url, headers, token, payload, db, ledger, bodies, providerBodies, providerChunks, providerRaw,
    inputImages(value: string[]) { inputImages = value },
    noProvider() { providerCapability = false },
    providerCapability(value: unknown) { providerCapability = value },
    get providerClosed() { return providerClosed },
    get stops() { return stops },
    busy() { busy = true },
    onRun(fn: (body: LlmRunBody) => Promise<void>) { onRun = fn },
    hold() { hold = new Promise(resolve => { release = resolve }); return () => release?.() } }
}

it('binds Web to the space token and bills a separate search under the same account', async () => {
  // Only Gemma uses a separately billed search, but it is no longer in the shipped catalog.
  const model = 'gemma-4-31b-direct' as ClaudeModel
  CLAUDE_MODELS.push({ id: model, label: 'Test Gemma' })
  cleanup.push(() => CLAUDE_MODELS.pop())
  const f = await fixture({ VC_WEB_URL: 'https://web.invalid', VC_WEB_TURN_SECRET: 'test-secret' })
  let toolResult = ''
  f.onRun(async body => {
    if (!body.webMcpUrl) return
    const address = new URL(body.webMcpUrl)
    const result = await f.app.inject({ method: 'POST', url: address.pathname + address.search,
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'web_search', arguments: { query: 'weather' } } } })
    toolResult = result.body
  })
  const caller = new RemoteLlmClient({ kind: 'claude', baseUrl: f.url + '/api/model-runner', token: f.token })
  const result = await new Promise(resolve => caller.send({
    prompt: 'weather', model, sessionId: null, userId: 'victim',
    webConversationId: 'chat', webMcpUrl: 'http://caller.invalid/web', nativeWebSearch: true
  }, { onDelta() {}, onSession() {}, onDone: (_, meta) => resolve(meta?.costUsd), onError: error => resolve(error) }))
  expect(f.bodies[0]).toMatchObject({ userId: 'admin', toolOnly: true, nativeWebSearch: false, webMcpUrl: expect.stringContaining('/mcp/web?turn=') })
  expect(toolResult).toContain('Search summary')
  expect(f.bodies[1]).toMatchObject({ userId: 'admin', model: 'haiku', nativeWebSearch: true, toolOnly: true })
  expect(f.bodies[1].accounting?.operationId).not.toBe(f.bodies[0].accounting?.operationId)
  expect(result).toBe(0.001)
  await vi.waitFor(async () => {
    const usage = await f.app.inject({ url: '/api/me/usage', headers: f.headers })
    expect(usage.json().tokens[0].requests).toBe(2)
  })
})

const providerPath = '/api/model-runner/v1/provider/anthropic/v1/messages'
it('forwards only bounded visual inputs when the executor advertises support', async () => {
  const f = await fixture()
  f.inputImages(['codex'])
  const health = await f.app.inject({ url: '/api/model-runner/v1/health', headers: f.headers })
  expect(health.json().capabilities.inputImages).toEqual(['codex'])
  const sharp = (await import('sharp')).default
  const jpeg = await sharp({ create: { width: 10, height: 10, channels: 3, background: 'red' } }).jpeg().toBuffer()
  const response = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers,
    payload: { ...f.payload, attachments: [{ serverPath: '/private/file', runnerName: '../file.jpg', dataBase64: jpeg.toString('base64') }] } })
  expect(response.statusCode).toBe(200)
  expect(f.bodies[0]).toMatchObject({ textOnly: true, executionDisabled: true, attachments: [
    { serverPath: 'input-0.jpg', runnerName: 'input-0.jpg', dataBase64: jpeg.toString('base64') }
  ] })
  f.inputImages([])
  const denied = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers,
    payload: { ...f.payload, attachments: [{ dataBase64: jpeg.toString('base64') }] } })
  expect(denied.statusCode).toBe(400)
  expect(denied.json().error).toBe('input_images_unsupported')
})

it('streams provider bytes before completion and bills token usage including cache', async () => {
  const f = await fixture({ VC_MODEL_API_PROVIDER_PROXY: 'true' })
  const release = f.hold()
  const response = await fetch(f.url + providerPath, { method: 'POST',
    headers: { 'x-api-key': f.token, 'content-type': 'application/json' },
    body: '{ "model": "claude-sonnet-4-5", "stream": true }' })
  expect(response.status).toBe(200)
  const reader = response.body!.getReader()
  expect(Buffer.from((await reader.read()).value!).toString()).toBe(f.providerChunks[0])
  release()
  let rest = ''
  for (;;) { const part = await reader.read(); if (part.done) break; rest += Buffer.from(part.value).toString() }
  expect(rest).toBe(f.providerChunks[1])
  expect(f.providerRaw).toEqual(['{ "model": "claude-sonnet-4-5", "stream": true }'])
  await vi.waitFor(async () => {
    const usage = await f.app.inject({ url: '/api/me/usage', headers: f.headers })
    expect(usage.json().tokens).toEqual([expect.objectContaining({ sid: verifyToken(f.token, 'secret')!.sid,
      actualMicroUsd: 516, requests: 1 })])
  })
})
it('preserves ordinary OpenAI responses and does not charge provider errors without usage', async () => {
  const f = await fixture({ VC_MODEL_API_PROVIDER_PROXY: 'true' })
  const url = '/api/model-runner/v1/provider/openai/responses'
  const response = await f.app.inject({ method: 'POST', url, headers: f.headers, payload: { model: 'gpt-6-sol' } })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ model: 'gpt-6-sol', usage: { input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 20 } } })
  const error = await f.app.inject({ method: 'POST', url, headers: f.headers, payload: {} })
  expect(error.statusCode).toBe(400)
  expect(error.json()).toEqual({ error: { type: 'invalid_request_error' } })
  await vi.waitFor(async () => {
    const usage = await f.app.inject({ url: '/api/me/usage', headers: f.headers })
    expect(usage.json().tokens).toEqual([expect.objectContaining({ actualMicroUsd: 264, requests: 2 })])
  })
})
it('fails closed without flag, capability, authentication or balance', async () => {
  const off = await fixture()
  expect((await off.app.inject({ method: 'POST', url: providerPath, headers: off.headers, payload: {} })).statusCode).toBe(503)
  const f = await fixture({ VC_MODEL_API_PROVIDER_PROXY: 'true' })
  expect((await f.app.inject({ method: 'POST', url: providerPath, payload: {} })).statusCode).toBe(401)
  const account = await f.db.identity.getAccountAccess('admin')
  f.ledger.setPolicy('test', account!.tenant.id, { monthlyMicroUsd: 0, monthlyRequests: null, maxConcurrent: null }, 0)
  expect((await f.app.inject({ method: 'POST', url: providerPath, headers: f.headers, payload: {} })).statusCode).toBe(402)
  f.noProvider()
  const unavailable = await f.app.inject({ method: 'POST', url: providerPath, headers: f.headers, payload: {} })
  expect(unavailable.statusCode).toBe(503)
  expect(unavailable.json()).toEqual({ error: 'provider_proxy_unavailable' })
  expect(f.providerBodies).toHaveLength(0)
})
it('reads the runner capability as a provider list and advertises it in the public health', async () => {
  // Runner 0.3.13 names the providers that have a working login instead of answering `true`.
  const f = await fixture({ VC_MODEL_API_PROVIDER_PROXY: 'true' })
  f.providerCapability(['anthropic', 'openai'])
  const health = () => f.app.inject({ url: '/api/model-runner/v1/health', headers: f.headers })
  expect((await health()).json().capabilities.providerProxy).toEqual(['anthropic', 'openai'])
  f.providerCapability(['openai'])
  expect((await health()).json().capabilities.providerProxy).toEqual(['openai'])
  const refused = await f.app.inject({ method: 'POST', url: providerPath, headers: f.headers, payload: {} })
  expect(refused.statusCode).toBe(503)
  expect(refused.json()).toEqual({ error: 'provider_proxy_unavailable' })
  expect(f.providerBodies).toHaveLength(0)
  f.providerCapability([])
  expect((await health()).json().capabilities).not.toHaveProperty('providerProxy')
  f.providerCapability(true)
  expect((await health()).json().capabilities.providerProxy).toEqual(['anthropic', 'openai'])
  const off = await fixture()
  expect((await off.app.inject({ url: '/api/model-runner/v1/health', headers: off.headers })).json().capabilities).not.toHaveProperty('providerProxy')
})
it('aborts the upstream stream on disconnect and applies a separate token concurrency limit', async () => {
  const f = await fixture({ VC_MODEL_API_PROVIDER_PROXY: 'true', VC_MODEL_API_PROVIDER_CONCURRENCY: '1' })
  f.hold()
  const controller = new AbortController()
  const response = await fetch(f.url + providerPath, { method: 'POST', headers: { ...f.headers, 'content-type': 'application/json' },
    body: '{}', signal: controller.signal })
  expect(response.status).toBe(200)
  await response.body!.getReader().read()
  const denied = await f.app.inject({ method: 'POST', url: providerPath, headers: f.headers, payload: {} })
  expect(denied.statusCode).toBe(429)
  controller.abort()
  await vi.waitFor(() => expect(f.providerClosed).toBe(true))
})
it('accepts verified models provider authority and rejects other token scopes', async () => {
  const app = Fastify()
  cleanup.push(() => app.close())
  let access = 'models'
  const authority = modelTokenAuthority(async () => ({
    ok: true, access: access as 'models', sid: 'sid', tenantId: 'tenant',
    user: { name: 'owner', role: 'developer', account: { userId: 'owner', tenantId: 'tenant', tariffId: 'standard', tariffRevision: 1, capabilities: ['chat.use'] } }
  }), async () => undefined)
  authority.register(app)
  app.post(providerPath, async req => ({ sid: authority.token(req)?.sid }))
  expect((await app.inject({ method: 'POST', url: providerPath, headers: { 'x-api-key': 'models' } })).json()).toEqual({ sid: 'sid' })
  access = 'agent'
  expect((await app.inject({ method: 'POST', url: providerPath, headers: { authorization: 'Bearer agent' } })).statusCode).toBe(403)
})

it('rejects invalid system instructions before dispatch or billing', async () => {
  const f = await fixture()
  for (const invalid of [{ systemPrompt: 'Instructions' }, { textOnly: true }, { textOnly: true, systemPrompt: ' ' },
    { textOnly: true, systemPrompt: 'Instructions', webConversationId: 'chat' }]) {
    const res = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers,
      payload: { ...f.payload, kind: 'claude', model: 'haiku', systemPromptMode: 'replace', ...invalid } })
    expect(res.statusCode).toBe(400)
  }
  for (const systemPrompt of [null, 42, {}, 'x'.repeat(100_001)]) {
    const res = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run',
      headers: f.headers, payload: { ...f.payload, systemPrompt } })
    expect(res.statusCode).toBe(400)
  }
  expect(f.bodies).toHaveLength(0)
})

it('relays only the legacy runner size diagnostic after model API admission', async () => {
  const f = await fixture()
  const response = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers,
    payload: { ...f.payload, kind: 'claude', model: 'haiku', prompt: 'legacy-size-check', systemPrompt: 'Я'.repeat(100_001) } })
  expect(response.body).toContain('systemPrompt must be a string of at most 100000 characters')
  expect(response.body).not.toContain('internal.example')
})

it.each([true, false])('relays a 300 KiB Cyrillic Claude system prompt through a second Core (replace=%s)', async replace => {
  const systemPrompt = 'Я'.repeat(150 * 1024)
  const f = await fixture()
  const caller = new RemoteLlmClient({ kind: 'claude', baseUrl: f.url + '/api/model-runner', token: f.token })
  await new Promise<void>((resolve, reject) => caller.send({
    prompt: 'hello', model: 'haiku', sessionId: null, textOnly: true, systemPrompt, ...(replace ? { systemPromptMode: 'replace' as const } : {})
  }, { onDelta() {}, onSession() {}, onDone: () => resolve(), onError: reject }))
  expect(f.bodies[0]?.systemPrompt).toBe(systemPrompt)
  expect(f.bodies[0]?.systemPromptMode).toBe(replace ? 'replace' : undefined)
  expect(f.bodies[0]?.prompt).toBe('hello')
})

it.each(['claude', 'codex'] as const)('relays the request to keep the session only for Claude (%s)', async kind => {
  const f = await fixture()
  const caller = new RemoteLlmClient({ kind, baseUrl: f.url + '/api/model-runner', token: f.token })
  await new Promise<void>((resolve, reject) => caller.send({ prompt: 'next step', model: kind === 'claude' ? 'haiku' : 'gpt-6-luna', sessionId: null, textOnly: true, keepSession: true },
    { onDelta() {}, onSession() {}, onDone: () => resolve(), onError: reject }))
  expect(f.bodies[0]?.keepSession).toBe(kind === 'claude' ? true : undefined)
})

it('a second Core uses the first as its runner, with token profile and settled sid usage', async () => {
  const f = await fixture()
  const caller = new RemoteLlmClient({ kind: 'codex', baseUrl: f.url + '/api/model-runner', token: f.token })
  const result = await new Promise(resolve => caller.send({
    prompt: 'hello', systemPrompt: 'Use questions blocks', model: 'gpt-6-sol', sessionId: null, userId: 'victim',
    remote: { mcpUrl: 'http://caller.invalid/mcp', agentName: 'caller' }, kbMcpUrl: 'http://caller.invalid/kb', cwd: '/secret'
  }, { onDelta() {}, onSession() {}, onDone: text => resolve({ text }), onError: error => resolve({ error }) }))
  expect(result).toEqual({ text: 'Hello from production Core' })
  expect(f.bodies[0]).toMatchObject({ userId: 'admin', textOnly: true, executionDisabled: true })
  expect(f.bodies[0]).toMatchObject({ prompt: 'hello', systemPrompt: 'Use questions blocks' })
  expect(f.bodies[0]).not.toHaveProperty('remote')
  expect(f.bodies[0]).not.toHaveProperty('kbMcpUrl')
  expect(f.bodies[0]).not.toHaveProperty('cwd')
  await vi.waitFor(async () => {
    const usage = await f.app.inject({ url: '/api/me/usage', headers: f.headers })
    expect(usage.statusCode).toBe(200)
    expect(usage.json().tokens).toEqual([{ sid: verifyToken(f.token, 'secret')!.sid, tenantId: expect.any(String), requests: 1, actualMicroUsd: 300 }])
  })
  // A runner reached with a master token rejects application attribution; the token stays in Billing and the outbox.
  expect(f.bodies[0].accounting).toMatchObject({ userId: expect.any(String), tenantId: expect.any(String) })
  expect(f.bodies[0].accounting).not.toHaveProperty('application')
})

it('a second Core chats over WebSocket using only runner URL and token configuration', async () => {
  const upstream = await fixture()
  const dir = mkdtempSync(join(tmpdir(), 'second-core-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const db = new VoiceChatDb(':memory:')
  cleanup.push(() => db.close())
  const app = await buildServer({ db, sessionSecret: 'second-secret', config: loadConfig({
    PORT: '0', VC_DATA_DIR: dir, VC_LLM_RUNNER_CODEX_URL: upstream.url + '/api/model-runner',
    VC_LLM_RUNNER_CLAUDE_URL: upstream.url + '/api/model-runner', VC_LLM_RUNNER_TOKEN: upstream.token,
    VC_CHAT_MODEL_API: 'true', VC_CHAT_TEXT_ONLY: 'true', VC_CHAT_REQUIRE_BILLING: 'false'
  }), billingTransport: { url: 'http://local-billing.invalid', environmentId: 'stand',
    fetchImpl: async () => { throw Error('stand must not bill locally') } } })
  cleanup.push(async () => { app.server.closeAllConnections(); await app.close() })
  const token = signToken({ name: 'admin', role: 'admin' }, 'second-secret')
  const settings = await app.inject({ method: 'PUT', url: '/api/settings', headers: { authorization: 'Bearer ' + token },
    payload: { llmProvider: 'codex', codexModel: 'gpt-6-sol' } })
  expect(settings.statusCode, settings.body).toBe(200)
  const conversation = await db.chat.createConversation('admin', 'Remote Core')
  await db.chat.addMessage('admin', conversation.id, 'u1', 'hello', '10:00')
  const frames: Array<{ t: string; text?: string; message?: string }> = []
  const socket = await app.injectWS('/ws?token=' + token, {}, {
    onInit: ws => ws.on('message', data => frames.push(JSON.parse(String(data))))
  })
  try {
    socket.send(JSON.stringify({ t: 'claude.send', conversationId: conversation.id, segments: [{ speakerId: 1, text: 'hello' }] }))
    await vi.waitFor(() => expect(frames.filter(frame => frame.t === 'claude.error')).toEqual([]))
    await vi.waitFor(() => expect(frames).toContainEqual(expect.objectContaining({ t: 'claude.done', text: 'Hello from production Core' })), { timeout: 10_000 })
    await vi.waitFor(async () => {
      const usage = await upstream.app.inject({ url: '/api/me/usage', headers: upstream.headers })
      expect(usage.json().tokens).toEqual([{ sid: verifyToken(upstream.token, 'secret')!.sid,
        tenantId: expect.any(String), requests: 1, actualMicroUsd: 300 }])
    })
    expect(upstream.bodies[0]).toMatchObject({ textOnly: true, executionDisabled: true })
  } finally { socket.terminate() }
})

it('denies an exhausted budget before dispatch and keeps private runner routes closed', async () => {
  const f = await fixture(), access = await f.db.identity.getAccountAccess('admin')
  f.ledger.setPolicy('test', access!.tenant.id, { monthlyMicroUsd: 0, monthlyRequests: null, maxConcurrent: null }, 0)
  const denied = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers, payload: f.payload })
  expect(denied.statusCode, denied.body).toBe(402)
  expect(denied.json()).toEqual({ error: 'insufficient_balance' })
  expect(f.bodies).toHaveLength(0)
  for (const path of ['fs/read', 'admin/lifecycle', 'preview-grants', 'mcp/servers']) {
    expect((await f.app.inject({ url: '/api/model-runner/v1/' + path, headers: f.headers })).statusCode).toBe(404)
  }
})

it('limits concurrent token runs and settles actual usage after cancellation', async () => {
  const f = await fixture({ VC_MODEL_API_CONCURRENCY: '2' }), release = f.hold()
  const first = fetch(f.url + '/api/model-runner/v1/run', { method: 'POST', headers: { ...f.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ...f.payload, runId: 'first' }) })
  await vi.waitFor(() => expect(f.bodies).toHaveLength(1))
  const second = fetch(f.url + '/api/model-runner/v1/run', { method: 'POST', headers: { ...f.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ...f.payload, runId: 'second' }) })
  await vi.waitFor(() => expect(f.bodies).toHaveLength(2))
  const third = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers, payload: f.payload })
  expect(third.statusCode).toBe(429)
  expect((await f.app.inject({ method: 'DELETE', url: '/api/model-runner/v1/run/first', headers: f.headers })).statusCode).toBe(200)
  release()
  const [cancelled] = await Promise.all([(await first).text(), (await second).text()])
  expect(JSON.parse(cancelled.trim().split('\n').at(-1)!)).toEqual({ t: 'exit', code: null })
  await vi.waitFor(async () => {
    const access = await f.db.identity.getAccountAccess('admin')
    expect(f.ledger.balance('test', access!.tenant.id).spentMicroUsd).toBe(600)
  })
})

it('shares m5 failures with chat and a second Core without blocking Claude or GPT', async () => {
  const f = await fixture()
  const run = (model: string) => f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers,
    payload: { kind: 'claude', model, prompt: 'offline' } })
  expect((await run('qwen-4-35b-a3b-direct')).statusCode).toBe(200)
  const caller = new RemoteLlmClient({ kind: 'claude', baseUrl: f.url + '/api/model-runner', token: f.token })
  const chat = await f.app.inject({ url: '/api/chat/models', headers: f.headers })
  expect(chat.statusCode, chat.body).toBe(200)
  for (const models of [await caller.chatModels(), chat.json().models]) {
    expect(models.filter((m: { available?: boolean }) => m.available === false).map((m: { id: string }) => m.id).sort())
      .toEqual(['inkling-2-mini-direct', 'qwen-4-35b-a3b-direct'])
    expect(models).toContainEqual(expect.objectContaining({ id: 'gpt-6-sol' }))
    expect(models).toContainEqual(expect.objectContaining({ id: 'claude-sonnet-4-6' }))
  }
  expect((await run('inkling-2-mini-direct')).json()).toEqual({ error: 'model_unavailable' })
  expect(f.bodies).toHaveLength(1)
})

it('rate limits a token independently of concurrent runs and filters its model catalog', async () => {
  const f = await fixture({ VC_MODEL_API_REQUESTS_PER_MINUTE: '1' })
  const first = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers, payload: f.payload })
  expect(first.statusCode, first.body).toBe(200)
  expect(first.headers['x-run-id']).toEqual(expect.any(String))
  expect(JSON.parse(first.body.trim().split('\n').at(-1)!)).toEqual({ t: 'exit', code: 0 })
  const second = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers, payload: f.payload })
  expect(second.statusCode).toBe(429)
  expect(second.json()).toEqual({ error: 'rate_limit_exceeded' })
  const catalog = await f.app.inject({ url: '/api/model-runner/v1/models', headers: f.headers })
  expect(catalog.statusCode).toBe(200)
  expect(catalog.json().models).toContainEqual(expect.objectContaining({ kind: 'codex', id: 'gpt-6-sol' }))
  expect(JSON.stringify(catalog.json())).not.toContain('baseUrl')
  const health = await f.app.inject({ url: '/api/model-runner/v1/health', headers: f.headers })
  expect(health.json()).toMatchObject({ ok: true, bins: { codex: { present: true } }, runs: 0 })
})

it('answers the caller as soon as the run is dispatched, before the model writes', async () => {
  const f = await fixture()
  const release = f.hold()
  try {
    const response = await fetch(f.url + '/api/model-runner/v1/run', { method: 'POST', signal: AbortSignal.timeout(5_000),
      headers: { ...f.headers, 'content-type': 'application/json' }, body: JSON.stringify(f.payload) })
    expect(response.status).toBe(200)
    release()
    expect(await response.text()).toContain('Hello from production Core')
  } finally { release() }
})

it('lets the run finish after the calling Core disconnects, settles it and frees the token slot', async () => {
  const f = await fixture({ VC_MODEL_API_CONCURRENCY: '1' })
  const release = f.hold()
  const abort = new AbortController()
  const response = fetch(f.url + '/api/model-runner/v1/run', { method: 'POST', signal: abort.signal,
    headers: { ...f.headers, 'content-type': 'application/json' }, body: JSON.stringify(f.payload) }).catch(() => undefined)
  await vi.waitFor(() => expect(f.bodies).toHaveLength(1))
  abort.abort()
  await response
  // The executor is not stopped: a killed CLI reports no final usage and the hold could never settle.
  await vi.waitFor(async () => expect((await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers, payload: f.payload })).statusCode).toBe(429))
  expect(f.stops).toBe(0)
  release()
  await vi.waitFor(async () => {
    const access = await f.db.identity.getAccountAccess('admin')
    expect(f.ledger.balance('test', access!.tenant.id).spentMicroUsd).toBe(300)
  }, { timeout: 10_000 })
  const next = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers, payload: f.payload })
  expect(next.statusCode, next.body).toBe(200)
})

it('reports a stopped run as settling while it finishes in the background, then its actual cost', async () => {
  const f = await fixture()
  const release = f.hold()
  const abort = new AbortController()
  const response = fetch(f.url + '/api/model-runner/v1/run', { method: 'POST', signal: abort.signal,
    headers: { ...f.headers, 'content-type': 'application/json' }, body: JSON.stringify({ ...f.payload, runId: 'stopped-run' }) }).catch(() => undefined)
  await vi.waitFor(() => expect(f.bodies).toHaveLength(1))
  const client = new RemoteLlmClient({ kind: 'codex', baseUrl: f.url + '/api/model-runner', token: f.token })
  expect(await client.runOutcome('stopped-run')).toEqual({ state: 'running' })
  abort.abort()
  await response
  await vi.waitFor(async () => expect(await client.runOutcome('stopped-run')).toEqual({ state: 'settling' }))
  release()
  await vi.waitFor(async () => expect(await client.runOutcome('stopped-run')).toEqual({ state: 'done', costUsd: 0.0003 }), { timeout: 10_000 })
  expect(await client.runOutcome('unknown-run')).toBeUndefined()
  expect((await f.app.inject({ url: '/api/model-runner/v1/run/stopped-run' })).statusCode).not.toBe(200)
})

it('tells the caller that the previous run of the conversation is still finishing', async () => {
  const f = await fixture()
  f.busy()
  const response = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers, payload: f.payload })
  expect(response.statusCode, response.body).toBe(200)
  const frames = response.body.trim().split('\n').map(line => JSON.parse(line))
  expect(frames).toEqual([{ t: 'err', s: 'model_api_thread_busy' }, { t: 'exit', code: 1 }])
  expect(describeCodexExit(1, frames[0].s)).toBe(THREAD_BUSY_MESSAGE)
  expect(describeCodexExit(1, '')).toBe('Codex CLI завершился с кодом 1')
})

it('applies future Identity models metadata in the real Core global guard', async () => {
  const f = await fixture()
  const sid = verifyToken(f.token, 'secret')!.sid!
  const access = await f.db.identity.getAccountAccess('admin')
  const getSession = f.db.identity.getSession.bind(f.db.identity)
  vi.spyOn(f.db.identity, 'getSession').mockImplementation(async id => {
    const session = await getSession(id)
    return id === sid && session ? { ...session, access: 'models', tenantId: access!.tenant.id } as unknown as typeof session : session
  })
  for (const url of ['/api/conversations', '/api/session/api-tokens', '/api/me/usage']) {
    const response = await f.app.inject({ url, headers: f.headers })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({ error: 'token_scope_denied' })
  }
  const response = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers, payload: f.payload })
  expect(response.statusCode, response.body).toBe(200)
})

it('enforces verified models scope globally, including public routes and wrong tenant metadata', async () => {
  const app: FastifyInstance = Fastify()
  cleanup.push(async () => { app.server.closeAllConnections(); await app.close() })
  let access = 'models', tenantId = 'tenant'
  const authority = modelTokenAuthority(async () => ({ ok: true, access: access as 'models', sid: 'sid', tenantId,
    user: { name: 'owner', role: 'developer', account: { userId: 'subject', tenantId: 'tenant', tariffId: 'standard', tariffRevision: 1, capabilities: ['chat.use'] } } }),
    async () => undefined)
  authority.register(app)
  for (const url of ['/api/conversations', '/api/session/me', '/api/model-runner/v1/health']) app.get(url, async () => ({ ok: true }))
  for (const url of ['/api/conversations', '/api/session/me']) {
    const res = await app.inject({ url, headers: { authorization: 'Bearer models' } })
    expect(res.statusCode).toBe(403)
    expect(res.json()).toEqual({ error: 'token_scope_denied' })
  }
  expect((await app.inject({ url: '/api/model-runner/v1/health', headers: { authorization: 'Bearer models' } })).statusCode).toBe(200)
  tenantId = 'foreign'
  expect((await app.inject({ url: '/api/model-runner/v1/health', headers: { authorization: 'Bearer models' } })).statusCode).toBe(403)
  access = 'full'
  expect((await app.inject({ url: '/api/conversations', headers: { authorization: 'Bearer full' } })).statusCode).toBe(200)
})

/** A local MCP-like endpoint of the calling application: JSON on `/kb`, an event stream on `/remote`. */
async function applicationTools() {
  const tools = Fastify({ forceCloseConnections: true })
  const seen: { url: string; body: unknown; session?: string }[] = []
  tools.post('/kb', async (req, reply) => {
    seen.push({ url: req.url, body: req.body, session: req.headers['mcp-session-id'] as string | undefined })
    return reply.header('mcp-session-id', 's-1').send({ jsonrpc: '2.0', id: 1, result: { from: 'application' } })
  })
  tools.post('/remote', async (req, reply) => {
    seen.push({ url: req.url, body: req.body })
    reply.hijack()
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream' })
    reply.raw.write('data: one\n\n')
    await new Promise(resolve => setTimeout(resolve, 20))
    reply.raw.end('data: two\n\n')
  })
  const url = await tools.listen({ port: 0, host: '127.0.0.1' })
  cleanup.push(() => tools.close())
  return { url, seen }
}
/** The administrator grant every transit test starts from; tests of the refusal skip it. */
const grantTransit = (f: { db: VoiceChatDb; token: string }) => f.db.llm.setModelTokenToolTransit(verifyToken(f.token, 'secret')!.sid!, true, 'admin')
const transitPath = (address: string | undefined) => { const url = new URL(address!); return url.pathname + url.search }

it('relays the runner\'s tool calls back to the application that declared them', async () => {
  const f = await fixture({ VC_MODEL_API_TOOL_TRANSIT: 'true' })
  await grantTransit(f)
  const tools = await applicationTools()
  const health = await f.app.inject({ url: '/api/model-runner/v1/health', headers: f.headers })
  expect(health.json().capabilities).toMatchObject({ toolTransit: true })
  const transit = new ToolTransitClient({ baseUrl: f.url + '/api/model-runner', token: f.token, reconnectMs: 50 })
  transit.start()
  cleanup.push(() => transit.stop())
  await vi.waitFor(() => expect(transit.available()).toBe(true))
  const calls: Record<string, unknown> = {}
  f.onRun(async body => {
    const kb = await fetch(f.url + transitPath(body.kbMcpUrl), { method: 'POST',
      headers: { 'content-type': 'application/json', 'mcp-session-id': 'client-7', 'x-private': 'never-forwarded' }, body: JSON.stringify({ method: 'tools/call' }) })
    calls.kb = { status: kb.status, session: kb.headers.get('mcp-session-id'), body: await kb.json() }
    const remote = await fetch(f.url + transitPath(body.remote?.mcpUrl), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    calls.remote = { status: remote.status, type: remote.headers.get('content-type'), body: await remote.text() }
    // An address the application did not declare for this run resolves nowhere.
    const foreign = body.kbMcpUrl!.replace(/[^/]+$/, 'AAAAAAAAAAAAAAAAAAAAAAAA')
    calls.foreign = (await fetch(f.url + transitPath(foreign), { method: 'POST', body: '{}' })).status
  })
  const caller = new RemoteLlmClient({ kind: 'codex', baseUrl: f.url + '/api/model-runner', token: f.token, transit })
  const result = await new Promise(resolve => caller.send({
    prompt: 'hello', model: 'gpt-6-sol', sessionId: null, permissionMode: 'bypassPermissions', cwd: '/secret',
    attachments: [{ serverPath: '/tmp/a.txt', name: 'a.txt', contentBase64: 'YQ==' }] as never,
    kbMcpUrl: tools.url + '/kb?k=application-secret&turn=1', kbMode: 'manual',
    remote: { mcpUrl: tools.url + '/remote?agent=a&k=application-secret&make=1', agentName: 'Stand machine' }
  }, { onDelta() {}, onSession() {}, onDone: text => resolve({ text }), onError: error => resolve({ error }) }))
  expect(result).toEqual({ text: 'Hello from production Core' })
  const body = f.bodies[0]!
  // The provider adds nothing of its own and gives the runner no built-in tool.
  expect(body).toMatchObject({ toolOnly: true, kbMode: 'manual', permissionMode: 'bypassPermissions', remote: { agentName: 'Stand machine' } })
  expect(body).not.toHaveProperty('textOnly')
  expect(body).not.toHaveProperty('attachments')
  expect(body).not.toHaveProperty('cwd')
  expect(body).not.toHaveProperty('transit')
  expect(body.kbMcpUrl).toMatch(/\/mcp\/transit\/[\w-]{16,}\/[\w-]{8,}$/)
  expect(body.remote!.mcpUrl).toMatch(/\/mcp\/transit\/[\w-]{16,}\/[\w-]{8,}\?make=1$/)
  expect(JSON.stringify(body)).not.toContain('application-secret')
  expect(calls.kb).toEqual({ status: 200, session: 's-1', body: { jsonrpc: '2.0', id: 1, result: { from: 'application' } } })
  expect(calls.remote).toEqual({ status: 200, type: 'text/event-stream', body: 'data: one\n\ndata: two\n\n' })
  expect(calls.foreign).toBe(404)
  expect(tools.seen).toEqual([
    { url: '/kb?k=application-secret&turn=1', body: { method: 'tools/call' }, session: 'client-7' },
    { url: '/remote?agent=a&k=application-secret&make=1', body: {} }
  ])
  // The addresses live exactly as long as the run.
  await vi.waitFor(async () => expect((await fetch(f.url + transitPath(body.kbMcpUrl), { method: 'POST', body: '{}' })).status).toBe(404))
})

it('refuses declared tools without a live transit and stays text-only when the flag is off', async () => {
  const off = await fixture()
  expect((await off.app.inject({ url: '/api/model-runner/v1/health', headers: off.headers })).json().capabilities).not.toHaveProperty('toolTransit')
  const declared = { ...off.payload, transit: { id: 'missing' }, kbMcpUrl: 'transit:AAAAAAAAAAAAAAAAAAAAAAAA' }
  const refused = await off.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: off.headers, payload: declared })
  expect(refused.statusCode).toBe(409)
  expect(refused.json()).toEqual({ error: 'tool_transit_unavailable' })
  // An older stand that knows nothing about the transit keeps its text-only runs.
  const transit = new ToolTransitClient({ baseUrl: off.url + '/api/model-runner', token: off.token, reconnectMs: 10_000 })
  transit.start()
  cleanup.push(() => transit.stop())
  await new Promise(resolve => setTimeout(resolve, 150))
  expect(transit.available()).toBe(false)
  const caller = new RemoteLlmClient({ kind: 'codex', baseUrl: off.url + '/api/model-runner', token: off.token, transit })
  const result = await new Promise(resolve => caller.send({ prompt: 'hello', model: 'gpt-6-sol', sessionId: null, kbMcpUrl: 'http://127.0.0.1:9/kb' },
    { onDelta() {}, onSession() {}, onDone: text => resolve({ text }), onError: error => resolve({ error }) }))
  expect(result).toEqual({ text: 'Hello from production Core' })
  expect(off.bodies[0]).toMatchObject({ textOnly: true, executionDisabled: true })
  expect(off.bodies[0]).not.toHaveProperty('kbMcpUrl')

  const on = await fixture({ VC_MODEL_API_TOOL_TRANSIT: 'true' })
  await grantTransit(on)
  // A real address instead of a placeholder is never accepted: the provider calls nothing a caller names.
  const direct = await on.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: on.headers,
    payload: { ...on.payload, transit: { id: 'x' }, kbMcpUrl: 'http://169.254.169.254/latest' } })
  expect(direct.statusCode).toBe(400)
  const unknown = await on.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: on.headers, payload: declared })
  expect(unknown.statusCode).toBe(409)
  expect(on.bodies).toHaveLength(0)
})

it('keeps the transit closed for a model token without the administrator grant', async () => {
  const f = await fixture({ VC_MODEL_API_TOOL_TRANSIT: 'true' })
  // Not announced, so an application stays text-only without an error for its user.
  expect((await f.app.inject({ url: '/api/model-runner/v1/health', headers: f.headers })).json().capabilities).not.toHaveProperty('toolTransit')
  const transit = new ToolTransitClient({ baseUrl: f.url + '/api/model-runner', token: f.token, reconnectMs: 50 })
  transit.start()
  cleanup.push(() => transit.stop())
  await new Promise(resolve => setTimeout(resolve, 200))
  expect(transit.available()).toBe(false)
  const declared = { ...f.payload, transit: { id: 'x' }, kbMcpUrl: 'transit:AAAAAAAAAAAAAAAAAAAAAAAA' }
  const refused = await f.app.inject({ method: 'POST', url: '/api/model-runner/v1/run', headers: f.headers, payload: declared })
  expect(refused.statusCode).toBe(403)
  expect(refused.json()).toEqual({ error: 'tool_transit_denied' })
  expect(f.bodies).toHaveLength(0)
  const caller = new RemoteLlmClient({ kind: 'codex', baseUrl: f.url + '/api/model-runner', token: f.token, transit })
  const result = await new Promise(resolve => caller.send({ prompt: 'hello', model: 'gpt-6-sol', sessionId: null, kbMcpUrl: 'http://127.0.0.1:9/kb' },
    { onDelta() {}, onSession() {}, onDone: text => resolve({ text }), onError: error => resolve({ error }) }))
  expect(result).toEqual({ text: 'Hello from production Core' })
  expect(f.bodies[0]).toMatchObject({ textOnly: true })

  // The grant is explicit and revocable; only an administrator session may change it.
  const sid = verifyToken(f.token, 'secret')!.sid!
  expect((await f.app.inject({ method: 'PUT', url: `/api/admin/model-tokens/${sid}/tool-transit`, headers: f.headers, payload: { enabled: 'yes' } })).statusCode).toBe(400)
  const granted = await f.app.inject({ method: 'PUT', url: `/api/admin/model-tokens/${sid}/tool-transit`, headers: f.headers, payload: { enabled: true } })
  expect(granted.json()).toEqual({ sid, enabled: true })
  expect((await f.app.inject({ url: `/api/admin/model-tokens/${sid}/tool-transit`, headers: f.headers })).json()).toEqual({ sid, enabled: true })
  expect(await f.db.llm.modelTokenToolTransit(sid)).toBe(true)
  await vi.waitFor(() => expect(transit.available()).toBe(true))
  expect((await f.app.inject({ url: '/api/model-runner/v1/health', headers: f.headers })).json().capabilities).toMatchObject({ toolTransit: true })
  await f.db.llm.setModelTokenToolTransit(sid, false, 'admin')
  expect(await f.db.llm.modelTokenToolTransit(sid)).toBe(false)
})

it('fails a relayed call when the application disconnects instead of hanging the run', async () => {
  const f = await fixture({ VC_MODEL_API_TOOL_TRANSIT: 'true' })
  await grantTransit(f)
  const tools = await applicationTools()
  const transit = new ToolTransitClient({ baseUrl: f.url + '/api/model-runner', token: f.token, reconnectMs: 10_000 })
  transit.start()
  cleanup.push(() => transit.stop())
  await vi.waitFor(() => expect(transit.available()).toBe(true))
  let status = 0
  f.onRun(async body => {
    transit.stop()
    await new Promise(resolve => setTimeout(resolve, 50))
    status = (await fetch(f.url + transitPath(body.kbMcpUrl), { method: 'POST', body: '{}' })).status
  })
  const caller = new RemoteLlmClient({ kind: 'codex', baseUrl: f.url + '/api/model-runner', token: f.token, transit })
  const result = await new Promise(resolve => caller.send({ prompt: 'hello', model: 'gpt-6-sol', sessionId: null, kbMcpUrl: tools.url + '/kb?k=s' },
    { onDelta() {}, onSession() {}, onDone: text => resolve({ text }), onError: error => resolve({ error }) }))
  expect(result).toEqual({ text: 'Hello from production Core' })
  expect(status).toBe(502)
  expect(tools.seen).toHaveLength(0)
})
