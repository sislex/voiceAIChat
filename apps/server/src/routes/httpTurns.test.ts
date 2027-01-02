import { readFile } from 'node:fs/promises'
import { buildServer } from '../server.js'
import { loadConfig } from '../config.js'
import { unlink } from 'node:fs/promises'
import { get as httpGet } from 'node:http'
import { beforeEach, expect, it, vi } from 'vitest'
import { REST, type LlmClient } from '@voicechat/shared'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { TurnProgress } from '../turns.js'
import { setupRestHarness } from './restHarness.js'

const dns = vi.hoisted(() => ({ caddy: '192.0.2.2' }))
vi.mock('node:dns/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:dns/promises')>()
  return { ...original, lookup: async (name: string, options: object) => {
    if (name === 'caddy') return [{ address: dns.caddy, family: 4 }]
    if (name === 'edge') return [{ address: '192.0.2.4', family: 4 }]
    if (name === 'missing') throw Error('ENOTFOUND')
    return original.lookup(name, options)
  } }
})

const send = vi.fn<LlmClient['send']>(() => ({ cancel() {} }))
const h = setupRestHarness({ now: Date.now, claude: { send }, codex: { send }, env: { VC_ROLES_MODE: '1', VC_CHAT_HTTPS_PROXY: '127.0.0.1, 192.0.2.5, missing, caddy, edge' } })
let token: string
let id: string

async function issue(access: 'full' | 'read' | 'models') {
  const tenantId = (await h.db.identity.getAccountAccess(h.U))?.tenant.id
  const result = await h.inj({ method: 'POST', url: REST.sessionApiTokens,
    payload: { name: access, ttlDays: 1, access, ...(access === 'models' ? { tenantId } : {}) } })
  expect(result.statusCode, result.body).toBe(200)
  return result.json().token as string
}

beforeEach(async () => {
  send.mockClear()
  token = await issue('full')
  id = (await h.db.chat.createConversation(h.U)).id
  await h.db.chat.setConversationExecTarget(h.U, id, 'none', undefined, undefined, 'claude', 'haiku')
})

function post(key: string, payload: Record<string, unknown> = { text: 'Hello' }, bearer = token,
  proto = 'https', remoteAddress = '127.0.0.1') {
  return h.app.inject({ method: 'POST', url: REST.conversationTurns(id), remoteAddress,
    headers: { authorization: 'Bearer ' + bearer, 'idempotency-key': key, 'x-forwarded-proto': proto }, payload })
}

it('trusts current proxy peers only, even when clients forge forwarding headers', async () => {
  const request = (peer: string, proto = 'https') => post('dns', { text: 'Hi', queueOnly: true }, token, proto, peer)
  for (const peer of ['192.0.2.2', '192.0.2.4', '::ffff:192.0.2.5'])
    expect((await request(peer)).statusCode).toBe(202)
  dns.caddy = '192.0.2.3'
  expect((await request('192.0.2.2')).statusCode).toBe(403)
  expect((await request('192.0.2.3')).statusCode).toBe(202)
  expect((await request('192.0.2.3', 'https,http')).statusCode).toBe(403)
  const direct = await h.app.inject({ method: 'POST', url: REST.conversationTurns(id), remoteAddress: '192.0.2.9',
    headers: { authorization: 'Bearer ' + token, 'x-forwarded-proto': 'https', 'x-forwarded-for': dns.caddy },
    payload: { text: 'Hi' } })
  expect(direct.statusCode).toBe(403)
})

it('configures Caddy for Core in both deployments', async () => {
  for (const file of ['docker-compose.yml', 'deploy/public/docker-compose.yml']) {
    const compose = await readFile(new URL('../../../../' + file, import.meta.url), 'utf8')
    expect(compose).toContain('VC_CHAT_HTTPS_PROXY: ${VC_CHAT_HTTPS_PROXY-caddy}')
  }
})

it('persists an exception in start across concurrent retries without disclosing details', async () => {
  const admission = vi.spyOn(h.db.chat, 'hasQueuedTurnOrAnswer').mockRejectedValueOnce(Error('private detail'))
  const results = await Promise.all([post('failed'), post('failed')])
  expect(results.map(r => r.statusCode)).toEqual([500, 500])
  expect(results[0]!.json()).toMatchObject({ error: 'turn_start_failed', messageId: expect.any(String), turnId: expect.any(String) })
  expect(results[0]!.body).not.toContain('private detail')
  expect(results[1]!.json()).toEqual(results[0]!.json())
  expect((await post('failed')).json()).toEqual(results[0]!.json())
  expect((await post('failed', { text: 'changed' })).statusCode).toBe(409)
  expect(admission).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})

