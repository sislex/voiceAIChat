import { expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { setupRestHarness } from './restHarness.js'

const harness = setupRestHarness()

it('scopes both stage lookups to the owner and the requested conversation', async () => {
  const { db, U, SECRET, inj, app } = harness
  const { id } = await db.chat.createConversation(U, 'Stages')
  const other = await db.chat.createConversation(U, 'Empty')
  await db.identity.createUser('outsider', 'password', 'developer')
  const token = signToken({ name: 'outsider', role: 'developer' }, SECRET)
  await db.chat.recordTurnStage({
    conversationId: id, turnId: 't1', stageId: 'dispatcher', kind: 'dispatcher',
    ordinal: 1, attempt: 1, startedAt: 100, durationMs: 0, status: 'skipped',
    model: null, provider: null, toolName: null, errorReason: null,
    inputTokens: null, outputTokens: null, inputBytes: null, outputBytes: null
  }, 100)
  for (const turn of ['t1', 'latest']) {
    const url = `/api/conversations/${id}/turns/${turn}/stages`
    const result = await inj({ method: 'GET', url })
    expect(result.statusCode).toBe(200)
    expect(result.json()).toMatchObject({ turnId: 't1', stages: [{ status: 'skipped' }] })
    const denied = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } })
    expect(denied.statusCode).toBe(404)
  }
  const base = `/api/conversations/${other.id}/turns/`
  expect((await inj({ method: 'GET', url: base + 't1/stages' })).statusCode).toBe(404)
  expect((await inj({ method: 'GET', url: base + 'latest/stages' })).json()).toEqual({ turnId: null, stages: [] })
})
