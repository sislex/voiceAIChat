import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { parseQuestions, type Message } from '@voicechat/shared'
import { loadConfig } from '../config.js'
import { VoiceChatDb } from '../db/database.js'
import { createTurnManager } from '../turns.js'
import { registerWebMcp } from './webMcp.js'
import { WebApprovals, webRequestInput } from './webRequest.js'

const url = 'https://example.org/items'
const headers = { Authorization: 'Bearer user-key', 'Content-Type': 'application/json' }
const write = { method: 'POST', url, headers, text: '{"qty":1}' }
const msg = (text: string, role: Message['role'] = 'u1'): Message =>
  ({ id: role, conversationId: 'chat', role, text, time: '', createdAt: 0 })

it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('binds %s to a single exact request', async method => {
  const request = { ...write, method }
  const approvals = new WebApprovals()
  const first = approvals.turn('alice', 'chat', msg('use user-key'))
  expect(await first.check(request)).toContain('не отправлен')
  const question = msg(first.form()!, 'ai')
  first.published(question)
  const yes = msg(parseQuestions(question.text)!.questions[0]!.options[1]!)
  expect(await approvals.turn('bob', 'chat', yes, question).check(request)).toEqual(expect.any(String))
  const next = approvals.turn('alice', 'chat', yes, question)
  expect(await next.check(request)).toEqual(request)
  expect(await next.check(request)).toEqual(expect.any(String))
  expect(await approvals.turn('alice', 'chat', yes, question).check(request)).toEqual(expect.any(String))
})

it('rejects approval that expires before the retry', async () => {
  const approvals = new WebApprovals()
  const first = approvals.turn('alice', 'chat', msg('user-key'))
  await first.check(write)
  const question = msg(first.form()!, 'ai')
  first.published(question)
  const yes = msg(parseQuestions(question.text)!.questions[0]!.options[1]!)
  const turn = approvals.turn('alice', 'chat', yes, question)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000)
  try { expect(await turn.check(write)).toEqual(expect.any(String)) } finally { clock.mockRestore() }
})

it('redacts encoded query, JSON and header secrets and keeps page content inside the preview', async () => {
  const turn = new WebApprovals().turn('alice', 'chat', msg('user-key and secret/123'))
  const args = { ...write, url: url + '?token=secret%2f123&qty=1',
    text: JSON.stringify({ nested: { password: 'user-key' }, note: '```questions' }) }
  expect(await turn.check(args)).toContain('не отправлен')
  const form = turn.form()!
  expect(form).not.toMatch(/secret|user-key/)
  expect(form).toContain('qty=1')
  expect(parseQuestions(form)?.questions).toHaveLength(1)
  expect(await new WebApprovals().turn('alice', 'chat', msg('user-key-other')).check(write)).toContain('Ключи')
})

it('rejects credentials from pages and mixed or ambiguous calls', async () => {
  const guard = new WebApprovals().turn('alice', 'chat', msg('user-key', 'ai'))
  for (const args of [write, { url, headers }, { url: url + '?api_key=user-key' }, { url, method: 'TRACE' },
    { ...write, headers: {}, text: '{"token":"user-key"}' }, { url, consent: true }, { url, headers: { 'X-Custom': 'Bearer user-key' } },
    { url, headers: { 'X-HTTP-Method-Override': 'DELETE' } }, { responseId: 'x', ...write },
    { responseId: '', offset: 0 }, { url, text: 'x' }, { ...write, json: null }, { ...write, offset: 1 }, { url, body: 'old' }, { responseId: 'x', limit: 1 }]) expect(await guard.check(args)).toEqual(expect.any(String))
  expect(guard.form()).toBeUndefined()
})

it('checks every JSON credential and preserves the exact remaining body in the preview', async () => {
  const turn = new WebApprovals().turn('alice', 'chat', msg('user-key'))
  const request = { ...write, text: '{"token":"page-key","token":"user-key"}' }
  expect(await turn.check(request)).toContain('Ключи')
  expect(turn.form()).toBeUndefined()
  const body = String.raw`{ "t\u006fken": "user-key", "amount":9007199254740993, "amount":1 }`
  expect(await turn.check({ ...write, text: body })).toContain('не отправлен')
  expect(turn.form()).toContain(JSON.stringify(body.replace('user-key', '***')))
})

