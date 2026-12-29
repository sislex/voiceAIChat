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
      modes: [{ mode: 'normal', reason: null }, { mode: 'direct', reason: expect.any(String) }, { mode: 'roles', reason: expect.any(String) }, { mode: 'hybrid1', reason: expect.any(String) }, { mode: 'hybrid2', reason: expect.any(String) }] })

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

it('gives every attempt of a Make answer its own copy of the project files', async () => {
  const db = new VoiceChatDb(':memory:')
  const app = Fastify()
  const start = vi.fn(async (_request: { labDirect?: boolean; conversationId: string }) => { throw Error('test model') })
  const stand = { machineId: 'm1', folder: '/work/app', number: 2, name: 'App' }
  const diff = (path: string) => ({ changes: [{ path, status: 'M', added: 1, removed: 1 }], diff: '+x', cut: false })
  const closed = vi.fn(async () => diff('attempt.ts'))
  const files = { source: vi.fn(async (_user: string, _id: string, turnId: string) => turnId === 'turn-1' ? { stand, files: diff('answer.ts') } : null), open: vi.fn(async () => ({ close: closed })) }
  const lab = createLab({ db, turns: { start, async cancel() {} }, files: files as never })
  registerLabRoutes(app, db, lab)
  try {
    await db.identity.createUser('ann', '', 'developer')
    const { id } = await db.chat.createConversation('ann', 'Source', 'make')
    for (const turn of ['turn-1', 'turn-2']) {
      await db.chat.addMessage('ann', id, 'u0', 'Change the button', '12:01')
      await db.chat.addMessage('ann', id, 'ai', 'Done', '12:01', undefined, { turnId: turn, answeredBy: { role: 'worker', provider: 'codex', model: 'gpt-6.1-terra' } })
    }
    const url = (turn: string) => `/api/conversations/${id}/turns/${turn}`
    expect((await app.inject({ url: url('turn-1') + '/files' })).json()).toEqual({ files: diff('answer.ts') })
    expect((await app.inject({ url: url('turn-2') + '/files' })).json()).toEqual({ files: null })
    const post = (turn: string, payload: object) => app.inject({ method: 'POST', url: url(turn) + '/attempts', payload })
    const variants = [{ mode: 'direct' }]
    // Without the files from before the answer there is nothing to change.
    expect((await post('turn-2', { variants })).statusCode).toBe(422)
    const asked = await post('turn-1', { variants })
    const price = asked.json().estimate.maxCostUsd
    expect((await post('turn-1', { variants, confirmedBudgetUsd: price })).statusCode).toBe(201)
    await lab.idle()
    expect(start.mock.calls[0]![0]).toMatchObject({ labRun: true, labDirect: true })
    expect(files.open).toHaveBeenCalledWith('ann', start.mock.calls[0]![0].conversationId, stand, 'turn-1')
    expect((await db.chat.getConversation('ann', start.mock.calls[0]![0].conversationId))?.assistantKind).toBe('make')
    // The copy goes away even after a failed start, and what it changed stays with the attempt.
    expect(closed).toHaveBeenCalledTimes(files.open.mock.calls.length)
    expect((await app.inject({ url: url('turn-1') + '/attempts' })).json()).toMatchObject({ filesAvailable: false, attempts: [{ mode: 'direct', files: diff('attempt.ts') }] })
  } finally { await app.close(); await db.close() }
})
