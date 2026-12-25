import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { instructionContextId, type LlmRequest, type TurnStage } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { createLab, type Lab } from '../lab/runner.js'
import { createTurnManager, type TurnManager } from '../turns.js'
import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { registerLabRoutes } from './lab.js'

vi.mock('@sislexa/identity/server/users/auth', async original => ({
  ...await original<typeof import('@sislexa/identity/server/users/auth')>(),
  uid: (req: { headers: Record<string, string> }) => req.headers['x-test-user'] ?? 'admin'
}))

describe('stage replay through the laboratory', () => {
  let db: VoiceChatDb
  let app: FastifyInstance
  let lab: Lab
  let turns: TurnManager
  let source: TurnStage
  let url: string
  let sent: LlmRequest[]
  const system = 'π🙂\nold\nend'
  const prompt = '  old\n/mode unchanged  '

  beforeEach(async () => {
    db = new VoiceChatDb(':memory:')
    await db.identity.createUser('admin', '', 'admin')
    await db.identity.createUser('guest', '', 'developer')
    const { id } = await db.chat.createConversation('admin', 'Original')
    await db.chat.addMessage('admin', id, 'u0', 'Original message', '00:00')
    source = { conversationId: id, turnId: 'original', stageId: 'model', attempt: 2, ordinal: 3,
      kind: 'model', startedAt: Date.now(), durationMs: 42, provider: 'claude', model: 'sonnet',
      status: 'completed', errorReason: null, inputTokens: 7, outputTokens: 3,
      inputBytes: 39, outputBytes: 10, toolName: null }
    url = `/api/conversations/${id}/turns/original/stages/model/replay`
    sent = []
    turns = createTurnManager({ db, claude: { send(request, handlers) {
      sent.push(request)
      void handlers.onDone('Replay answer', { inputTokens: 12, outputTokens: 5 })
      return { cancel() {} }
    } } })
    lab = createLab({ db, turns, pollMs: 5 })
    app = Fastify()
    registerLabRoutes(app, db, lab)
  })

  afterEach(async () => {
    await app.close()
    await turns.idle()
    db.close()
  })

  async function seed(reason = '') {
    if (reason === 'not_model') source.kind = 'dispatcher'
    await db.chat.recordTurnStage(source, source.startedAt)
    if (reason === 'missing' || reason === 'not_model') return
    const snapshot = buildStageSnapshot(source, { system, input: prompt, output: 'Original answer', tools: ['payment'],
      blocks: [{ field: 'system', offset: Buffer.byteLength('π🙂\n'), bytes: 3, title: 'Rule',
        itemIds: [instructionContextId('mode-instruction-rule')] }] })!
    if (reason === 'expired') snapshot.expiresAt = Date.now() - 1
    if (reason === 'redacted' || reason === 'truncated') {
      snapshot[reason] = true
      snapshot.replayable = false
    }
    await db.chat.recordStageSnapshot(snapshot, 1024 * 1024)
    if (reason === 'expired') await db.chat.pruneStageSnapshots()
  }

  it.each([false, true])('sends the exact input with only draft blocks replaced (draft=%s)', async draft => {
    await seed()
    const original = () => db.chat.listMessages('admin', source.conversationId)
    const before = await original()
    const response = await app.inject({ method: 'POST', url, payload: { model: 'haiku',
      ...(draft ? { draft: { instructions: [{ id: 'rule', title: 'Rule', text: 'new' }] } } : {}) } })
    expect(response.statusCode).toBe(201)
    await lab.idle()
    await turns.idle()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ model: 'claude-haiku-5-5', systemPrompt: draft ? 'π🙂\nnew\nend' : system,
      prompt, sessionId: null, textOnly: true, executionDisabled: true })
    expect(Object.keys(sent[0]!).filter(key => /McpUrl|remote|attachments|webConversationId/i.test(key))).toEqual([])
    expect(await original()).toEqual(before)
    const { run, experimentId } = response.json()
    const history = await app.inject({ method: 'GET', url: url + 's' })
    expect(history.json().replays).toEqual([expect.objectContaining({
      id: run.id, experimentId, status: 'passed', answer: 'Replay answer', inputTokens: 12, outputTokens: 5,
      source: { conversationId: source.conversationId, turnId: 'original', stageId: 'model', attempt: 2 },
      logUrl: `/api/lab/experiments/${experimentId}/runs/${run.id}/log`
    })])
    const log = await app.inject({ method: 'GET', url: history.json().replays[0].logUrl })
    expect(log.statusCode).toBe(200)
    expect(log.json().run.conversationId).not.toBe(source.conversationId)
  })

  it('serves comparison only to the owner and keeps a no-op draft in the original group', async () => {
    source.claimCheck = 'none'
    await seed()
    const comparison = url.replace(/replay$/, 'comparison')
    const response = await app.inject({ method: 'POST', url, payload: {
      draft: { instructions: [{ id: 'rule', title: 'Rule', text: 'old' }] }
    } })
    expect(response.statusCode).toBe(201)
    await lab.idle()
    await turns.idle()
    const guest = await app.inject({ method: 'GET', url: comparison, headers: { 'x-test-user': 'guest' } })
    expect(guest.statusCode).toBe(404)
    const result = await app.inject({ method: 'GET', url: comparison })
    expect(result.statusCode).toBe(200)
    expect(result.headers['cache-control']).toBe('private, no-store')
    expect(result.json()).toMatchObject({
      original: { attempt: 2, model: 'sonnet', claimCheck: 'none', passed: true, inputTokens: 7, durationMs: 42 },
      replays: [{ id: response.json().run.id, capabilitiesChanged: false, answer: 'Replay answer', inputTokens: 12 }],
      ranking: [response.json().run.id]
    })
    expect((await app.inject({ method: 'GET', url: comparison + '?attempt=1' })).statusCode).toBe(404)
  })

  it.each(['missing', 'not_model', 'expired', 'redacted', 'truncated'])('rejects %s before scheduling', async code => {
    await seed(code)
    const response = await app.inject({ method: 'POST', url, payload: {} })
    expect(response.statusCode).toBe(409)
    expect(response.json().code).toBe(code)
    expect(await db.chat.listLabExperiments('admin')).toEqual([])
    expect(sent).toEqual([])
  })

  it('hides both routes from another user and rejects invalid drafts', async () => {
    await seed()
    const headers = { 'x-test-user': 'guest' }
    expect((await app.inject({ method: 'POST', url, headers, payload: {} })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: url + 's', headers })).statusCode).toBe(404)
    expect((await app.inject({ method: 'POST', url, payload: { draft: { instructions: [{}] } } })).statusCode).toBe(400)
    expect(sent).toEqual([])
  })
})