it('does not dispatch if the admission write fails', async () => {
  await h.db.chat.setConversationProcessing(h.U, id, 'dispatcher')
  vi.spyOn(h.db.chat, 'finishHttpAdmission').mockRejectedValueOnce(Error('write failed'))
  const [first, retry] = await Promise.all([post('write'), post('write')])
  expect(first.statusCode).toBe(500)
  expect(first.json().error).toBe('turn_start_failed')
  expect(retry.json()).toEqual(first.json())
  expect(send).not.toHaveBeenCalled()
})

it('keeps the original IDs and fails closed on restart after reservation', async () => {
  const reserve = h.db.chat.reserveHttpTurn.bind(h.db.chat)
  const crash = vi.spyOn(h.db.chat, 'reserveHttpTurn').mockImplementationOnce(async (...args) => {
    await reserve(...args)
    throw Error('interrupted after commit')
  })
  expect((await post('crash')).statusCode).toBe(500)
  const receipt = crash.mock.calls[0]![1]
  crash.mockRestore()
  const restarted = await buildServer({
    db: h.db, config: loadConfig({ PORT: '0', VC_DATA_DIR: h.dataDir, VC_ROLES_MODE: '1', VC_CHAT_HTTPS_PROXY: '127.0.0.1' }),
    sessionSecret: h.SECRET, claude: { send }, codex: { send }
  })
  try {
    const retry = (text = 'Hello') => restarted.inject({ method: 'POST', url: REST.conversationTurns(id),
      headers: { authorization: 'Bearer ' + token, 'idempotency-key': 'crash', 'x-forwarded-proto': 'https' },
      payload: { text } })
    for (const result of await Promise.all([retry(), retry()])) {
      expect(result.statusCode, result.body).toBe(500)
      expect(result.json()).toMatchObject({ ...receipt, error: 'turn_start_unconfirmed' })
    }
    expect((await retry('other')).statusCode).toBe(409)
    expect(await h.db.chat.listMessages(h.U, id)).toHaveLength(1)
    expect(send).not.toHaveBeenCalled()
  } finally {
    await restarted.close()
  }
})

it('shares a single delivery across simultaneous requests and completed replays', async () => {
  await h.db.chat.setConversationAssistantMode(h.U, id, 'chat')
  await h.db.chat.setConversationProcessing(h.U, id, 'normal')
  const [a, b] = await Promise.all([post('one'), post('one')])
  expect(a.statusCode, a.body).toBe(202)
  expect(b.json()).toEqual(a.json())
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(send.mock.calls[0]![0].model).toContain('haiku')
  expect(send.mock.calls[0]![0].prompt).toContain('Hello')
  await send.mock.calls[0]![1].onDone('Answer')
  const messages = await h.db.chat.listMessages(h.U, id)
  expect(messages).toHaveLength(2)
  expect(messages[0]?.id).toBe(a.json().messageId)
  expect(messages[1]?.meta?.turnId).toBe(a.json().turnId)
  expect((await post('one')).json()).toEqual(a.json())
  expect((await post('one', { text: 'Hello', execTarget: 'none' })).statusCode).toBe(409)
  expect(send).toHaveBeenCalledTimes(1)
})

it('rejects concurrent conflicting bodies and queues a different key only once', async () => {
  const results = await Promise.all([post('key'), post('key', { text: 'Different' })])
  expect(results.map(r => r.statusCode).sort()).toEqual([202, 409])
  const queued = await post('next')
  expect(queued.statusCode, queued.body).toBe(202)
  expect((await post('next')).json()).toEqual(queued.json())
  expect(await h.db.chat.listQueuedTurns(h.U, id)).toHaveLength(1)
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  await send.mock.calls[0]![1].onDone('First')
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  await send.mock.calls[1]![1].onDone('Second')
  expect((await h.db.chat.listMessages(h.U, id)).at(-1)?.meta?.turnId).toBe(queued.json().turnId)
})

it('reports missing model and offline workspace machine through the common admission path', async () => {
  await h.db.chat.setConversationProcessing(h.U, id, 'dispatcher')
  await h.db.chat.setConversationExecTarget(h.U, id, 'none', undefined, undefined, 'claude', 'default')
  const missing = await post('missing')
  expect(missing.json()).toMatchObject({ error: 'model_required' })
  expect(missing.statusCode).toBe(422)
  const machine = await h.db.machines.createAgent(h.U, 'Offline')
  await h.db.chat.setConversationAssistantMode(h.U, id, 'workspace')
  await h.db.chat.setConversationExecTarget(h.U, id, machine.id, undefined, undefined, 'claude', 'haiku')
  const offline = await post('offline')
  expect(offline.json()).toMatchObject({ error: 'machine_offline' })
  expect((await post('offline')).json()).toEqual(offline.json())
  expect(send).not.toHaveBeenCalled()
  await h.db.chat.setConversationProcessing(h.U, id, 'normal')
  const chat = await post('disabled', { text: 'Hello', execTarget: 'none' })
  expect(chat.statusCode, chat.body).toBe(202)
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  await send.mock.calls[0]![1].onDone('OK')
})

