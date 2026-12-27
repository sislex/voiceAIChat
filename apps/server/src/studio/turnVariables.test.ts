import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { capabilityInstructions, EMPTY_CAPABILITIES } from '@voicechat/shared'
import type { LlmStreamHandlers } from '../claude/types.js'
import { VoiceChatDb } from '../db/database.js'
import { kbToolBroker, registerKbMcp } from '../kb/kbMcp.js'
import { registerRemoteBashMcp } from '../mcp/remoteBashMcp.js'
import { setCapabilityDraft } from '../prompt/capabilitySource.js'
import { createLocalReaderCore, type LocalReaderCoreDeps } from '../readerBridge/localCore.js'
import { createTurnManager } from '../turns.js'
import { encryptStudioSecret } from './variables.js'

const secret = 'Qz9rL/@pA55 +x'
const token = '{{secret:STAND_PASSWORD}}'
const userId = 'admin'
let db: VoiceChatDb
let conversationId: string

beforeEach(async () => {
  vi.stubEnv('VC_STUDIO_SECRET_KEY', 'aa'.repeat(32))
  db = new VoiceChatDb(':memory:')
  await db.identity.createUser(userId, '', 'admin')
  conversationId = (await db.chat.createConversation(userId, 'Test')).id
  for (const kind of ['variable', 'secret'] as const) {
    const binding = { scope: 'personal' as const, owner: userId, name: kind === 'secret' ? 'STAND_PASSWORD' : 'HOST' }
    await db.studioVariables.save({ ...binding, id: kind, kind, description: 'fixture', version: 1,
      updated_by: userId, updated_at: Date.now(),
      content: kind === 'secret' ? encryptStudioSecret(binding, secret, Buffer.alloc(32, 170)) : 'stand.local' })
  }
})
afterEach(async () => {
  setCapabilityDraft(conversationId, null)
  vi.unstubAllEnvs()
  await db.close()
})

it('masks split deltas, activity, persisted messages and snapshots', async () => {
  const events: unknown[] = []
  let stream!: LlmStreamHandlers
  let prompt = ''
  const manager = createTurnManager({ db, claude: { send(request, handlers) {
    stream = handlers
    prompt = request.prompt + request.systemPrompt
    return { cancel() {} }
  } } })
  manager.subscribe(event => events.push(event))
  await db.chat.addMessage(userId, conversationId, 'u1', 'Run', '10:00')
  setCapabilityDraft(conversationId, { ...EMPTY_CAPABILITIES, instructions: [
    { id: 'check', title: 'Check', required: true, text: 'Visit {{var:HOST}} {{var:MISSING}} ' + token }
  ] })
  await manager.start({ userId, conversationId, verbose: true, segments: [{ speakerId: 1, text: 'Run' }] })
  expect(prompt).toContain('Переменные и секреты')
  expect(prompt).toContain('Visit stand.local {{var:MISSING}} ' + token)
  expect(prompt).not.toContain(secret)
  stream.onActivity?.({ kind: 'tool_result', summary: secret, raw: encodeURIComponent(secret) })
  await stream.onDelta('Answer ' + secret.slice(0, 5))
  await stream.onDelta(secret.slice(5))
  await stream.onDone('Answer ' + secret)
  await manager.idle()
  const message = (await db.chat.listMessages(userId, conversationId)).find(item => item.role === 'ai')!
  expect(message.text).toBe('Answer <secret:STAND_PASSWORD>')
  const data = await db.chat.messageServiceData(userId, conversationId, message.id)
  expect(JSON.stringify(data)).toContain('переменная не задана: MISSING')
  const report = await db.chat.turnStages(userId, conversationId)
  const snapshot = await db.chat.turnSnapshot(userId, conversationId, report!.turnId!, 1)
  expect(snapshot?.after?.response).toContain('<secret:STAND_PASSWORD>')
  const saved = JSON.stringify({ events, data, snapshot, report, message })
  for (const value of [secret, encodeURIComponent(secret), secret.slice(0, 5)]) expect(saved).not.toContain(value)
})

