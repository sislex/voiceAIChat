import { expect, it } from 'vitest'
import Fastify from 'fastify'
import { signToken } from '@sislexa/identity/server/users/accounts'
import type { LlmClient, LlmStreamHandlers } from '../claude/types.js'
import { createTurnManager, TOOL_FREE_TURN_HINT } from '../turns.js'
import { builtinHash, loadBuiltins, pinBuiltinTools } from '../prompt/builtinItems.js'
import { registerHistoryMcp } from '../mcp/historyMcp.js'
import { PG_SCHEMA } from '../db/schemaPg.js'
import { setupRestHarness } from './restHarness.js'

const h = setupRestHarness()
const root = '/api/studio/builtin-items'
const id = 'builtin.no-tools-answer'
const url = root + '/' + id
const put = (text: string, expectedRevision: number, target = url) =>
  h.inj({ method: 'PUT', url: target, payload: { text, expectedRevision, comment: 'Test change' } })

it('preserves the original request and pins the next instruction to the attempt', async () => {
  const handlers: LlmStreamHandlers[] = []
  const requests: string[] = []
  const claude: LlmClient = { send(request, stream) {
    requests.push(request.systemPrompt ?? '')
    handlers.push(stream)
    return { cancel() {} }
  } }
  const manager = createTurnManager({ db: h.db, claude, chatTextOnly: true })
  const conv = await h.db.chat.createConversation(h.U, 'Builtin test')
  async function run(index: number) {
    const msg = await h.db.chat.addMessage(h.U, conv.id, `u${index}`, 'Hello', '10:00')
    await manager.start({ userId: h.U, conversationId: conv.id, messageId: msg.id,
      segments: [{ speakerId: 1, text: msg.text }] })
    await handlers[index]!.onDone('Answer')
    await manager.idle()
    const stages = await h.db.chat.turnStages(h.U, conv.id)
    return await h.db.chat.turnSnapshot(h.U, conv.id, stages!.turnId!, 1)
  }
  const initial = (await h.inj({ method: 'GET', url })).json()
  await run(0)
  expect(requests[0]!.startsWith(TOOL_FREE_TURN_HINT)).toBe(true)
  const updated = 'Explain limitations in one sentence.'
  expect((await put(updated, 0)).statusCode).toBe(200)
  const snapshot = await run(1)
  expect(requests[1]).toBe(requests[0]!.replace(initial.defaultText, updated))
  expect(snapshot?.before.items).toContainEqual({ id, source: 'builtin', text: updated, revision: '1', hash: builtinHash(updated) })
  const usage = await h.inj({ method: 'GET', url: '/api/studio/usage?itemId=' + id })
  expect(usage.json().items[0]).toMatchObject({ itemId: id, source: 'builtin', sent: 2 })
  expect((await h.inj({ method: 'POST', url: url + '/rollback' })).statusCode).toBe(200)
  await run(2)
  expect(requests[2]).toBe(requests[0])
})

it('exposes versions in summaries and keeps full text in details', async () => {
  const change = await put('A new answer rule', 0)
  expect(change.statusCode).toBe(200)
  const list = await h.inj({ method: 'GET', url: root })
  const summary = list.json().items.find((item: { id: string }) => item.id === id)
  expect(summary).toMatchObject({ id, revision: 1, overridden: true, hash: builtinHash('A new answer rule') })
  expect(summary).not.toHaveProperty('text')
  const result = await h.inj({ method: 'GET', url })
  expect(result.json()).toMatchObject({ text: 'A new answer rule', history: [{ revision: 1 }] })
})

it('serializes competing writes and preserves history across rollback and reset', async () => {
  expect(PG_SCHEMA.sql).toContain('builtin_revisions')
  const writes = await Promise.all([put('One', 0), put('Two', 0)])
  expect(writes.map(r => r.statusCode).sort()).toEqual([200, 409])
  const first = writes.find(r => r.statusCode === 200)!.json()
  expect(first.history[0]).toMatchObject({ author: h.U, comment: 'Test change', revision: 1 })
  expect((await put('Three', 1)).statusCode).toBe(200)
  const back = await h.inj({ method: 'POST', url: url + '/rollback', payload: { revision: 1 } })
  expect(back.json()).toMatchObject({ text: first.text, revision: 3 })
  const reset = (await h.inj({ method: 'DELETE', url })).json()
  expect(reset).toMatchObject({ overridden: false, text: first.defaultText, revision: 4 })
  expect(reset.history).toHaveLength(4)
})

it('rejects immutable items, missing markers, oversized UTF-8 and schema changes', async () => {
  for (const [key, value] of [['web', 'unsafe'], ['dispatch.format', 'free text'],
    ['history', 'without markers'], ['no-tools-answer', 'я'.repeat(33000)]] as const) {
    const response = await put(value, 0, root + '/builtin.' + key)
    expect(response.statusCode).toBe(422)
    expect(response.json().reason).toBeTruthy()
  }
  expect((await put('Unknown', 0, root + '/builtin.tool.history.unknown')).statusCode).toBe(404)
  expect((await h.inj({ method: 'PUT', url: root + '/builtin.tool.history.history_search',
    payload: { text: 'Change', expectedRevision: 0, inputSchema: {} } })).statusCode).toBe(422)
})

it('requires admin access for every method', async () => {
  await h.db.identity.createUser('developer', 'password', 'developer')
  const token = signToken({ name: 'developer', role: 'developer' }, h.SECRET)
  for (const method of ['GET','PUT','POST','DELETE'] as const) {
    const response = await h.inj({ method, url: method === 'POST' ? url + '/rollback' : url,
      headers: { authorization: 'Bearer ' + token } })
    expect(response.statusCode).toBe(403)
  }
})

it('changes only the description in the real history MCP catalog and keeps the previous attempt pinned', async () => {
  const app = Fastify()
  registerHistoryMcp(app, { db: h.db, secret: 'test' })
  const endpoint = await app.listen({ port: 0, host: '127.0.0.1' }) + '/mcp/history?k=test'
  async function list(address: string) {
    const response = await fetch(address, { method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) })
    const body = await response.json() as { result: { tools: { name: string; description: string }[] } }
    return body.result.tools.find(tool => tool.name === 'history_search')!
  }
  const request = { historyMcpUrl: endpoint }
  const target = root + '/builtin.tool.history.history_search'
  let release: (() => void) | undefined
  try {
    const original = await list(endpoint)
    expect(original.name).toBe('history_search')
    expect((await put('Search this chat', 0, target)).statusCode).toBe(200)
    release = pinBuiltinTools(await loadBuiltins(h.db), request)
    expect((await put('Changed later', 1, target)).statusCode).toBe(200)
    expect(await list(request.historyMcpUrl)).toEqual({ ...original, description: 'Search this chat' })
  } finally { release?.(); await app.close() }
})