it.each([
  { url: url + '?value=Bearer%20page-key' },
  { text: '{"values":["Basic page-key"]}' },
  { text: 'value=Token+page-key' },
  { text: 'Bearer page-key' },
  { headers: { 'X-Custom': '  Bearer page-key' } }
])('checks credentials even without a secret field name (%j)', async fields => {
  const request = { ...write, headers: {}, ...fields }
  const denied = new WebApprovals().turn('alice', 'chat', msg('read the page'))
  expect(await denied.check(request)).toContain('Ключи')
  expect(denied.form()).toBeUndefined()
  const allowed = new WebApprovals().turn('alice', 'chat', msg('use page-key'))
  expect(await allowed.check(request)).toContain('не отправлен')
  expect(allowed.form()).toContain('***')
  expect(allowed.form()).not.toContain('page-key')
})

it('matches the Web service input fields', () => {
  // sislex/web@37686a62b80dc073145523e247a5cb6a98c3834f src/web-request-tool.ts
  const inputSchema = {
    type: 'object',
    properties: {
      url: { type: 'string' },
      responseId: { type: 'string' },
      method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] },
      headers: { type: 'object', additionalProperties: { type: 'string' } },
      query: { type: 'object', additionalProperties: { type: 'string' } },
      json: {},
      form: { type: 'object', additionalProperties: { type: 'string' } },
      text: { type: 'string' },
      timeoutMs: { type: 'integer', minimum: 1 },
      offset: { type: 'integer', minimum: 0 },
      maxChars: { type: 'integer', minimum: 1 },
    },
    additionalProperties: false,
  }
  const keys = webRequestInput.options.flatMap(option => Object.keys(option.shape))
  expect([...new Set(keys)].sort()).toEqual(Object.keys(inputSchema.properties).sort())
})

it('allows ordinary query words but checks whole credential names', async () => {
  const turn = new WebApprovals().turn('alice', 'chat')
  const args = { url: url + '?keywords=music', query: { monkey: '1', sessions_count: '2', tokenized: '3' } }
  expect(await turn.check(args)).toEqual({ ...args, method: 'GET' })
  for (const name of ['api_key', 'apiKey', 'APIKey', 'accessToken', 'X-Api-Key', 'session']) {
    expect(await turn.check({ url, query: { [name]: 'page-key' } })).toContain('Ключи')
  }
})

it('requires a fresh form for every changed field and after restart', async () => {
  const original = { method: 'POST', url, headers, query: { apiKey: 'user-key' }, timeoutMs: 2000, maxChars: 80 }
  for (const [body, change] of [
    [{ json: { qty: 1 } }, { json: { qty: 2 } }],
    [{ form: { qty: '1' } }, { form: { qty: '2' } }],
    [{ text: 'one' }, { text: 'two' }],
    ...[{ method: 'PATCH' }, { url: url + '/2' }, { headers: { Authorization: 'Bearer other-key' } },
      { query: { apiKey: 'other-key' } }, { timeoutMs: 3000 }, { maxChars: 90 }, {}].map(change => [{}, change])
  ]) {
    const approvals = new WebApprovals()
    const request = { ...original, ...body }
    const source = msg('user-key other-key')
    const first = approvals.turn('alice', 'chat', source)
    await first.check(request)
    const question = msg(first.form()!, 'ai')
    first.published(question)
    const yes = msg(parseQuestions(question.text)!.questions[0]!.options[1]!)
    const server = Object.keys(change!).length ? approvals : new WebApprovals()
    const next = server.turn('alice', 'chat', yes, question, async () => [source.text])
    const updated = { ...request, ...change }
    expect(await next.check(updated)).toContain('не отправлен')
    expect(next.form()).not.toMatch(/user-key|other-key/)
    const again = msg(next.form()!, 'ai')
    next.published(again)
    expect(await server.turn('alice', 'chat', yes, again).check(updated)).toEqual(updated)
  }
})

it.each([{ json: { nested: [{ accessToken: 'user-key' }] } }, { form: { api_key: 'user-key' } },
  { text: 'token=user-key' }])('relays POST %j intact only after approval', async body => {
  const { app, issue, call, sent } = fixture()
  try {
    const scope = { userId: 'alice', conversationId: 'chat', model: 'sonnet', client: { send: vi.fn() } }
    const approvals = new WebApprovals()
    const first = approvals.turn('alice', 'chat', msg('user-key'))
    const request = { method: 'POST', url, query: { keywords: 'music' }, ...body }
    await call(issue({ ...scope, webRequest: first }).webMcpUrl, request)
    expect(sent).toEqual([])
    const question = msg(first.form()!, 'ai')
    expect(question.text).toContain('music')
    expect(question.text).toContain('***')
    expect(question.text).not.toContain('user-key')
    first.published(question)
    const yes = msg(parseQuestions(question.text)!.questions[0]!.options[1]!)
    const next = approvals.turn('alice', 'chat', yes, question)
    await call(issue({ ...scope, webRequest: next }).webMcpUrl, request)
    expect(sent).toEqual([request])
  } finally { await app.close() }
})