it.each(['dispatcher', 'worker'])('acknowledges and stops a held %s without duplicate execution', async stage => {
  await h.db.chat.setConversationAssistantMode(h.U, id, 'chat')
  await h.db.chat.setConversationProcessing(h.U, id, 'dispatcher')
  const stopDispatcher = vi.fn()
  const stopWorker = vi.fn()
  send.mockImplementationOnce(() => ({ cancel: stopDispatcher }))
  const started = Date.now()
  const [first, retry] = await Promise.all([post('held'), post('held')])
  expect(Date.now() - started).toBeLessThanOrEqual(2000)
  expect(first.statusCode, first.body).toBe(202)
  expect(retry.statusCode).toBe(202)
  expect(retry.json()).toEqual(first.json())
  const { turnId } = first.json()
  expect((await get(turnId)).json()).toMatchObject({ status: 'running', stage: 'dispatcher' })
  expect((await post('held', { text: 'different' })).statusCode).toBe(409)
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  if (stage === 'worker') {
    send.mockImplementationOnce(() => ({ cancel: stopWorker }))
    await send.mock.calls[0]![1].onDone(JSON.stringify({ path: 'worker', history: 'none', data: [], reason: 'write' }))
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect((await get(turnId)).json()).toMatchObject({ status: 'running', stage: 'model' })
  }
  const stopped = await action(turnId)
  expect(stopped.statusCode, stopped.body).toBe(200)
  expect(stopped.json()).toMatchObject({ turnId, status: 'cancelled' })
  expect(stage === 'worker' ? stopWorker : stopDispatcher).toHaveBeenCalledOnce()
  expect((await get(turnId)).json().status).toBe('cancelled')
  expect((await post('held')).json()).toEqual(first.json())
  expect(send).toHaveBeenCalledTimes(stage === 'worker' ? 2 : 1)
})

it('keeps the accepted receipt when execution fails later', async () => {
  const { turnId, handlers } = await startTurn()
  await handlers.onError('invalid request')
  await vi.waitFor(async () => expect((await get(turnId)).json().status).toBe('error'))
  const retry = await post('start')
  expect(retry.statusCode).toBe(202)
  expect(retry.json().turnId).toBe(turnId)
  expect(send).toHaveBeenCalledOnce()
})

it('reports an interrupted accepted turn after restart without dispatching it twice', async () => {
  const { turnId } = await startTurn()
  const receipt = (await post('start')).json()
  const restarted = await buildServer({
    db: h.db, config: loadConfig({ PORT: '0', VC_DATA_DIR: h.dataDir, VC_ROLES_MODE: '1', VC_CHAT_HTTPS_PROXY: '127.0.0.1' }),
    sessionSecret: h.SECRET, claude: { send }, codex: { send }
  })
  try {
    const headers = { authorization: 'Bearer ' + token, 'idempotency-key': 'start', 'x-forwarded-proto': 'https' }
    const state = await restarted.inject({ method: 'GET', url: REST.conversationTurn(id, turnId), headers })
    expect(state.json()).toMatchObject({ turnId, status: 'error' })
    const replay = await restarted.inject({ method: 'POST', url: REST.conversationTurns(id), headers, payload: { text: 'Hello' } })
    expect(replay.statusCode).toBe(202)
    expect(replay.json()).toEqual(receipt)
    expect(send).toHaveBeenCalledOnce()
  } finally {
    await action(turnId)
    await restarted.close()
  }
})

it('uses dispatcher processing and respects chat mode with an offline workspace target', async () => {
  const agent = await h.db.machines.createAgent(h.U, 'Offline')
  await h.db.chat.setConversationExecTarget(h.U, id, agent.id, undefined, undefined, 'claude', 'haiku')
  await h.db.chat.setConversationAssistantMode(h.U, id, 'chat')
  await h.db.chat.setConversationProcessing(h.U, id, 'dispatcher')
  send.mockImplementationOnce((_request, handlers) => {
    void handlers.onDone(JSON.stringify({ path: 'answer', history: 'none', data: [], reason: 'math', answer: '4' }))
    return { cancel() {} }
  })
  const response = await post('simple', { text: 'What is two plus two?' })
  expect(response.statusCode, response.body).toBe(202)
  await vi.waitFor(async () => {
    const answer = (await h.db.chat.listMessages(h.U, id)).at(-1)
    expect(answer).toMatchObject({ text: '4', meta: { turnId: response.json().turnId, answeredBy: { role: 'dispatcher' } } })
  })
  expect(send).toHaveBeenCalledTimes(1)
})

