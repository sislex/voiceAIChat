import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { setupRestHarness } from './restHarness.js'

const harness = setupRestHarness()

it('scopes snapshots to the owner and the requested conversation', async () => {
  const { db, U, SECRET, inj, app } = harness
  const { id } = await db.chat.createConversation(U, 'Stages')
  const other = await db.chat.createConversation(U, 'Empty')
  await db.identity.createUser('outsider', 'password', 'developer')
  const token = signToken({ name: 'outsider', role: 'developer' }, SECRET)
  const row = {
    conversationId: id, turnId: 't1', stageId: 'dispatcher', kind: 'dispatcher',
    ordinal: 1, attempt: 1, startedAt: 100, durationMs: 0, status: 'skipped',
    model: null, provider: null, toolName: null, errorReason: null,
    inputTokens: null, outputTokens: null, inputBytes: null, outputBytes: null
  } as const
  await db.chat.recordTurnStage(row, 100)
  await db.chat.recordStageSnapshot(buildStageSnapshot(row, { input: 'request', output: 'null' })!, 10000)
  const url = `/api/conversations/${id}/turns/t1/stages/dispatcher/snapshot`
  const result = await inj({ method: 'GET', url })
  expect(result.statusCode).toBe(200)
  expect(result.json()).toMatchObject({ snapshot: { attempt: 1, input: { value: 'request' } } })
  expect((await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(404)
  for (const missing of [url.replace(id, other.id), url + '?attempt=2']) {
    expect((await inj({ method: 'GET', url: missing })).statusCode).toBe(404)
  }
  expect((await inj({ method: 'GET', url: url + '?attempt=0' })).statusCode).toBe(400)
})