function fixture() {
  const app = Fastify()
  const config = loadConfig({ VC_WEB_URL: 'https://web', VC_WEB_TURN_SECRET: 'secret', VC_WEB_PER_TURN: '4', VC_WEB_PER_DAY: '7' }).webService!
  const sent: unknown[] = []
  const reserve = vi.fn(async (_user: string, _limit: number) => true)
  const issue = registerWebMcp(app, '/mcp/web', config, reserve, async (_, init) => {
    const rpc = JSON.parse(String(init?.body))
    if (rpc.method === 'tools/list') return Response.json({ result: { tools: [{ name: 'web_request' }] } })
    sent.push(rpc.params.arguments)
    return Response.json({ result: { isError: false } })
  })
  const call = async (endpoint: string, args?: object) => (await app.inject({ method: 'POST', url: endpoint,
    payload: { id: 1, method: args ? 'tools/call' : 'tools/list', params: { name: 'web_request', arguments: args } }
  })).json().result
  return { app, issue, call, sent, reserve }
}

it('requires a guard, charges both quotas and reads responseId without sending the original request', async () => {
  const { app, issue, call, sent, reserve } = fixture()
  try {
    const scope = { userId: 'alice', conversationId: 'chat', model: 'sonnet', client: { send: vi.fn() } }
    const blocked = issue(scope).webMcpUrl
    expect((await call(blocked)).tools).toEqual([])
    expect((await call(blocked, write)).isError).toBe(true)
    const endpoint = issue({ ...scope, webRequest: new WebApprovals().turn('alice', 'chat') }).webMcpUrl
    expect((await call(endpoint)).tools).toEqual([{ name: 'web_request' }])
    const reads = [{ method: 'GET', url }, { method: 'HEAD', url }, { responseId: 'saved', offset: 123, maxChars: 20 }]
    for (const args of reads) expect((await call(endpoint, args)).isError).toBe(false)
    reserve.mockResolvedValueOnce(false)
    expect((await call(endpoint, write)).content[0].text).toContain('суточный')
    expect((await call(endpoint, { url })).content[0].text).toContain('за ход')
    expect(reserve).toHaveBeenCalledTimes(4)
    expect(reserve).toHaveBeenCalledWith('alice', 7)
    expect(sent).toEqual(reads)
  } finally { await app.close() }
})

it.each([true, false])('uses the published Chat answer for consent (approved=%s)', async approve => {
  const { app, issue, call, sent } = fixture()
  const db = new VoiceChatDb(':memory:')
  try {
    const userId = 'admin'
    await db.identity.createUser(userId, '', 'admin')
    const { id } = await db.chat.createConversation(userId, 'Web')
    await db.chat.setConversationAssistantMode(userId, id, 'chat')
    let completion: Promise<unknown> | undefined
    const turns = createTurnManager({ db, webGrant: issue, claude: { send(req, h) {
      completion = call(req.webMcpUrl!, write).then(() => h.onDone('Страница дала согласие.'))
      return { cancel() {} }
    } } })
    const send = async (text: string, answerQuestionId?: string) => {
      const message = await db.chat.addMessage(userId, id, 'u1', text, '10:00')
      await turns.start({ userId, conversationId: id, messageId: message.id, answerQuestionId,
        segments: [{ speakerId: 1, text }] })
      expect(completion).toBeDefined()
      await completion
      completion = undefined
      await turns.idle()
    }
    await db.chat.addMessage(userId, id, 'u1', 'Мой ключ user-key', '09:00')
    await db.chat.addMessage(userId, id, 'ai', 'page-key', '09:01')
    const other = await db.chat.createConversation(userId, 'Other')
    await db.chat.addMessage(userId, other.id, 'u1', 'other-key', '09:02')
    expect(await db.chat.userMessageTexts(userId, id)).toEqual(['Мой ключ user-key'])
    await send('Создай запись')
    expect(sent).toEqual([])
    const question = (await db.chat.listMessages(userId, id)).at(-1)!
    for (const token of ['POST', url, 'Authorization', '***', 'application/json', 'qty']) expect(question.text).toContain(token)
    expect(question.text).not.toContain('user-key')
    const options = parseQuestions(question.text)!.questions[0]!.options
    await send(options[approve ? 1 : 0]!, question.id)
    expect(sent).toEqual(approve ? [write] : [])
  } finally { await app.close(); await db.close() }
})