it('enforces TLS, token scopes, ownership and input checks before writing', async () => {
  const read = await issue('read')
  const models = await issue('models')
  for (const [bearer, code] of [[read, 200], [models, 403]] as const) {
    expect((await post('a', undefined, bearer)).statusCode).toBe(403)
    expect((await h.app.inject({ method: 'GET', url: '/api/conversations/' + id,
      headers: { authorization: 'Bearer ' + bearer, 'x-forwarded-proto': 'https' } })).statusCode).toBe(code)
  }
  expect((await post('a', undefined, token, 'http')).statusCode).toBe(403)
  expect((await post('a', undefined, token, 'https', '192.0.2.1')).statusCode).toBe(403)
  expect((await post('')).statusCode).toBe(400)
  expect((await post('a', { text: 'Hello', fromQueue: true })).statusCode).toBe(400)
  expect((await post('a', { text: 'Hello', attachments: ['unknown'] })).statusCode).toBe(404)
  expect(await h.db.chat.listMessages(h.U, id)).toEqual([])
  id = (await h.db.chat.createConversation('other')).id
  expect((await post('a')).statusCode).toBe(404)
  expect(send).not.toHaveBeenCalled()
})

function upload(conversationId: string | undefined, bearer = token, proto = 'https', remoteAddress = '127.0.0.1') {
  return h.app.inject({ method: 'POST', url: REST.uploads, remoteAddress,
    headers: { authorization: 'Bearer ' + bearer, 'x-forwarded-proto': proto },
    payload: { conversationId, name: 'note.txt', mimeType: 'text/plain',
      dataBase64: Buffer.from('HTTP attachment contents').toString('base64') } })
}

async function projectWithSharedMachine() {
  const owner = 'machine-owner'
  const project = await h.db.projects.createProject(owner, { name: 'Shared project' })
  await h.db.projects.addStudioDemoMember(owner, project.id, h.U)
  const machine = await h.db.machines.createAgent(owner, 'Shared')
  await h.db.machines.setMachineSharedWithProject(owner, project.id, machine.id, true, 'read')
  id = (await h.db.chat.createConversation(h.U, 'Project chat', null, project.id)).id
  await h.db.chat.setConversationExecTarget(h.U, id, null, undefined, undefined, 'claude', 'haiku')
  vi.spyOn(h.agentRegistry, 'isOnline').mockImplementation(agentId => agentId === machine.id)
  return machine
}

it('rejects an explicit non-owned upload target even in a shared project', async () => {
  const machine = await projectWithSharedMachine()
  const write = vi.spyOn(h.agentRegistry, 'fsWrite')
  const response = await h.inj({ method: 'POST', url: REST.uploads,
    payload: { conversationId: id, agentId: machine.id, name: 'note.txt', dataBase64: 'YWJj' } })
  expect(response.statusCode).toBe(404)
  expect(response.json()).toEqual({ error: 'machine not found' })
  expect(write).not.toHaveBeenCalled()
  expect(await h.db.machines.canUseAgent(h.U, machine.id)).toBe(false)
})

it.each(['personal', 'project'])('delivers a server upload in a %s chat and records its metadata exactly once', async kind => {
  const machine = kind === 'project' ? await projectWithSharedMachine() : null
  const write = vi.spyOn(h.agentRegistry, 'fsWrite')
  if (machine) {
    expect(await h.db.machines.listAgents(h.U)).toEqual([])
    expect(await h.db.chat.resolveConversationMachine(h.U, id)).toMatchObject({ agentId: machine.id, source: 'fallback' })
  }
  await h.db.chat.setConversationAssistantMode(h.U, id, 'chat')
  await h.db.chat.setConversationProcessing(h.U, id, 'normal')
  const response = await upload(id)
  expect(response.statusCode, response.body).toBe(200)
  const file = response.json()
  expect(file.agentId).toBeUndefined()
  expect(await readFile(file.path, 'utf8')).toBe('HTTP attachment contents')
  expect(write).not.toHaveBeenCalled()
  if (machine) expect(await h.db.machines.canUseAgent(h.U, machine.id)).toBe(false)
  const body = { text: 'Read this', attachments: [file.id] }
  const accepted = await post('file', body)
  expect(accepted.statusCode, accepted.body).toBe(202)
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(send.mock.calls[0]![0].prompt).toContain('HTTP attachment contents')
  await send.mock.calls[0]![1].onDone('Read')
  expect((await post('file', body)).json()).toEqual(accepted.json())
  expect((await post('file', { ...body, attachments: [] })).statusCode).toBe(409)
  expect(send).toHaveBeenCalledTimes(1)
  expect((await h.db.chat.listMessages(h.U, id))[0]?.attachments).toMatchObject([
    { uploadId: file.id, path: file.path, name: 'note.txt', mimeType: 'text/plain', size: file.size }
  ])
})