it('expands browser fields atomically, marks secrets and rejects an inaccessible conversation', async () => {
  const request = vi.fn(async () => ({ ok: true, text: secret }))
  const core = createLocalReaderCore({ db, relay: { request } } as unknown as LocalReaderCoreDeps)
  const fill = { kind: 'fill' as const, fields: [{ field: 'user', value: '{{var:HOST}}' }, { field: 'password', value: token }] }
  const outcome = await core.previewAction(userId, conversationId, fill, 500)
  expect(request).toHaveBeenCalledWith(userId, conversationId, { kind: 'fill', fields: [
    { field: 'user', value: 'stand.local' }, { field: 'password', value: secret, secret: true }
  ] }, 500)
  expect(JSON.stringify(outcome)).not.toContain(secret)
  await core.previewAction(userId, conversationId, { kind: 'type', text: token }, 500)
  expect(request).toHaveBeenLastCalledWith(userId, conversationId, { kind: 'type', text: secret, secret: true }, 500)
  await db.identity.createUser('other', '', 'admin')
  expect(await core.previewAction('other', conversationId, fill, 500)).toMatchObject({
    ok: false, error: 'секрет STAND_PASSWORD недоступен'
  })
  expect(request).toHaveBeenCalledTimes(2)
})

it('executes bash only for a scoped turn and exposes a safe catalog and expanded mode skill', async () => {
  const app = Fastify()
  const exec = vi.fn(async () => ({ exitCode: 0, output: [secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64')].join(' ') }))
  registerRemoteBashMcp(app, { exec } as unknown as Parameters<typeof registerRemoteBashMcp>[1], 'key',
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { db, scope: id => id === 'live' ? { conversationId, userId } : undefined })
  registerKbMcp(app, { db, kb: {} as Parameters<typeof registerKbMcp>[1]['kb'], secret: 'key' })
  kbToolBroker.register('live', { userId, conversationId, projectId: null, turnId: 'test' })
  const mode = { ...EMPTY_CAPABILITIES, skills: [
    { id: 'check', title: 'Check', when: 'Always', text: 'Check status', tools: [] },
    { id: 'login', title: 'Login', when: 'On login', text: 'Visit {{var:HOST}} ' + token, tools: [] }
  ] }
  setCapabilityDraft(conversationId, mode)
  const call = async (path: string, name: string, args: object = {}) => (await app.inject({
    method: 'POST', url: '/mcp/' + path + '&k=key', headers: { accept: 'application/json, text/event-stream' },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
  })).json().result.content[0].text
  try {
    const path = 'remote-bash?agent=a&conv=' + conversationId + '&files='
    const args = { command: 'echo {{var:HOST}} ' + token }
    expect(await call(path + 'expired', 'bash', args)).toBe('секрет STAND_PASSWORD недоступен')
    expect(exec).not.toHaveBeenCalled()
    const result = await call(path + 'live', 'bash', args)
    expect(exec).toHaveBeenCalledWith('a', 'echo stand.local ' + secret, expect.any(Number), expect.anything(), expect.objectContaining({ sensitive: true }))
    expect(result.match(/<secret:STAND_PASSWORD>/g)).toHaveLength(3)
    const list = JSON.parse(await call('kb?turn=live', 'variables_list'))
    expect(list).toContainEqual({ kind: 'secret', name: 'STAND_PASSWORD', scope: 'personal', description: 'fixture' })
    expect(list).toContainEqual(expect.objectContaining({ name: 'HOST', value: 'stand.local' }))
    const items = capabilityInstructions(mode, 'Test', { skillIds: ['check'], instructionsOff: [] })
    expect(items.map(item => item.id)).toEqual(['mode-skill-check', 'mode-catalog'])
    expect(items[1]?.text?.split('\n').slice(1)).toEqual(['login — Login'])
    expect(await call('kb?turn=live', 'capability_load', { id: 'login' })).toContain('Visit stand.local ' + token)
  } finally { kbToolBroker.unregister('live'); await app.close() }
})
