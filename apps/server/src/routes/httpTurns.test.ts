import { beforeEach, expect, it, vi } from 'vitest'
import { REST, type LlmClient } from '@voicechat/shared'
import { setupRestHarness } from './restHarness.js'

const send = vi.fn<LlmClient['send']>(() => ({ cancel() {} }))
const h = setupRestHarness({ now: Date.now, claude: { send }, codex: { send }, env: { VC_ROLES_MODE: '1', VC_CHAT_HTTPS_PROXY: '127.0.0.1' } })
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

it('shares a single delivery across simultaneous requests and completed replays', async () => {
  await h.db.chat.setConversationAssistantMode(h.U, id, 'chat')
  await h.db.chat.setConversationProcessing(h.U, id, 'normal')
  const [a, b] = await Promise.all([post('one'), post('one')])
  expect(a.statusCode, a.body).toBe(202)
  expect(b.json()).toEqual(a.json())
  expect(send).toHaveBeenCalledTimes(1)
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
  expect(send).toHaveBeenCalledTimes(1)
  await send.mock.calls[0]![1].onDone('First')
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  await send.mock.calls[1]![1].onDone('Second')
  expect((await h.db.chat.listMessages(h.U, id)).at(-1)?.meta?.turnId).toBe(queued.json().turnId)
})

it('reports missing model and offline workspace machine through the common admission path', async () => {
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
  const chat = await post('disabled', { text: 'Hello', execTarget: 'none' })
  expect(chat.statusCode, chat.body).toBe(202)
  await send.mock.calls[0]![1].onDone('OK')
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