it('reads a Core upload through the active workspace turn on a shared project machine', async () => {
  const machine = await projectWithSharedMachine()
  await h.db.chat.setConversationExecTarget(h.U, id, machine.id, '/project', undefined, 'claude', 'haiku')
  await h.db.chat.setConversationAssistantMode(h.U, id, 'workspace')
  await h.db.chat.setConversationProcessing(h.U, id, 'normal')
  expect(await h.db.machines.listAgents(h.U)).toEqual([])
  const fsRead = vi.spyOn(h.agentRegistry, 'fsRead').mockRejectedValue(Error('machine file missing'))
  const response = await upload(id)
  expect(response.statusCode, response.body).toBe(200)
  const file = response.json()
  expect(file.agentId).toBeUndefined()
  const accepted = await post('workspace', { text: 'Read this', attachments: [file.id] })
  expect(accepted.statusCode, accepted.body).toBe(202)
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  const [request, handlers] = send.mock.calls[0]!
  const url = new URL(request.remote!.mcpUrl)
  expect(url.searchParams.get('agent')).toBe(machine.id)
  expect(request.prompt).toContain(file.path)
  async function read(path: string, endpoint = url) {
    const call = await h.app.inject({
      method: 'POST', url: endpoint.pathname + endpoint.search,
      headers: { accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read', arguments: { path } } }
    })
    expect(call.statusCode, call.body).toBe(200)
    return call.json().result
  }
  for (const path of [file.path, file.name, file.id]) {
    expect(await read(path), path).toMatchObject({ content: [{ text: expect.stringContaining('HTTP attachment contents') }] })
  }
  expect(fsRead).not.toHaveBeenCalled()
  expect(request.attachments).toMatchObject([{ serverPath: file.path, preserveServerPath: true }])
  const wrongChat = new URL(url)
  wrongChat.searchParams.set('conv', (await h.db.chat.createConversation(h.U)).id)
  expect((await read(file.path, wrongChat)).isError).toBe(true)
  await handlers.onDone('Read')
  expect((await read(file.path)).isError).toBe(true)
  expect(fsRead).not.toHaveBeenCalled()
  expect(await h.db.machines.canUseAgent(h.U, machine.id)).toBe(false)
})

it('does not send a partial request if an uploaded file disappears', async () => {
  const response = await upload(id)
  expect(response.statusCode, response.body).toBe(200)
  const file = response.json()
  await unlink(file.path)
  const body = { text: 'Read this', attachments: [file.id] }
  const rejected = await post('gone', body)
  expect(rejected.statusCode, rejected.body).toBe(422)
  expect(rejected.body).not.toContain(file.path)
  expect((await post('gone', body)).json()).toEqual(rejected.json())
  expect(send).not.toHaveBeenCalled()
})

it('requires a full token, trusted HTTPS and an owned conversation for personal uploads', async () => {
  for (const bearer of [await issue('read'), await issue('models')])
    expect((await upload(id, bearer)).statusCode).toBe(403)
  expect((await upload(id, token, 'http')).statusCode).toBe(403)
  expect((await upload(id, token, 'https', '192.0.2.1')).statusCode).toBe(403)
  expect((await upload(undefined)).statusCode).toBe(400)
  expect((await upload((await h.db.chat.createConversation('other')).id)).statusCode).toBe(404)
  expect(await h.db.chat.listUploadRecords()).toEqual([])
})

it('rejects invalid batches before reserving a message and keeps legacy session uploads available', async () => {
  await h.db.identity.createUser('other', '', 'developer')
  const other = signToken({ name: 'other', role: 'developer' }, h.SECRET)
  const own = await upload(id)
  const unbound = await upload(undefined, h.token, 'http')
  const another = await upload((await h.db.chat.createConversation(h.U)).id)
  const foreign = await upload((await h.db.chat.createConversation('other')).id, other)
  for (const result of [own, unbound, another, foreign]) expect(result.statusCode, result.body).toBe(200)
  const valid = own.json().id
  for (const bad of ['missing', '../note.txt', unbound.json().id, another.json().id, foreign.json().id]) {
    const response = await post('batch', { text: '', attachments: [valid, bad] })
    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({ error: 'attachment_not_found' })
  }
  for (const attachments of [[null], [' '], [{ path: own.json().path }], [valid, valid], valid])
    expect((await post('batch', { text: 'Hi', attachments })).statusCode).toBe(400)
  expect(await h.db.chat.listMessages(h.U, id)).toEqual([])
  expect(send).not.toHaveBeenCalled()
  expect((await post('batch', { text: '', attachments: [valid] })).statusCode).toBe(202)
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  await send.mock.calls[0]![1].onDone('OK')
})

function get(turnId: string, query = '', bearer = token, proto = 'https', remoteAddress = '127.0.0.1') {
  return h.app.inject({ method: 'GET', url: REST.conversationTurn(id, turnId) + query, remoteAddress,
    headers: { authorization: 'Bearer ' + bearer, 'x-forwarded-proto': proto } })
}

async function startTurn() {
  const result = await post('start')
  expect(result.statusCode, result.body).toBe(202)
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  return { turnId: result.json().turnId as string, handlers: send.mock.calls[0]![1] }
}

it('reads live tools, partial text and spend, then the saved answer and its question', async () => {
  const { turnId, handlers } = await startTurn()
  await handlers.onDelta('Working on the answer.\n')
  const usage = { inputTokens: 10, outputTokens: 5, costUsd: 0.02 }
  handlers.onUsage?.(usage)
  handlers.onActivity?.({ kind: 'tool_use', tool: 'Read', toolUseId: 'abc', raw: 'private', summary: 'Read' })
  const live = await get(turnId)
  expect(live.statusCode, live.body).toBe(200)
  const tool = { name: 'Read', status: 'running', startedAt: expect.any(Number), durationMs: null }
  expect(live.json()).toEqual({
    conversationId: id, turnId, revision: expect.stringMatching(/^[a-f0-9]{64}$/), status: 'running',
    stage: 'tool', tools: [tool], text: 'Working on the answer.\n', costUsd: 0.02,
    startedAt: expect.any(Number), durationMs: expect.any(Number), question: null
  })
  handlers.onActivity?.({ kind: 'tool_result', toolUseId: 'abc', raw: '{}', summary: 'Read', detail: 'done' })
  const questions = [{ q: 'Continue?', options: ['Yes', 'No'] }]
  const text = 'Choose\n\n```questions\n' + JSON.stringify(questions) + '\n```'
  await handlers.onDelta('\n' + text + '\n')
  expect((await get(turnId)).json().question).toEqual({ messageId: null, questions })
  await handlers.onDone(text, { costUsd: 0.05, durationMs: 200 })
  const answer = (await h.db.chat.listMessages(h.U, id)).at(-1)!
  const done = (await get(turnId)).json()
  expect(done).toEqual({
    conversationId: id, turnId, revision: expect.not.stringMatching(live.json().revision), status: 'completed',
    stage: 'model', tools: [{ ...tool, status: 'completed', durationMs: expect.any(Number) }],
    text, costUsd: 0.05, startedAt: live.json().startedAt, durationMs: 200,
    question: { messageId: answer.id, questions }
  })
  expect((await get(turnId, '?after=' + done.revision + '&waitMs=30000')).json()).toEqual(done)
})

it('wakes on a partial answer and completion and releases every subscription', async () => {
  const { turnId, handlers } = await startTurn()
  const subscribe = vi.spyOn(TurnProgress.prototype, 'subscribe')
  const initial = (await get(turnId)).json()
  const wait = (after: string, ms = 10000) => get(turnId, '?after=' + after + '&waitMs=' + ms).then(r => r.json())
  try {
    const pending = wait(initial.revision)
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1))
    await handlers.onDelta('A partial answer.\n')
    const partial = await pending
    expect(partial.text).toBe('A partial answer.\n')
    expect(partial.revision).not.toBe(initial.revision)
    const start = Date.now()
    expect((await wait(partial.revision, 40)).revision).toBe(partial.revision)
    expect(Date.now() - start).toBeGreaterThanOrEqual(35)
    const count = subscribe.mock.calls.length
    const complete = wait(partial.revision)
    await vi.waitFor(() => expect(subscribe.mock.calls.length).toBeGreaterThan(count))
    await handlers.onDone('Final')
    expect(await complete).toMatchObject({ status: 'completed', text: 'Final' })
    for (const result of subscribe.mock.results) expect(result.value()).toBe(false)
  } finally { subscribe.mockRestore() }
})

