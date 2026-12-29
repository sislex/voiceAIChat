import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import type { TurnStage } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { createLab } from '../lab/runner.js'
import { registerLabRoutes } from './lab.js'

vi.mock('@sislexa/identity/server/users/auth', async original => ({
  ...await original<typeof import('@sislexa/identity/server/users/auth')>(),
  uid: () => 'ann'
}))

it('takes an answer apart and repeats its request in a separate conversation', async () => {
  const db = new VoiceChatDb(':memory:')
  const app = Fastify()
  const start = vi.fn(async () => { throw Error('test model') })
  const lab = createLab({ db, turns: { start, async cancel() {} } })
  registerLabRoutes(app, db, lab)
  try {
    await db.identity.createUser('ann', '', 'developer')
    await db.identity.createUser('bob', '', 'developer')
    const { id } = await db.chat.createConversation('ann', 'Source')
    await db.chat.addMessage('ann', id, 'u0', 'Earlier', '12:00')
    await db.chat.addMessage('ann', id, 'ai', 'Earlier answer', '12:00', undefined, { turnId: 'turn-0' })
    await db.chat.addMessage('ann', id, 'u0', 'What changed?', '12:01')
    await db.chat.addMessage('ann', id, 'ai', 'Nothing', '12:01', undefined, { turnId: 'turn-1', answeredBy: { role: 'worker', provider: 'claude', model: 'claude-opus-5-6' } })
    await db.chat.addMessage('ann', id, 'u0', 'Later request', '12:02')
    const stage: TurnStage = { conversationId: id, turnId: 'turn-1', stageId: 'model', attempt: 1, ordinal: 1, kind: 'model', startedAt: 1_000, durationMs: 500,
      provider: 'claude', model: 'claude-sonnet-5-6', status: 'completed', errorReason: null, inputTokens: 10, outputTokens: 2, inputBytes: null, outputBytes: null, toolName: null,
      calls: [{ startedAt: 1_000, durationMs: 500, inputTokens: 10, cacheReadTokens: 0, outputTokens: 2 }] }
    await db.chat.recordTurnStage(stage, 1_000)
    const url = `/api/conversations/${id}/turns/turn-1`

    const trace = await app.inject({ url: url + '/trace' })
    expect(trace.json()).toMatchObject({ title: 'Source', request: 'What changed?', mode: 'normal', model: 'claude-opus-5-6', calls: 1, stages: [{ calls: [{ inputTokens: 10, merged: false }] }] })
    expect((await app.inject({ url: url + '/attempts' })).json()).toMatchObject({ attempts: [], filesAvailable: true,
      modes: [{ mode: 'normal', reason: null }, { mode: 'roles', reason: expect.any(String) }, { mode: 'hybrid1', reason: expect.any(String) }] })

    const post = (payload: object) => app.inject({ method: 'POST', url: url + '/attempts', payload })
    expect((await post({ variants: [{ mode: 'hybrid1' }] })).statusCode).toBe(422)
    // Paid runs start only after the price has been confirmed.
    const unconfirmed = await post({ variants: [{ mode: 'normal' }] })
    expect(unconfirmed.statusCode).toBe(409)
    expect(await db.chat.listLabExperiments('ann')).toEqual([])
    const created = await post({ variants: [{ mode: 'normal' }], confirmedBudgetUsd: unconfirmed.json().estimate.maxCostUsd })
    expect(created.statusCode).toBe(201)
    await lab.idle()
    const { attempts } = (await app.inject({ url: url + '/attempts' })).json()
    expect(attempts).toHaveLength(1)
    expect(attempts).toMatchObject([{ experimentId: created.json().experimentId, mode: 'normal', provider: 'claude', model: 'claude-opus-5-6[1m]' }])
    // The attempt starts from the same place: earlier messages are there, the answer and later ones are not.
    const [run] = await db.chat.listLabRuns(created.json().experimentId)
    expect(run!.conversationId).not.toBe(id)
    expect((await db.chat.listMessages('ann', run!.conversationId!)).map(message => message.text)).toEqual(['Earlier', 'Earlier answer', 'What changed?'])
    expect(await db.chat.listMessages('ann', id)).toHaveLength(5)

    const foreign = await db.chat.createConversation('bob', 'Private')
    for (const part of ['trace', 'attempts']) expect((await app.inject({ url: `/api/conversations/${foreign.id}/turns/turn-1/${part}` })).statusCode).toBe(404)
  } finally { await app.close(); await db.close() }
})