it('releases the waiter when a real client disconnects without stopping the turn', async () => {
  const { turnId, handlers } = await startTurn()
  const { revision } = (await get(turnId)).json()
  const origin = await h.app.listen({ port: 0, host: '127.0.0.1' })
  const request = httpGet(origin + REST.conversationTurn(id, turnId) + '?after=' + revision + '&waitMs=30000', {
    headers: { authorization: 'Bearer ' + token, 'x-forwarded-proto': 'https' }
  })
  request.on('error', () => { /* Expected socket reset on destroy. */ })
  const released = vi.fn()
  const original = TurnProgress.prototype.subscribe
  const subscribe = vi.spyOn(TurnProgress.prototype, 'subscribe').mockImplementation(function (this: TurnProgress, ...args) {
    const remove = original.apply(this, args)
    return () => { released(); return remove() }
  })
  try {
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce())
    request.destroy()
    await vi.waitFor(() => expect(released).toHaveBeenCalledOnce())
    expect((await get(turnId)).json().status).toBe('running')
  } finally {
    request.destroy()
    subscribe.mockRestore()
    await handlers.onDone('OK')
  }
})

it('scopes HTTPS reads and validates wait bounds and conversation identity', async () => {
  const { turnId, handlers } = await startTurn()
  const queued = (await post('next')).json()
  expect((await get(queued.turnId)).json().status).toBe('queued')
  expect((await get(turnId, '', await issue('read'))).statusCode).toBe(200)
  expect((await get(turnId, '', await issue('models'))).statusCode).toBe(403)
  expect((await get(turnId, '', token, 'http')).statusCode).toBe(403)
  expect((await get(turnId, '', token, 'https', '192.0.2.1')).statusCode).toBe(403)
  for (const query of ['?waitMs=1', '?after=bad', '?waitMs=-1', '?after=' + 'a'.repeat(64) + '&waitMs=30001'])
    expect((await get(turnId, query)).statusCode).toBe(400)
  expect((await get('unknown')).statusCode).toBe(404)
  await handlers.onDone('First')
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  expect((await get(queued.turnId)).json().status).toBe('running')
  await send.mock.calls[1]![1].onDone('Second')
  id = (await h.db.chat.createConversation(h.U)).id
  expect((await get(turnId)).statusCode).toBe(404)
  id = (await h.db.chat.createConversation('other')).id
  expect((await get(turnId)).statusCode).toBe(404)
})

function action(turnId: string, answer?: Record<string, unknown>, key = 'reply', bearer = token,
  proto = 'https', remoteAddress = '127.0.0.1') {
  const url = answer ? REST.answerConversationTurn(id, turnId) : REST.cancelConversationTurn(id, turnId)
  return h.app.inject({ method: 'POST', url, remoteAddress,
    headers: { authorization: 'Bearer ' + bearer, 'x-forwarded-proto': proto, 'idempotency-key': key },
    payload: answer })
}

function urgent(turnId: string, key = 'urgent', bearer = token, payload = { text: 'срочно, останови' }, proto = 'https') {
  return h.app.inject({ method: 'POST', url: REST.urgentConversationTurn(id, turnId), payload,
    headers: { authorization: 'Bearer ' + bearer, 'idempotency-key': key, 'x-forwarded-proto': proto } })
}

it('interrupts a streaming operator once and continues the same turn ahead of queued work', async () => {
  await h.db.chat.setConversationAssistantMode(h.U, id, 'operator')
  const cancel = vi.fn()
  send.mockImplementationOnce(() => ({ cancel, outcome: async () => undefined }))
  const { turnId, handlers } = await startTurn()
  handlers.onDelta('Working.\n')
  const next = (await post('next', { text: 'Later' })).json().turnId
  expect((await urgent(next)).statusCode).toBe(409)
  const [first, retry] = await Promise.all([urgent(turnId), urgent(turnId)])
  expect(first.statusCode, first.body).toBe(202)
  expect(first.json().turnId).toBe(turnId)
  expect(retry.json()).toEqual(first.json())
  expect(cancel).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  const [request, replacement] = send.mock.calls[1]!
  expect(request.prompt).toContain('срочно, останови')
  expect(request.prompt).not.toContain('Later')
  await handlers.onDone('Stale')
  expect((await get(turnId)).json().status).toBe('running')
  expect((await get(next)).json().status).toBe('queued')
  await replacement.onDone('Stopped')
  await vi.waitFor(async () => expect((await get(turnId)).json()).toMatchObject({ status: 'completed', text: 'Stopped' }))
  expect((await urgent(turnId, 'late')).statusCode).toBe(409)
  expect((await urgent(turnId)).json()).toEqual(first.json())
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3))
  await send.mock.calls[2]![1].onDone('Finished')
})

it('rejects unauthorized, invalid and stale interruptions before stopping the operator', async () => {
  await h.db.chat.setConversationAssistantMode(h.U, id, 'operator')
  const cancel = vi.fn()
  send.mockImplementationOnce(() => ({ cancel }))
  const { turnId, handlers } = await startTurn()
  await h.db.identity.createUser('other', '', 'developer')
  for (const bearer of [await issue('read'), await issue('models')])
    expect((await urgent(turnId, 'deny', bearer)).statusCode).toBe(403)
  const other = signToken({ name: 'other', role: 'developer' }, h.SECRET)
  expect((await urgent(turnId, 'deny', other)).statusCode).toBe(404)
  expect((await urgent(turnId, 'deny', token, undefined, 'http')).statusCode).toBe(403)
  expect((await urgent(turnId, 'bad', token, { text: ' ' })).statusCode).toBe(400)
  expect((await urgent('missing')).statusCode).toBe(404)
  expect(cancel).not.toHaveBeenCalled()
  await handlers.onDone('Finished')
})

it('does not send a competing request when interruption fails', async () => {
  await h.db.chat.setConversationAssistantMode(h.U, id, 'operator')
  send.mockImplementationOnce(() => ({ cancel() { throw Error('offline') } }))
  const { turnId, handlers } = await startTurn()
  expect((await urgent(turnId)).json()).toEqual({ error: 'turn_interrupt_failed' })
  expect(send).toHaveBeenCalledOnce()
  await handlers.onDone('Finished')
  expect((await get(turnId)).json().status).toBe('completed')
})

it('stops only the addressed run, persists partial text and safely replays after queue dispatch', async () => {
  const cancel = vi.fn()
  send.mockImplementationOnce(() => ({ cancel }))
  const { turnId, handlers } = await startTurn()
  await handlers.onDelta('Partial.\n')
  const next = (await post('next')).json().turnId
  expect((await action(next)).statusCode).toBe(409)
  expect((await action('missing')).statusCode).toBe(404)
  expect(cancel).not.toHaveBeenCalled()
  const stops = await Promise.all([action(turnId), action(turnId)])
  for (const result of stops) {
    expect(result.statusCode, result.body).toBe(200)
    expect(result.json()).toMatchObject({ turnId, status: 'cancelled', text: 'Partial.\n' })
  }
  expect(cancel).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  expect((await get(turnId)).json()).toEqual(stops[0]!.json())
  expect((await action(turnId)).json().status).toBe('cancelled')
  expect((await get(next)).json().status).toBe('running')
  await send.mock.calls[1]![1].onDone('Finished')
  expect((await action(next)).statusCode).toBe(409)
})

it('binds one admitted response to the pending form and continues in the same conversation', async () => {
  const { turnId, handlers } = await startTurn()
  const form = 'Choose\n\n```questions\n[{"q":"Continue?","options":["Yes","No"]}]\n```'
  await handlers.onDone(form)
  const answerQuestionId = (await get(turnId)).json().question.messageId
  const body = { text: 'Yes', answerQuestionId }
  expect((await action(turnId, { text: 'Yes' })).statusCode).toBe(400)
  expect((await action('unknown', body)).statusCode).toBe(404)
  expect((await action(turnId, { ...body, answerQuestionId: 'stale' })).statusCode).toBe(409)
  expect(await h.db.chat.listMessages(h.U, id)).toHaveLength(2)
  const [first, retry, other] = await Promise.all([
    action(turnId, body), action(turnId, body), action(turnId, body, 'other')
  ])
  const winner = first.statusCode === 202 ? first : other
  expect(winner.statusCode, winner.body).toBe(202)
  expect(retry.json()).toEqual(first.json())
  expect([first.statusCode, other.statusCode].sort()).toEqual([202, 409])
  const receipt = winner.json()
  expect(receipt.turnId).not.toBe(turnId)
  expect((await get(receipt.turnId)).json().status).toBe('running')
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  expect(send.mock.calls[1]![0].prompt).toContain('Yes')
  expect((await h.db.chat.getMessage(h.U, id, answerQuestionId))?.meta?.userInput?.answeredBy).toBe(receipt.messageId)
  await send.mock.calls[1]![1].onDone('Continued')
  expect((await get(receipt.turnId)).json()).toMatchObject({ status: 'completed', text: 'Continued' })
  const key = winner === first ? 'reply' : 'other'
  expect((await action(turnId, body, key)).json()).toEqual(receipt)
  expect((await action(turnId, { ...body, text: 'No' }, key)).statusCode).toBe(409)
  expect((await action(receipt.turnId, body, 'absent')).statusCode).toBe(409)
  expect((await post('stale', body)).statusCode).toBe(409)
  expect(await h.db.chat.listMessages(h.U, id)).toHaveLength(4)
  expect(await h.db.chat.listQueuedTurns(h.U, id)).toEqual([])
})

it('requires full access, trusted HTTPS and conversation ownership for both actions', async () => {
  const { turnId, handlers } = await startTurn()
  const read = await issue('read')
  const models = await issue('models')
  const foreign = (await h.db.chat.createConversation('other')).id
  const own = id
  for (const body of [undefined, { text: 'Yes', answerQuestionId: 'q' }]) {
    for (const bearer of [read, models])
      expect((await action(turnId, body, 'key', bearer)).statusCode).toBe(403)
    expect((await action(turnId, body, 'key', token, 'http')).statusCode).toBe(403)
    expect((await action(turnId, body, 'key', token, 'https', '192.0.2.1')).statusCode).toBe(403)
    id = foreign
    expect((await action(turnId, body)).statusCode).toBe(404)
    id = own
  }
  expect((await get(turnId, '', read)).json().status).toBe('running')
  await handlers.onDone('OK')
})
